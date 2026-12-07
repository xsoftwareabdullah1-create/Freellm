# Freellm gateway worker

Cloudflare Worker API runtime backed by D1. GitHub Pages is not an API host; deploy this worker separately.

## Setup

1. Install Node.js 20+ and npm.
2. Run `npm install` in this directory.
3. Create a D1 database and replace the placeholder database ID in `wrangler.toml`.
4. Apply the migration: `npx wrangler d1 migrations apply freellm`.
5. Set secrets using `wrangler secret put ENCRYPTION_KEY`, `wrangler secret put API_KEY_PEPPER`, and `wrangler secret put SESSION_SECRET`; never put credentials in source files.
6. Run `npm run dev` locally.

The current MVP implements account registration/login, API-key management, admin provider/model setup, non-streaming OpenAI-compatible chat requests, and basic provider failover. It is not production-ready yet: streaming, email verification, password recovery, abuse controls, atomic quota reservations, provider health checks, and broader API compatibility remain unfinished.

## Account API

- `POST /auth/register` — create account (email + password, minimum 10 characters)
- `POST /auth/login` — exchange credentials for a 7-day bearer session
- `GET /auth/me` — current account and quota summary
- `GET /auth/api-keys` — list active key prefixes and metadata
- `POST /auth/api-keys` — create a Freellm API key (secret returned once)
- `DELETE /auth/api-keys/:id` — revoke an owned key

The session token is signed with `SESSION_SECRET`. The password hash uses PBKDF2-SHA-256 with 210,000 iterations and a per-account random salt. This initial account slice does not yet include email verification, password reset, session revocation, CAPTCHA, or distributed rate limiting; deploy only after adding those protections.

## Required runtime configuration

Set these secrets before using accounts and provider routing:

- `ENCRYPTION_KEY`: base64-encoded 32 random bytes for AES-256-GCM.
- `API_KEY_PEPPER`: long random secret used when hashing Freellm API keys.
- `SESSION_SECRET`: long random secret used to sign seven-day sessions.

Configure `ADMIN_EMAIL` in Worker variables. Only the account whose email exactly matches this value can manage providers and models. Generate secrets locally (for example, `openssl rand -base64 32`) and never commit them.

Admin endpoints:
- `GET /admin/providers` — list provider metadata (never returns credentials).
- `POST /admin/providers` — add an HTTPS OpenAI-compatible provider; its API key is encrypted before storage.
- `POST /admin/models` — add a public model alias and a provider route.

The initial account system does not yet include email verification, password reset, session revocation, CAPTCHA, or distributed rate limiting. The gateway is an MVP and must receive security review and abuse controls before public launch.
