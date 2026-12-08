interface Env {
  DB: D1Database;
  APP_NAME: string;
  ENCRYPTION_KEY: string;
  API_KEY_PEPPER: string;
  SESSION_SECRET: string;
  ADMIN_EMAIL: string;
}

type Account = {
  id: string;
  monthly_token_limit: number;
  monthly_tokens_used: number;
  quota_period: string;
};

type Route = {
  provider_id: string;
  provider_name: string;
  base_url: string;
  encrypted_secret: string;
  upstream_model_id: string;
  model_id: string;
};


function asBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
function encodedBuffer(value: string): ArrayBuffer {
  return asBuffer(new TextEncoder().encode(value));
}

const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });

function corsHeaders(origin: string | null): HeadersInit {
  return {
    "access-control-allow-origin": origin ?? "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "86400",
    "vary": "Origin",
  };
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function decryptProviderSecret(payload: string, encodedKey: string): Promise<string> {
  const rawKey = decodeBase64(encodedKey);
  if (rawKey.byteLength !== 32) throw new Error("ENCRYPTION_KEY must decode to 32 bytes");
  const packed = decodeBase64(payload);
  if (packed.byteLength < 29) throw new Error("Invalid encrypted provider credential");
  const iv = packed.slice(0, 12);
  const ciphertext = packed.slice(12);
  const key = await crypto.subtle.importKey("raw", asBuffer(rawKey), "AES-GCM", false, ["decrypt"]);
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: asBuffer(iv) }, key, asBuffer(ciphertext));
  return new TextDecoder().decode(clear);
}

async function authenticate(request: Request, env: Env): Promise<Account | null> {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token || !token.startsWith("freellm_")) return null;
  const keyHash = await sha256(token + env.API_KEY_PEPPER);
  const row = await env.DB.prepare(
    `SELECT a.id, a.monthly_token_limit, a.monthly_tokens_used, a.quota_period
     FROM api_keys k JOIN accounts a ON a.id = k.account_id
     WHERE k.key_hash = ? AND k.revoked_at IS NULL LIMIT 1`
  ).bind(keyHash).first<Account>();
  if (!row) return null;
  const period = new Date().toISOString().slice(0, 7);
  if (row.quota_period !== period) {
    await env.DB.prepare(
      "UPDATE accounts SET monthly_tokens_used = 0, quota_period = ? WHERE id = ?"
    ).bind(period, row.id).run();
    row.monthly_tokens_used = 0;
    row.quota_period = period;
  }
  return row;
}

