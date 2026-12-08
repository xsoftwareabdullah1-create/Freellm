# Freellm API reference

Base URL: your deployed Freellm Worker URL. Use the same Freellm API key for the `/v1` endpoints.

## OpenAI-compatible endpoints

### List models

```http
GET /v1/models
Authorization: Bearer freellm_...
```

### Chat completions

```http
POST /v1/chat/completions
Authorization: Bearer freellm_...
Content-Type: application/json

{
  "model": "your-model-id",
  "messages": [{"role": "user", "content": "Hello"}],
  "stream": false
}
```

The current gateway forwards non-streaming OpenAI-compatible chat requests and retries configured routes when an upstream returns a rate-limit or server error. Streaming is not implemented yet; `stream: true` currently returns HTTP 501.

### Account usage

```http
GET /v1/usage
Authorization: Bearer freellm_...
```

Returns current-month token totals, remaining account allowance, request counts, average latency, and provider breakdown.

## Dashboard session endpoints

The website uses these endpoints after account login:

- `POST /auth/register` — create an account
- `POST /auth/login` — create a dashboard session
- `GET /auth/me` — inspect the signed-in account
- `GET /auth/usage` — current-month usage analytics
- `GET /auth/api-keys` — list active API keys
- `POST /auth/api-keys` — create an API key (shown only once)
- `DELETE /auth/api-keys/{id}` — revoke an API key

Admin-only endpoints:

- `GET /admin/providers`
- `POST /admin/providers`
- `POST /admin/models`

## Python example

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://YOUR-WORKER-URL/v1",
    api_key="freellm_YOUR_KEY",
)

result = client.chat.completions.create(
    model="your-model-id",
    messages=[{"role": "user", "content": "Explain APIs briefly."}],
)
print(result.choices[0].message.content)
```

## Compatibility roadmap

The reference FreeLLMAPI project documents additional surfaces including Responses, Anthropic Messages, legacy completions, embeddings, media generation, tool calling, streaming, health checks, rate-limit-aware routing, and richer analytics. Freellm does not claim those are implemented yet. They should be added as separately tested milestones rather than exposed as non-working endpoints.

## Quota and capacity

The default account allowance is a 12,000,000,000-token monthly ceiling. It is a quota setting, not guaranteed inference capacity. Requests still depend on configured upstream providers, their own rate limits, and available capacity. Current usage is recorded from provider-reported usage values; provider responses that omit token usage cannot be measured accurately.
