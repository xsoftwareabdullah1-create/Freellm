# Gateway API status

Implemented in the current MVP:

- `GET /health`
- `GET /v1/models` (requires a Freellm bearer key)
- `POST /v1/chat/completions` for non-streaming requests
- Provider failover for HTTP 429, 5xx and transport failures
- Monthly account token counter and usage-event records
- AES-GCM decryption of provider credentials held in D1

Not yet implemented: account registration/login, API-key issuance UI, streaming usage accounting, provider health probes, model capability negotiation, embeddings, images/audio, tool-call compatibility, and a robust atomic quota reservation. Do not expose this MVP publicly as a finished service.

Provider credential encryption format: base64(12-byte IV || AES-GCM ciphertext). `ENCRYPTION_KEY` is base64-encoded 32-byte key material. API key hashes are SHA-256(token + API_KEY_PEPPER).
