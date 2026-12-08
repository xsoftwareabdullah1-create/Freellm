const $ = (id) => document.getElementById(id);
const gateway = $("gateway");
const apiKey = $("apiKey");
const connect = $("connect");
const message = $("message");
const models = $("models");

function baseUrl() {
  return gateway.value.trim().replace(/\/+$/, "");
}

connect.addEventListener("click", async () => {
  const base = baseUrl();
  const key = apiKey.value.trim();
  if (!/^https?:\/\//i.test(base) || !key) {
    message.textContent = "Enter a valid gateway URL and API key.";
    return;
  }
  connect.disabled = true;
  message.textContent = "Checking gateway…";
  $("status").textContent = "Connecting";
  try {
    const response = await fetch(base + "/v1/models", {
      headers: { Authorization: "Bearer " + key }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error?.message || "Connection failed (" + response.status + ")");
    const items = Array.isArray(data.data) ? data.data : [];
    const chatModel = $("chatModel");
    chatModel.replaceChildren();
    for (const item of items) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.id;
      chatModel.append(option);
    }
    models.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "Gateway connected, but no models are configured yet.";
      models.append(empty);
    } else {
      for (const item of items) {
        const row = document.createElement("div");
        row.className = "model";
        row.textContent = item.id || item.name || "Unnamed model";
        models.append(row);
      }
    }
    $("modelCount").textContent = String(items.length) + " models";
    $("status").textContent = "Connected";
    message.textContent = "Connected successfully.";
  } catch (error) {
    $("status").textContent = "Connection error";
    message.textContent = error instanceof Error ? error.message : "Unable to connect.";
  } finally {
    connect.disabled = false;
  }
});

