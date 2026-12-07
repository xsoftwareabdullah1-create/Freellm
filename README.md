# Freellm

Freellm is an independent, OpenAI-compatible multi-provider AI gateway for web and Android clients.

> **Important:** the 12-billion-token monthly allowance is a product quota target per account, not a promise that free upstream inference capacity is already funded. Actual requests are limited by the connected providers' published quotas and availability.

## Planned capabilities

- Email/password accounts with signed sessions
- Personal Freellm API key creation, listing and revocation
- One Freellm API key for compatible clients
- OpenAI-compatible chat completions and model listing
- Provider adapters with health checks, rate-limit awareness and failover
- Encrypted upstream credentials; secrets never shipped to browsers or APKs
- Per-user monthly token accounting (target: 12,000,000,000 tokens)
- Admin dashboard, playground, model catalog and usage analytics
- Web client and native Android client

## Live web frontend

https://xsoftwareabdullah1-create.github.io/Freellm/

The static frontend is deployed. The API Worker and D1 database still need your Cloudflare account configuration and secrets before account/API requests can work end-to-end.

## Architecture

- `worker/`: TypeScript gateway API (Cloudflare Workers runtime)
- `database/`: Cloudflare D1 schema and migrations
- `web/`: static dashboard, deployable to GitHub Pages
- `android/`: native Java/XML Android client

GitHub Pages hosts only the static web frontend. The API runs separately on the Worker.

## Development

See [ARCHITECTURE.md](ARCHITECTURE.md) and [worker/README.md](worker/README.md).

## Status

Early foundation. Basic account registration/login and API-key management are implemented. Provider adapters, production-grade streaming, atomic quota enforcement, email verification, password recovery, abuse controls, and deployment must be completed and tested before public use.
