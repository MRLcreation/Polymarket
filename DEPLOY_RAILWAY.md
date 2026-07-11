# Railway Deployment

## Build & runtime

Railway builds from `Dockerfile` (see `railway.json`). The image forces
`NITRO_PRESET=node-server` so the output is a Node server (`.output/server/index.mjs`)
instead of the default Cloudflare Workers bundle. Railway injects `PORT`
automatically; Nitro's node-server preset binds to it.

- Build command: (Docker) — `bun run build` with `NITRO_PRESET=node-server`
- Start command: `bun run .output/server/index.mjs`
- Healthcheck: `GET /api/public/health`

## Required environment variables

Set these in Railway → Service → Variables. Values marked "from Lovable Cloud"
must be copied out of the Lovable Cloud backend UI — the AI cannot read them.

Server (never expose to browser):

| Variable                     | Source                          |
| ---------------------------- | ------------------------------- |
| `SUPABASE_URL`               | Lovable Cloud → Backend → Config |
| `SUPABASE_PUBLISHABLE_KEY`   | Lovable Cloud → Backend → Config |
| `SUPABASE_SERVICE_ROLE_KEY`  | Lovable Cloud → Backend → Config (rotated — copy the current value) |
| `SUPABASE_PROJECT_ID`        | Lovable Cloud → Backend → Config |
| `LOVABLE_API_KEY`            | Lovable Cloud (only if using Lovable AI/connectors) |
| `CRON_SECRET`                | Random 32+ char string, shared with the Supabase Edge Function `paper-tick` |
| `STRIPE_WEBHOOK_SECRET`      | Stripe dashboard (if webhooks used) |

Client-visible (must be present at BUILD time — Railway needs them as build args
or plain variables since Vite inlines them):

| Variable                          | Value                                         |
| --------------------------------- | --------------------------------------------- |
| `VITE_SUPABASE_URL`               | Same as `SUPABASE_URL`                        |
| `VITE_SUPABASE_PUBLISHABLE_KEY`   | Same as `SUPABASE_PUBLISHABLE_KEY`            |
| `VITE_SUPABASE_PROJECT_ID`        | Same as `SUPABASE_PROJECT_ID`                 |

Optional (only if the corresponding feature is used):

- `POLYMARKET_API_KEY`, `POLYMARKET_SECRET`, `POLYMARKET_PASSPHRASE`
- `POLYGON_RPC_URL`
- `RESEND_API_KEY`

## Database

Supabase is the database. Do NOT provision a Railway Postgres — the app
connects to Supabase over HTTPS using `SUPABASE_URL` + the keys above.
The `docker-compose.yml` in this repo is for local dev only; Railway
ignores it.

## Getting the rotated service-role key

`SUPABASE_SERVICE_ROLE_KEY` was rotated. The current value is injected into
the Lovable Cloud runtime and is not shown in the AI chat or in `.env`. To
retrieve it for Railway:

1. Open Lovable Cloud → Backend view.
2. Copy `SUPABASE_SERVICE_ROLE_KEY` from the secrets/config panel.
3. Paste it into Railway → Variables.

Repeat if you rotate again — Railway does not auto-sync.

## After first deploy

- Verify `/api/public/health` returns 200.
- Point the Supabase Edge Function `paper-tick` `APP_URL` at the Railway URL
  (or your custom domain) and confirm `CRON_SECRET` matches.
- Configure Stripe webhook (if used) to POST to
  `https://<railway-domain>/api/public/webhooks/stripe`.