let sessionToken = "";
let accountId = "";
async function authRequest(path, method, body) {
  const response = await fetch(baseUrl() + path, {
    method,
    headers: { "content-type": "application/json", ...(sessionToken ? { Authorization: "Bearer " + sessionToken } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error?.message || "Request failed (" + response.status + ")");
  return data;
}
async function accountAction(path) {
  const email = $("email").value.trim();
  const password = $("password").value;
  if (!baseUrl() || !email || !password) {
    $("accountStatus").textContent = "Enter gateway URL, email and password first.";
    return;
  }
  try {
    const data = await authRequest(path, "POST", {email,password});
    sessionToken = data.access_token;
    accountId = data.account.id;
    $("accountStatus").textContent = "Signed in as " + data.account.email;
    $("accountPanel").hidden = false;
    showQuota(data.account);
    await refreshUsage();
    await refreshKeys();
  } catch (error) {
    $("accountStatus").textContent = error.message;
  }
}
async function refreshUsage() {
  try {
    const usage = await authRequest("/auth/usage", "GET");
    const t = usage.tokens || {};
    const r = usage.requests || {};
    const providers = (usage.providers || []).map(p =>
      p.provider + ": " + Number(p.total_tokens || 0).toLocaleString() + " tokens"
    ).join(" · ");
    $("usageDetails").textContent =
      "This month: " + Number(t.used || 0).toLocaleString() + " / " +
      Number(t.limit || 0).toLocaleString() + " tokens · " +
      Number(r.total || 0).toLocaleString() + " requests · " +
      Number(r.average_latency_ms || 0).toLocaleString() + " ms average latency" +
      (providers ? " · Providers: " + providers : "");
  } catch (error) {
    $("usageDetails").textContent = "Usage analytics unavailable: " + error.message;
  }
}
function showQuota(account) {
  const used = Number(account.monthly_tokens_used || 0).toLocaleString();
  const limit = Number(account.monthly_token_limit || 0).toLocaleString();
  const remaining = Number(account.monthly_tokens_remaining || 0).toLocaleString();
  $("quotaSummary").textContent = "Monthly usage: " + used + " / " + limit + " tokens · Remaining: " + remaining;
}
async function refreshKeys() {
  const data = await authRequest("/auth/api-keys", "GET");
  const root = $("keyList");
  root.replaceChildren();
  for (const key of data.data || []) {
    const row = document.createElement("div");
    row.className = "key-row";
    const label = document.createElement("span");
    label.textContent = key.label + " · " + key.key_prefix + "…";
    const revoke = document.createElement("button");
    revoke.className = "secondary small";
    revoke.textContent = "Revoke";
    revoke.addEventListener("click", async () => {
      try { await authRequest("/auth/api-keys/" + encodeURIComponent(key.id), "DELETE"); await refreshKeys(); }
      catch (error) { $("accountStatus").textContent = error.message; }
    });
    row.append(label,revoke);
    root.append(row);
  }
}
$("register").addEventListener("click", () => accountAction("/auth/register"));
$("login").addEventListener("click", () => accountAction("/auth/login"));
$("createKey").addEventListener("click", async () => {
  try {
    const result = await authRequest("/auth/api-keys","POST",{label:$("keyLabel").value.trim()});
    $("newKey").hidden = false;
    $("newKey").textContent = "Copy this key now — it will not be shown again: " + result.key;
    await refreshKeys();
  } catch (error) { $("accountStatus").textContent = error.message; }
});

async function loadAdminPanel() {
  try {
    const data = await authRequest("/admin/providers","GET");
    $("adminPanel").hidden = false;
    const select = $("modelProvider");
    select.replaceChildren();
    for (const provider of data.data || []) {
      const option = document.createElement("option");
      option.value = provider.id;
      option.textContent = provider.name + (provider.enabled ? "" : " (disabled)");
      if (!provider.enabled) option.disabled = true;
      select.append(option);
    }
  } catch {
    $("adminPanel").hidden = true;
  }
}
const originalAccountAction = accountAction;
accountAction = async function(path) {
  await originalAccountAction(path);
  if (sessionToken) await loadAdminPanel();
};
$("addProvider").addEventListener("click", async () => {
  try {
    const result = await authRequest("/admin/providers","POST",{
      name:$("providerName").value.trim(),
      base_url:$("providerUrl").value.trim(),
      api_key:$("providerSecret").value
    });
    $("providerResult").textContent = "Provider added: " + result.id;
    $("providerSecret").value = "";
    await loadAdminPanel();
  } catch(error) { $("providerResult").textContent = error.message; }
});
$("addModel").addEventListener("click", async () => {
  try {
    const result = await authRequest("/admin/models","POST",{
      id:$("publicModelId").value.trim(),
      display_name:$("displayModelName").value.trim(),
      provider_id:$("modelProvider").value,
      upstream_model_id:$("upstreamModelId").value.trim()
    });
    $("providerResult").textContent = "Model route added: " + result.model_id;
  } catch(error) { $("providerResult").textContent = error.message; }
});

$("sendPrompt").addEventListener("click", async () => {
  const base = baseUrl();
  const key = apiKey.value.trim();
  const model = $("chatModel").value;
  const prompt = $("prompt").value.trim();
  if (!base || !key || !model || !prompt) {
    $("chatStatus").textContent = "Connect the gateway, choose a model and enter a message.";
    return;
  }
  $("sendPrompt").disabled = true;
  $("chatStatus").textContent = "Waiting for model response…";
  $("chatOutput").textContent = "";
  try {
    const response = await fetch(base + "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], stream: false })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error?.message || "Request failed (" + response.status + ")");
    const answer = data?.choices?.[0]?.message?.content;
    $("chatOutput").textContent = typeof answer === "string" ? answer : JSON.stringify(data,null,2);
    $("chatStatus").textContent = "Completed · " + (data?.usage?.total_tokens ?? "token usage unavailable") + " tokens";
  } catch(error) {
    $("chatStatus").textContent = error instanceof Error ? error.message : "Request failed.";
  } finally {
    $("sendPrompt").disabled = false;
  }
});
