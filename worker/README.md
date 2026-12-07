# Freellm gateway worker

Cloudflare Worker API runtime backed by D1. GitHub Pages is not an API host; deploy this worker separately.

## Setup

1. Install Node.js 20+ and npm.
2. Run `npm install` in this directory.
3. Create a D1 database and replace the placeholder database ID in `wrangler.toml`.
4. Apply the schema: `npx wrangler d1 execute freellm --file=../database/schema.sql`.
5. Set secrets using `wrangler secret put ENCRYPTION_KEY`, `wrangler secret put API_KEY_PEPPER`, and `wrangler secret put SESSION_SECRET`; never put credentials in source files.
6. Run `npm run dev` locally.

The current repository foundation does not yet implement account authentication, provider adapters, or production chat routing. Those are the next implementation slices.

## Account API

- `POST /auth/register` — create account (email + password, minimum 10 characters)
- `POST /auth/login` — exchange credentials for a 7-day bearer session
- `GET /auth/me` — current account and quota summary
- `GET /auth/api-keys` — list active key prefixes and metadata
- `POST /auth/api-keys` — create a Freellm API key (secret returned once)
- `DELETE /auth/api-keys/:id` — revoke an owned key

The session token is signed with `SESSION_SECRET`. The password hash uses PBKDF2-SHA-256 with 210,000 iterations and a per-account random salt. This initial account slice does not yet include email verification, password reset, session revocation, CAPTCHA, or distributed rate limiting; deploy only after adding those protections.
