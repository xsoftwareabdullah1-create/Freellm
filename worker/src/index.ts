interface Env {
  DB: D1Database;
  APP_NAME: string;
  ENCRYPTION_KEY: string;
  API_KEY_PEPPER: string;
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
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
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
      } else if (url.pathname === "/v1/models" && request.method === "GET") {
        const account = await authenticate(request, env);
        response = account ? await listModels(env) : json({ error: { message: "Invalid API key", type: "authentication_error" } }, 401);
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
