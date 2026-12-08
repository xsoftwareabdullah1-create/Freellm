# Freellm

Freellm is an independent, public, OpenAI-compatible multi-provider AI gateway for web and Android clients.

## Public access

- Anyone can open the website and create an account; there is no administrator invite code, admin email, or admin key.
- Each account can create and revoke its own Freellm API keys.
- API keys are personal credentials used to identify the account and enforce its monthly quota. They are not administrator keys.
- Provider credentials remain server-side and are never sent to browsers or APKs.
- The current per-account monthly quota target is 12,000,000,000 tokens. This is a quota ceiling, not guaranteed inference capacity; actual availability depends on configured upstream providers and their quotas.

## Live web frontend

https://xsoftwareabdullah1-create.github.io/Freellm/

The static frontend is hosted on GitHub Pages. The API Worker and D1 database must be deployed and configured before public account registration and inference can work end-to-end.

## Architecture

- `worker/`: TypeScript gateway API (Cloudflare Workers runtime)
- `database/`: Cloudflare D1 schema and migrations
- `web/`: public multi-page dashboard
- `android/`: native Java/XML Android client

GitHub Pages hosts the static frontend. The API runs separately on the Cloudflare Worker. Provider/model routes are provisioned by the platform deployment owner through the database/deployment process, not through a public admin dashboard.

## Current limitations

This is an early gateway foundation, not yet a production-ready public inference service. Streaming, robust abuse/rate controls, atomic quota reservation, provider health checks, email verification, password recovery, and production deployment checks still need implementation. Public account creation does not imply that upstream model capacity is already connected.
