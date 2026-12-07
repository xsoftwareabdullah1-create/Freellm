# Freellm architecture

## Request path

1. A client sends a bearer Freellm API key to the gateway.
2. The gateway authenticates the account and checks its monthly quota.
3. The router selects a healthy configured provider/model within provider limits.
4. The provider adapter sends the request using a server-side credential.
5. The gateway normalizes the response, records usage and returns it to the client.
6. On eligible transient failures (rate limit, upstream 5xx, timeout), the router tries another compatible route within a bounded retry budget.

## Components

- **Gateway:** routing, authentication, OpenAI-compatible HTTP surface.
- **Provider adapters:** one adapter per upstream API contract.
- **Routing policy:** health, capability compatibility, limits, latency and configured priority.
- **Quota ledger:** account monthly allowance and provider-side usage limits.
- **Credential vault:** authenticated encryption for provider secrets; decryption only in server memory.
- **D1 database:** accounts, API keys, providers, models, usage and health snapshots.
- **Web dashboard:** account, keys, model catalog, playground and analytics.
- **Android app:** Java/XML client using the same gateway API.

## Monthly quota

The product target is 12,000,000,000 tokens per account per calendar month. Count prompt and completion tokens when supplied by the provider; use a documented estimate only when upstream usage is absent. Never count an estimate as an exact provider measurement.

A configured account quota does not create inference capacity. Requests must still respect provider terms, rate limits, and actual available capacity. Exhaustion must return a clear retry/limit response rather than silently pretending a request succeeded.

## Security invariants

- Never place provider credentials in web assets, Android resources, source control, logs, or API responses.
- Hash Freellm API keys at rest; show a newly generated secret only once.
- Encrypt provider credentials with a server-held key and authenticated encryption.
- Apply per-account and per-IP request limits.
- Validate model capability before routing (e.g. tools, vision, embeddings).
- Use bounded retries and request timeouts to prevent retry storms.