async function listModels(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.display_name FROM models m
     JOIN model_routes mr ON mr.model_id = m.id
     JOIN providers p ON p.id = mr.provider_id
     WHERE m.enabled = 1 AND mr.enabled = 1 AND p.enabled = 1
     GROUP BY m.id ORDER BY MIN(mr.priority) ASC, m.display_name ASC`
  ).all<{ id: string; display_name: string }>();
  return json({ object: "list", data: results.map((m) => ({ id: m.id, object: "model", created: 0, owned_by: "freellm", name: m.display_name })) });
}

async function chatCompletions(request: Request, env: Env, account: Account): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return json({ error: { message: "Request body must be valid JSON", type: "invalid_request_error" } }, 400);
  }

  if (body.stream === true) {
    return json({ error: { message: "Streaming is not enabled in this MVP. Use stream=false.", type: "unsupported_feature" } }, 501);
  }
  if (typeof body.model !== "string" || !Array.isArray(body.messages)) {
    return json({ error: { message: "Both model and messages are required", type: "invalid_request_error" } }, 400);
  }
  if (account.monthly_tokens_used >= account.monthly_token_limit) {
    return json({ error: { message: "Monthly token allowance exhausted", type: "quota_exceeded" } }, 429);
  }

  const routes = await env.DB.prepare(
    `SELECT p.id AS provider_id, p.name AS provider_name, p.base_url,
            p.encrypted_secret, mr.upstream_model_id, m.id AS model_id
     FROM models m
     JOIN model_routes mr ON mr.model_id = m.id
     JOIN providers p ON p.id = mr.provider_id
     WHERE m.id = ? AND m.enabled = 1 AND mr.enabled = 1 AND p.enabled = 1
     ORDER BY mr.priority ASC, p.priority ASC`
  ).bind(body.model).all<Route>();

  if (!routes.results.length) {
    return json({ error: { message: "Unknown or unavailable model", type: "model_not_found" } }, 404);
  }

  let lastStatus = 503;
  for (const route of routes.results.slice(0, 5)) {
    const started = Date.now();
    try {
      const secret = await decryptProviderSecret(route.encrypted_secret, env.ENCRYPTION_KEY);
      const upstreamBody = { ...body, model: route.upstream_model_id, stream: false };
      const upstreamUrl = route.base_url.replace(/\/+$/, "") + "/chat/completions";
      const upstream = await fetch(upstreamUrl, {
        method: "POST",
        headers: { "authorization": "Bearer " + secret, "content-type": "application/json" },
        body: JSON.stringify(upstreamBody),
        signal: AbortSignal.timeout(60000),
      });
      if (!upstream.ok) {
        lastStatus = upstream.status;
        if (upstream.status === 429 || upstream.status >= 500) continue;
        const detail = await upstream.text();
        return json({ error: { message: "Upstream provider rejected the request", type: "upstream_error", status: upstream.status, detail: detail.slice(0, 500) } }, 502);
      }

      const result = await upstream.json() as { usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }; [key: string]: unknown };
      const usage = result.usage ?? {};
      const prompt = Math.max(0, Number(usage.prompt_tokens ?? 0));
      const completion = Math.max(0, Number(usage.completion_tokens ?? 0));
      const total = Math.max(0, Number(usage.total_tokens ?? prompt + completion));
      const eventId = crypto.randomUUID();
      const nowPeriod = new Date().toISOString().slice(0, 7);

      await env.DB.batch([
        env.DB.prepare(
          "UPDATE accounts SET monthly_tokens_used = monthly_tokens_used + ? WHERE id = ? AND quota_period = ?"
        ).bind(total, account.id, nowPeriod),
        env.DB.prepare(
          `INSERT INTO usage_events (id, account_id, provider_id, model_id, prompt_tokens, completion_tokens, total_tokens, status, latency_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'success', ?)`
        ).bind(eventId, account.id, route.provider_id, route.model_id, prompt, completion, total, Date.now() - started),
      ]);
      return json({ ...result, model: body.model, freellm: { provider: route.provider_name, measured_tokens: total } });
    } catch (error) {
      lastStatus = 502;
      if (route === routes.results[routes.results.length - 1]) {
        return json({ error: { message: error instanceof Error ? error.message : "Provider request failed", type: "gateway_error" } }, 502);
      }
    }
  }
  return json({ error: { message: "All configured routes are currently unavailable", type: "upstream_unavailable", last_status: lastStatus } }, 503);
}


type SessionAccount = { id: string; email: string; monthly_token_limit: number; monthly_tokens_used: number; quota_period: string };

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function fromB64url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)), c => c.charCodeAt(0));
}
async function passwordHash(password: string, salt: Uint8Array): Promise<string> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: asBuffer(salt), iterations: 210000, hash: "SHA-256" }, material, 256);
  return "pbkdf2_sha256$210000$" + b64url(salt) + "$" + b64url(new Uint8Array(bits));
}
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256" || parts[1] !== "210000") return false;
  const expected = fromB64url(parts[3]);
  const actual = fromB64url((await passwordHash(password, fromB64url(parts[2]))).split("$")[3]);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}
async function signSession(account: SessionAccount, secret: string): Promise<string> {
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ sub: account.id, email: account.email, exp: Math.floor(Date.now()/1000) + 60*60*24*7 })));
  const key = await crypto.subtle.importKey("raw", encodedBuffer(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encodedBuffer(payload)));
  return payload + "." + b64url(signature);
}
async function verifySession(request: Request, env: Env): Promise<SessionAccount | null> {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token || !env.SESSION_SECRET) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const key = await crypto.subtle.importKey("raw", encodedBuffer(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("HMAC", key, asBuffer(fromB64url(parts[1])), encodedBuffer(parts[0]));
  if (!valid) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(parts[0]))) as { sub: string; exp: number };
    if (!payload.sub || payload.exp < Math.floor(Date.now()/1000)) return null;
    return await env.DB.prepare("SELECT id, email, monthly_token_limit, monthly_tokens_used, quota_period FROM accounts WHERE id = ?")
      .bind(payload.sub).first<SessionAccount>();
  } catch { return null; }
}
async function authBody(request: Request): Promise<{email:string; password:string} | null> {
  try {
    const body = await request.json() as {email?:unknown; password?:unknown};
    if (typeof body.email !== "string" || typeof body.password !== "string") return null;
    const email = body.email.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || body.password.length < 10 || body.password.length > 128) return null;
    return { email, password: body.password };
  } catch { return null; }
}
async function register(request: Request, env: Env): Promise<Response> {
  const input = await authBody(request);
  if (!input) return json({ error: { message: "Provide a valid email and a password of 10–128 characters", type: "invalid_request_error" } }, 400);
  const exists = await env.DB.prepare("SELECT id FROM accounts WHERE email = ?").bind(input.email).first();
  if (exists) return json({ error: { message: "An account with this email already exists", type: "account_exists" } }, 409);
  const id = crypto.randomUUID();
  const period = new Date().toISOString().slice(0,7);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await passwordHash(input.password, salt);
  try {
    await env.DB.prepare("INSERT INTO accounts (id,email,password_hash,monthly_token_limit,monthly_tokens_used,quota_period) VALUES (?,?,?,12000000000,0,?)")
      .bind(id,input.email,hash,period).run();
  } catch {
    return json({ error: { message: "Could not create account. The email may already be registered.", type: "registration_failed" } }, 409);
  }
  const account: SessionAccount = { id, email: input.email, monthly_token_limit: 12000000000, monthly_tokens_used: 0, quota_period: period };
  return json({ account: publicAccount(account), access_token: await signSession(account,env.SESSION_SECRET), token_type: "Bearer", expires_in: 604800 }, 201);
}
async function login(request: Request, env: Env): Promise<Response> {
  let body: {email?:string;password?:string};
  try { body = await request.json() as {email?:string;password?:string}; } catch { return json({error:{message:"Invalid JSON",type:"invalid_request_error"}},400); }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const row = await env.DB.prepare("SELECT id,email,password_hash,monthly_token_limit,monthly_tokens_used,quota_period FROM accounts WHERE email = ?")
    .bind(email).first<SessionAccount & {password_hash:string}>();
  if (!row || !(await verifyPassword(password,row.password_hash))) return json({error:{message:"Email or password is incorrect",type:"authentication_error"}},401);
  const account: SessionAccount = {id:row.id,email:row.email,monthly_token_limit:row.monthly_token_limit,monthly_tokens_used:row.monthly_tokens_used,quota_period:row.quota_period};
  return json({account:publicAccount(account),access_token:await signSession(account,env.SESSION_SECRET),token_type:"Bearer",expires_in:604800});
}
function publicAccount(a: SessionAccount) {
  return { id:a.id,email:a.email,monthly_token_limit:a.monthly_token_limit,monthly_tokens_used:a.monthly_tokens_used,monthly_tokens_remaining:Math.max(0,a.monthly_token_limit-a.monthly_tokens_used),quota_period:a.quota_period };
}
async function createApiKey(request: Request, env: Env, account: SessionAccount): Promise<Response> {
  let label = "Default";
  try { const body = await request.json() as {label?:unknown}; if (typeof body.label === "string" && body.label.trim()) label = body.label.trim().slice(0,64); } catch {}
  const raw = "freellm_" + b64url(crypto.getRandomValues(new Uint8Array(32)));
  const id = crypto.randomUUID();
  const keyHash = await sha256(raw + env.API_KEY_PEPPER);
  await env.DB.prepare("INSERT INTO api_keys (id,account_id,key_prefix,key_hash,label) VALUES (?,?,?,?,?)")
    .bind(id,account.id,raw.slice(0,16),keyHash,label).run();
  return json({id,label,key:raw,warning:"Copy this key now. It will not be shown again."},201);
}
async function listApiKeys(env: Env, account: SessionAccount): Promise<Response> {
  const rows = await env.DB.prepare("SELECT id,key_prefix,label,created_at FROM api_keys WHERE account_id = ? AND revoked_at IS NULL ORDER BY created_at DESC")
    .bind(account.id).all<{id:string;key_prefix:string;label:string;created_at:string}>();
  return json({data:rows.results});
}
async function revokeApiKey(request: Request, env: Env, account: SessionAccount, keyId: string): Promise<Response> {
  const result = await env.DB.prepare("UPDATE api_keys SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND account_id = ? AND revoked_at IS NULL")
    .bind(keyId,account.id).run();
  return result.meta.changes ? json({revoked:true}) : json({error:{message:"API key not found",type:"not_found"}},404);
}


async function usageSummary(env: Env, account: SessionAccount | Account): Promise<Response> {
  const period = new Date().toISOString().slice(0, 7);
  const start = period + "-01 00:00:00";
  const totals = await env.DB.prepare(
    `SELECT COUNT(*) AS requests,
            SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS successful_requests,
            SUM(CASE WHEN status <> 'success' THEN 1 ELSE 0 END) AS failed_requests,
            COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
            COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
            COALESCE(SUM(total_tokens), 0) AS total_tokens,
            COALESCE(AVG(latency_ms), 0) AS average_latency_ms
     FROM usage_events WHERE account_id = ? AND created_at >= ?`
  ).bind(account.id, start).first<{
    requests: number; successful_requests: number; failed_requests: number;
    prompt_tokens: number; completion_tokens: number; total_tokens: number; average_latency_ms: number;
  }>();
  const providers = await env.DB.prepare(
    `SELECT COALESCE(p.name, 'Unknown provider') AS provider,
            COUNT(*) AS requests, COALESCE(SUM(u.total_tokens), 0) AS total_tokens
     FROM usage_events u LEFT JOIN providers p ON p.id = u.provider_id
     WHERE u.account_id = ? AND u.created_at >= ?
     GROUP BY u.provider_id ORDER BY total_tokens DESC`
  ).bind(account.id, start).all<{provider:string;requests:number;total_tokens:number}>();
  const limit = Number(account.monthly_token_limit || 0);
  const used = Number(account.monthly_tokens_used || totals?.total_tokens || 0);
  return json({
    period,
    tokens: {
      limit,
      used,
      remaining: Math.max(0, limit - used),
      prompt: Number(totals?.prompt_tokens || 0),
      completion: Number(totals?.completion_tokens || 0)
    },
    requests: {
      total: Number(totals?.requests || 0),
      successful: Number(totals?.successful_requests || 0),
      failed: Number(totals?.failed_requests || 0),
      average_latency_ms: Math.round(Number(totals?.average_latency_ms || 0))
    },
    providers: providers.results
  });
}

async function encryptProviderSecret(secret: string, encodedKey: string): Promise<string> {
  const rawKey = decodeBase64(encodedKey);
  if (rawKey.byteLength !== 32) throw new Error("ENCRYPTION_KEY must decode to 32 bytes");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", asBuffer(rawKey), "AES-GCM", false, ["encrypt"]);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:asBuffer(iv)},key,encodedBuffer(secret)));
  const packed = new Uint8Array(iv.length + encrypted.length);
  packed.set(iv); packed.set(encrypted,iv.length);
  let binary = ""; for (const b of packed) binary += String.fromCharCode(b);
  return btoa(binary);
}
function isAdmin(account: SessionAccount, env: Env): boolean {
  return !!env.ADMIN_EMAIL && account.email === env.ADMIN_EMAIL.trim().toLowerCase();
}
async function adminProviders(env: Env): Promise<Response> {
  const rows = await env.DB.prepare("SELECT id,name,base_url,enabled,priority,created_at FROM providers ORDER BY priority ASC")
    .all<{id:string;name:string;base_url:string;enabled:number;priority:number;created_at:string}>();
  return json({data:rows.results});
}
async function addProvider(request: Request, env: Env): Promise<Response> {
  let body: {name?:unknown;base_url?:unknown;api_key?:unknown;priority?:unknown};
  try { body = await request.json() as typeof body; } catch { return json({error:{message:"Invalid JSON",type:"invalid_request_error"}},400); }
  if (typeof body.name !== "string" || !body.name.trim() || typeof body.base_url !== "string" || typeof body.api_key !== "string" || !body.api_key.trim()) {
    return json({error:{message:"name, base_url and api_key are required",type:"invalid_request_error"}},400);
  }
  let parsed: URL;
  try { parsed = new URL(body.base_url); } catch { return json({error:{message:"Invalid provider URL",type:"invalid_request_error"}},400); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return json({error:{message:"Provider URL must use HTTPS and must not contain embedded credentials",type:"invalid_request_error"}},400);
  if (!env.ENCRYPTION_KEY) return json({error:{message:"Server encryption is not configured",type:"server_configuration_error"}},503);
  const id = crypto.randomUUID();
  const encrypted = await encryptProviderSecret(body.api_key.trim(),env.ENCRYPTION_KEY);
  const priority = Number.isInteger(body.priority) ? Math.max(1,Math.min(10000,Number(body.priority))) : 100;
  await env.DB.prepare("INSERT INTO providers (id,name,base_url,encrypted_secret,enabled,priority) VALUES (?,?,?,?,1,?)")
    .bind(id,body.name.trim().slice(0,80),parsed.toString().replace(/\/+$/, ""), encrypted, priority).run();
  return json({id,name:body.name.trim().slice(0,80),base_url:parsed.toString(),enabled:true,priority},201);
}
async function addModelRoute(request: Request, env: Env): Promise<Response> {
  let body: {id?:unknown;display_name?:unknown;provider_id?:unknown;upstream_model_id?:unknown;priority?:unknown;supports_streaming?:unknown;supports_tools?:unknown;supports_vision?:unknown};
  try { body = await request.json() as typeof body; } catch { return json({error:{message:"Invalid JSON",type:"invalid_request_error"}},400); }
  if (typeof body.id !== "string" || !/^[a-zA-Z0-9._:-]{2,100}$/.test(body.id) ||
      typeof body.display_name !== "string" || !body.display_name.trim() ||
      typeof body.provider_id !== "string" || typeof body.upstream_model_id !== "string" || !body.upstream_model_id.trim()) {
    return json({error:{message:"Valid id, display_name, provider_id and upstream_model_id are required",type:"invalid_request_error"}},400);
  }
  const provider = await env.DB.prepare("SELECT id FROM providers WHERE id = ? AND enabled = 1").bind(body.provider_id).first();
  if (!provider) return json({error:{message:"Provider not found or disabled",type:"not_found"}},404);
  const priority = Number.isInteger(body.priority) ? Math.max(1,Math.min(10000,Number(body.priority))) : 100;
  const modelId = body.id.trim();
  const routeId = crypto.randomUUID();
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO models (id,display_name,supports_streaming,supports_tools,supports_vision,enabled) VALUES (?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name, supports_streaming=excluded.supports_streaming, supports_tools=excluded.supports_tools, supports_vision=excluded.supports_vision, enabled=1")
        .bind(modelId,body.display_name.trim().slice(0,100),body.supports_streaming===true?1:0,body.supports_tools===true?1:0,body.supports_vision===true?1:0),
      env.DB.prepare("INSERT INTO model_routes (id,model_id,provider_id,upstream_model_id,enabled,priority) VALUES (?,?,?,?,1,?)")
        .bind(routeId,modelId,body.provider_id,body.upstream_model_id.trim().slice(0,160),priority)
    ]);
  } catch {
    return json({error:{message:"Could not add route. This provider/model route may already exist.",type:"conflict"}},409);
  }
  return json({model_id:modelId,route_id:routeId,created:true},201);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("origin");
    const cors = corsHeaders(origin);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    try {
      let response: Response;
      if (url.pathname === "/health" && request.method === "GET") {
        response = json({ status: "ok", service: "Freellm Gateway", timestamp: new Date().toISOString() });
      } else if (url.pathname === "/auth/register" && request.method === "POST") {
        response = await register(request, env);
      } else if (url.pathname === "/auth/login" && request.method === "POST") {
        response = await login(request, env);
      } else if (url.pathname === "/auth/usage" && request.method === "GET") {
        const session = await verifySession(request, env);
        response = session ? await usageSummary(env, session) : json({error:{message:"Invalid or expired session",type:"authentication_error"}},401);
      } else if (url.pathname === "/auth/me" && request.method === "GET") {
        const session = await verifySession(request, env);
        response = session ? json({account:publicAccount(session)}) : json({error:{message:"Invalid or expired session",type:"authentication_error"}},401);
      } else if (url.pathname === "/auth/api-keys" && request.method === "GET") {
        const session = await verifySession(request, env);
        response = session ? await listApiKeys(env,session) : json({error:{message:"Invalid or expired session",type:"authentication_error"}},401);
      } else if (url.pathname === "/auth/api-keys" && request.method === "POST") {
        const session = await verifySession(request, env);
        response = session ? await createApiKey(request,env,session) : json({error:{message:"Invalid or expired session",type:"authentication_error"}},401);
      } else if (url.pathname.startsWith("/auth/api-keys/") && request.method === "DELETE") {
        const session = await verifySession(request, env);
        const keyId = url.pathname.slice("/auth/api-keys/".length);
        response = session ? await revokeApiKey(request,env,session,keyId) : json({error:{message:"Invalid or expired session",type:"authentication_error"}},401);
      } else if (url.pathname.startsWith("/admin/")) {
        const admin = await verifySession(request, env);
        if (!admin || !isAdmin(admin,env)) {
          response = json({error:{message:"Admin access required",type:"authorization_error"}},403);
        } else if (url.pathname === "/admin/providers" && request.method === "GET") {
          response = await adminProviders(env);
        } else if (url.pathname === "/admin/providers" && request.method === "POST") {
          response = await addProvider(request,env);
        } else if (url.pathname === "/admin/models" && request.method === "POST") {
          response = await addModelRoute(request,env);
        } else {
          response = json({error:{message:"Admin route not found",type:"not_found"}},404);
        }
      } else if (url.pathname === "/v1/models" && request.method === "GET") {
        const account = await authenticate(request, env);
        response = account ? await listModels(env) : json({ error: { message: "Invalid API key", type: "authentication_error" } }, 401);
      } else if (url.pathname === "/v1/usage" && request.method === "GET") {
        const account = await authenticate(request, env);
        response = account ? await usageSummary(env, account) : json({error:{message:"Invalid API key",type:"authentication_error"}},401);
      } else if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
        const account = await authenticate(request, env);
        response = account ? await chatCompletions(request, env, account) : json({ error: { message: "Invalid API key", type: "authentication_error" } }, 401);
      } else {
        response = json({ error: { message: "Not found", type: "not_found" } }, 404);
      }
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(cors)) headers.set(key, value);
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return json({ error: { message: "Internal gateway error", type: "server_error" } }, 500, cors);
    }
  },
};
