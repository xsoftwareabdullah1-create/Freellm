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
