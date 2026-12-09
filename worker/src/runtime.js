const cors = origin => ({
  "access-control-allow-origin": origin || "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "86400",
  "vary": "Origin"
});
const reply = (data, status=200) => new Response(JSON.stringify(data), {status,headers:{"content-type":"application/json; charset=utf-8"}});
const b64 = bytes => { let s=""; for (const b of bytes) s+=String.fromCharCode(b); return btoa(s).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_"); };
const un64 = value => Uint8Array.from(atob(value.split("-").join("+").split("_").join("/")+"=".repeat((4-value.length%4)%4)),c=>c.charCodeAt(0));
const enc = value => new TextEncoder().encode(value);
const hex = bytes => [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function hash(value){return hex(await crypto.subtle.digest("SHA-256",enc(value)));}
async function passHash(password,salt,iterations=100000){const key=await crypto.subtle.importKey("raw",enc(password),"PBKDF2",false,["deriveBits"]);const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt,iterations,hash:"SHA-256"},key,256);return "pbkdf2_sha256$"+iterations+"$"+b64(salt)+"$"+b64(new Uint8Array(bits));}
async function passVerify(password,stored){const p=stored.split("$");if(p.length!==4||p[0]!=="pbkdf2_sha256")return false;const iterations=Number(p[1]);if(!Number.isInteger(iterations)||iterations<10000||iterations>100000)return false;return await passHash(password,un64(p[2]),iterations)===stored;}
async function session(account,secret){const payload=b64(enc(JSON.stringify({sub:account.id,email:account.email,exp:Math.floor(Date.now()/1000)+604800})));const key=await crypto.subtle.importKey("raw",enc(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);return payload+"."+b64(new Uint8Array(await crypto.subtle.sign("HMAC",key,enc(payload))));}
async function getSession(req,env){const token=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");const p=token.split(".");if(p.length!==2)return null;try{const key=await crypto.subtle.importKey("raw",enc(env.SESSION_SECRET),{name:"HMAC",hash:"SHA-256"},false,["verify"]);if(!await crypto.subtle.verify("HMAC",key,un64(p[1]),enc(p[0])))return null;const data=JSON.parse(new TextDecoder().decode(un64(p[0])));if(data.exp<Math.floor(Date.now()/1000))return null;return await env.DB.prepare("SELECT id,email,monthly_token_limit,monthly_tokens_used,quota_period FROM accounts WHERE id=?").bind(data.sub).first();}catch{return null;}}
function publicAccount(a){return {id:a.id,email:a.email,monthly_token_limit:a.monthly_token_limit,monthly_tokens_used:a.monthly_tokens_used,monthly_tokens_remaining:Math.max(0,a.monthly_token_limit-a.monthly_tokens_used),quota_period:a.quota_period};}
async function authApiKey(req,env){const auth=req.headers.get("authorization")||"";const token=auth.toLowerCase().startsWith("bearer ")?auth.slice(7).trim():auth.trim();if(!token.startsWith("freellm_"))return null;const keyHash=await hash(token+env.API_KEY_PEPPER);return await env.DB.prepare("SELECT a.id,a.monthly_token_limit,a.monthly_tokens_used,a.quota_period FROM api_keys k JOIN accounts a ON a.id=k.account_id WHERE k.key_hash=? AND k.revoked_at IS NULL LIMIT 1").bind(keyHash).first();}
async function usageSummary(env,a){const period=new Date().toISOString().slice(0,7),start=period+"-01 00:00:00";const totals=await env.DB.prepare("SELECT COUNT(*) AS requests,SUM(CASE WHEN status='success' THEN 1 ELSE 0 END) AS successful_requests,SUM(CASE WHEN status<>'success' THEN 1 ELSE 0 END) AS failed_requests,COALESCE(SUM(prompt_tokens),0) AS prompt_tokens,COALESCE(SUM(completion_tokens),0) AS completion_tokens,COALESCE(SUM(total_tokens),0) AS total_tokens,COALESCE(AVG(latency_ms),0) AS average_latency_ms FROM usage_events WHERE account_id=? AND created_at>=?").bind(a.id,start).first();const rows=await env.DB.prepare("SELECT COALESCE(p.name,'Unknown provider') AS provider,COUNT(*) AS requests,COALESCE(SUM(u.total_tokens),0) AS total_tokens FROM usage_events u LEFT JOIN providers p ON p.id=u.provider_id WHERE u.account_id=? AND u.created_at>=? GROUP BY u.provider_id ORDER BY total_tokens DESC").bind(a.id,start).all();const limit=Number(a.monthly_token_limit||0),used=Number(a.monthly_tokens_used||0);return {period,tokens:{limit,used,remaining:Math.max(0,limit-used),prompt:Number(totals?.prompt_tokens||0),completion:Number(totals?.completion_tokens||0)},requests:{total:Number(totals?.requests||0),successful:Number(totals?.successful_requests||0),failed:Number(totals?.failed_requests||0),average_latency_ms:Math.round(Number(totals?.average_latency_ms||0))},providers:rows.results};}
const providers=[
{id:"openai",name:"OpenAI",category:"AI model provider",protocol:"OpenAI-compatible API",website:"https://platform.openai.com/",status:"catalog-only"},
{id:"anthropic",name:"Anthropic",category:"AI model provider",protocol:"Anthropic Messages API adapter needed",website:"https://console.anthropic.com/",status:"adapter-needed"},
{id:"google",name:"Google Gemini",category:"AI model provider",protocol:"Gemini API / OpenAI-compatible endpoint",website:"https://aistudio.google.com/",status:"catalog-only"},
{id:"groq",name:"Groq",category:"Inference provider",protocol:"OpenAI-compatible API",website:"https://console.groq.com/",status:"catalog-only"},
{id:"mistral",name:"Mistral AI",category:"AI model provider",protocol:"OpenAI-compatible API",website:"https://console.mistral.ai/",status:"catalog-only"},
{id:"cohere",name:"Cohere",category:"AI model provider",protocol:"Cohere Chat API adapter needed",website:"https://dashboard.cohere.com/",status:"adapter-needed"},
{id:"xai",name:"xAI",category:"AI model provider",protocol:"OpenAI-compatible API",website:"https://console.x.ai/",status:"catalog-only"},
{id:"deepseek",name:"DeepSeek",category:"AI model provider",protocol:"OpenAI-compatible API",website:"https://platform.deepseek.com/",status:"catalog-only"},
{id:"together",name:"Together AI",category:"Inference provider",protocol:"OpenAI-compatible API",website:"https://api.together.ai/",status:"catalog-only"},
{id:"fireworks",name:"Fireworks AI",category:"Inference provider",protocol:"OpenAI-compatible API",website:"https://fireworks.ai/",status:"catalog-only"},
{id:"cerebras",name:"Cerebras",category:"Inference provider",protocol:"OpenAI-compatible API",website:"https://cloud.cerebras.ai/",status:"catalog-only"},
{id:"openrouter",name:"OpenRouter",category:"Model aggregator",protocol:"OpenAI-compatible API",website:"https://openrouter.ai/",status:"catalog-only"}
];
export default {async fetch(req,env){
 const origin=req.headers.get("origin");const headers=cors(origin);if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 const url=new URL(req.url);let out;
 try{
 if(url.pathname==="/health"&&req.method==="GET")out=reply({status:"ok",service:"Freellm Gateway",database:"connected",timestamp:new Date().toISOString()});
 else if(url.pathname==="/providers"&&req.method==="GET")out=reply({data:providers});
 else if(url.pathname==="/auth/register"&&req.method==="POST"){
  const body=await req.json();const email=String(body.email||"").trim().toLowerCase();const password=String(body.password||"");
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||password.length<10||password.length>128)out=reply({error:{message:"Enter a valid email and password of 10–128 characters",type:"invalid_request_error"}},400);
  else if(await env.DB.prepare("SELECT id FROM accounts WHERE email=?").bind(email).first())out=reply({error:{message:"An account with this email already exists",type:"account_exists"}},409);
  else{const id=crypto.randomUUID(),period=new Date().toISOString().slice(0,7),salt=crypto.getRandomValues(new Uint8Array(16)),stored=await passHash(password,salt);await env.DB.prepare("INSERT INTO accounts(id,email,password_hash,monthly_token_limit,monthly_tokens_used,quota_period) VALUES(?,?,?,12000000000,0,?)").bind(id,email,stored,period).run();const a={id,email,monthly_token_limit:12000000000,monthly_tokens_used:0,quota_period:period};out=reply({account:publicAccount(a),access_token:await session(a,env.SESSION_SECRET),token_type:"Bearer",expires_in:604800},201);}
 }else if(url.pathname==="/auth/login"&&req.method==="POST"){
  const body=await req.json();const email=String(body.email||"").trim().toLowerCase(),password=String(body.password||"");const row=await env.DB.prepare("SELECT id,email,password_hash,monthly_token_limit,monthly_tokens_used,quota_period FROM accounts WHERE email=?").bind(email).first();
  if(!row||!await passVerify(password,row.password_hash))out=reply({error:{message:"Email or password is incorrect",type:"authentication_error"}},401);
  else out=reply({account:publicAccount(row),access_token:await session(row,env.SESSION_SECRET),token_type:"Bearer",expires_in:604800});
 }else if(url.pathname==="/auth/me"&&req.method==="GET"){
  const a=await getSession(req,env);out=a?reply({account:publicAccount(a)}):reply({error:{message:"Invalid or expired session",type:"authentication_error"}},401);
 }else if(url.pathname==="/auth/usage"&&req.method==="GET"){
  const a=await getSession(req,env);out=a?reply(await usageSummary(env,a)):reply({error:{message:"Invalid or expired session",type:"authentication_error"}},401);
 }else if(url.pathname==="/v1/models"&&req.method==="GET"){
  const a=await authApiKey(req,env);if(!a)out=reply({error:{message:"Invalid API key",type:"authentication_error"}},401);else{const rows=await env.DB.prepare("SELECT m.id,m.display_name FROM models m JOIN model_routes mr ON mr.model_id=m.id JOIN providers p ON p.id=mr.provider_id WHERE m.enabled=1 AND mr.enabled=1 AND p.enabled=1 GROUP BY m.id ORDER BY MIN(mr.priority),m.display_name").all();out=reply({object:"list",data:rows.results.map(m=>({id:m.id,object:"model",created:0,owned_by:"freellm",name:m.display_name}))});}
 }else if(url.pathname==="/v1/chat/completions"&&req.method==="POST"){
  const a=await authApiKey(req,env);out=a?reply({error:{message:"No upstream provider credentials or model routes are configured yet. Provider directory is available, but inference is not active.",type:"upstream_unavailable"}},503):reply({error:{message:"Invalid API key",type:"authentication_error"}},401);
 }else if(url.pathname==="/auth/api-keys"&&req.method==="POST"){
  const a=await getSession(req,env);if(!a)out=reply({error:{message:"Invalid or expired session",type:"authentication_error"}},401);
  else{const body=await req.json().catch(()=>({})),label=String(body.label||"Default").slice(0,64),key="freellm_"+b64(crypto.getRandomValues(new Uint8Array(32))),id=crypto.randomUUID(),keyHash=await hash(key+env.API_KEY_PEPPER);await env.DB.prepare("INSERT INTO api_keys(id,account_id,key_prefix,key_hash,label) VALUES(?,?,?,?,?)").bind(id,a.id,key.slice(0,16),keyHash,label).run();out=reply({id,label,key,warning:"Copy this key now. It will not be shown again."},201);}
 }else if(url.pathname==="/auth/api-keys"&&req.method==="GET"){
  const a=await getSession(req,env);if(!a)out=reply({error:{message:"Invalid or expired session",type:"authentication_error"}},401);else{const rows=await env.DB.prepare("SELECT id,key_prefix,label,created_at FROM api_keys WHERE account_id=? AND revoked_at IS NULL ORDER BY created_at DESC").bind(a.id).all();out=reply({data:rows.results});}
 }else if(url.pathname.startsWith("/auth/api-keys/")&&req.method==="DELETE"){
  const a=await getSession(req,env);if(!a)out=reply({error:{message:"Invalid or expired session",type:"authentication_error"}},401);else{const id=url.pathname.slice("/auth/api-keys/".length),r=await env.DB.prepare("UPDATE api_keys SET revoked_at=CURRENT_TIMESTAMP WHERE id=? AND account_id=? AND revoked_at IS NULL").bind(id,a.id).run();out=r.meta.changes?reply({revoked:true}):reply({error:{message:"API key not found",type:"not_found"}},404);}
 }else out=reply({error:{message:"Not found",type:"not_found"}},404);
 }catch(e){out=reply({error:{message:"Gateway error: "+(e instanceof Error?e.message:"unknown"),type:"server_error"}},500);}
 const h=new Headers(out.headers);for(const [k,v] of Object.entries(headers))h.set(k,v);return new Response(out.body,{status:out.status,headers:h});
}};
