# Freellm gateway worker

Cloudflare Worker API runtime backed by D1. GitHub Pages is not an API host; deploy this worker separately.

## Setup

1. Install Node.js 20+ and npm.
2. Run `npm install` in this directory.
3. Create a D1 database and replace the placeholder database ID in `wrangler.toml`.
4. Apply the schema: `npx wrangler d1 execute freellm --file=../database/schema.sql`.
5. Set secrets using `wrangler secret put`; never put credentials in source files.
6. Run `npm run dev` locally.

The current repository foundation does not yet implement account authentication, provider adapters, or production chat routing. Those are the next implementation slices.
