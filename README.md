<div align="center">

<img src="assets/readme/hero.svg" alt="Polymarket Liquidity Suite" width="100%" />

<br/>

# Polymarket Liquidity Suite

### PolyBoot — paper & live control room for Polymarket liquidity

**One terminal for practice trading, live CLOB execution, delta-neutral rewards, risk, and wallet ops.**

<br/>

[![Stack](https://img.shields.io/badge/TanStack_Start-React_19-111111?style=for-the-badge&labelColor=0F172A)](#-technology-ecosystem)
[![Backend](https://img.shields.io/badge/Supabase-Postgres_Auth_RLS-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](#-technology-ecosystem)
[![Chain](https://img.shields.io/badge/Polygon-pUSD_CLOB-8247E5?style=for-the-badge&logo=polygon&logoColor=white)](#-technology-ecosystem)
[![Setup](https://img.shields.io/badge/Setup-keys_+_one_SQL-8B5CF6?style=for-the-badge)](#-installation)
[![License](https://img.shields.io/badge/License-Private-64748B?style=for-the-badge)](#-license)

<br/>

`Paper` · real prices · simulated fills &nbsp;&nbsp;|&nbsp;&nbsp; `Live` · real wallets · real Polymarket CLOB

<br/>

</div>

---

<br/>

## ✦ About the project

**Polymarket Liquidity Suite** (internally **PolyBoot**) is a full-stack trading desk for operators who want to:

- Practice market making and rewards farming in **Paper** mode (ledger cash, real Polymarket mid/books)
- Switch to **Live** mode and place **real CLOB orders** when key wallets, funder config, and pUSD balance allow
- Run **delta-neutral YES/NO** quote logic aimed at liquidity rewards
- Manage **encrypted wallets**, deposits, withdrawals, risk limits, copy-trading, and diagnostics from one UI

It is **not** a public consumer exchange. It is an **operator control room**: engines, audit logs, kill switch, and worker APIs.

> **Honest scope:** Live success depends on funded Polygon wallets, CLOB V2 funder/signature setup, RPC health, and your own capital. Paper never spends chain funds.

<br/>

---

<br/>

## ◎ Key features

<table>
<tr>
<td width="33%" valign="top">

### ⚡ Dual trading modes

Header-level **Paper / Live** toggle scopes wallets, tickets, engines, and balances. Paper uses simulated fills; Live uses `@polymarket/clob-client` / V2 paths.

`useTradingMode` `CLOB`

</td>
<td width="33%" valign="top">

### ⟡ Live engine desk

Manual ticket, live order book, depth chart, cancel, and emergency kill. Ticket wallet is bound to the header mode.

`/engine` `order book`

</td>
<td width="33%" valign="top">

### ◎ Rewards farming

Delta-neutral YES/NO quoting, reward ticks, strategy settings, and a rewards audit log with timeline filters.

`/reward-engine` `/rewards`

</td>
</tr>
<tr>
<td width="33%" valign="top">

### ◆ Bot dashboard

Start / pause engines, autopilot status, equity & cash, kill switch, ledger reconciliation, activity feed.

`/` `engine_running`

</td>
<td width="33%" valign="top">

### ↗ Wallet vault

Generate / import / watch wallets, AES-encrypted private keys at rest, CLOB funder + signature type, deposits & on-chain withdraw.

`/wallets` `WALLET_ENCRYPTION_KEY`

</td>
<td width="33%" valign="top">

### ◇ Risk & controls

Exposure / loss limits, kill switch, diagnostics for markets & ledger, copy-trading queue (3-step flow).

`/risk` `/diagnostics` `/copy-trading`

</td>
</tr>
</table>

<br/>

---

<br/>

## ◈ Product surface

| Area | Route | What it does |
|------|--------|--------------|
| **Bot Dashboard** | `/` | Equity, start/stop engines, autopilot, kill switch |
| **Live Engine** | `/engine` | Ticket, book, depth, orders, DN quotes panel |
| **Markets** | `/markets`, `/market/:id`, `/event/:slug` | Browse, trade, event views |
| **Bot Rules** | `/strategy` | Per-wallet strategy & engine flags |
| **Risk** | `/risk` | Exposure, daily loss, emergency stop |
| **Copy Trading** | `/copy-trading` | Targets, queue, feed |
| **Reward Engine** | `/reward-engine` | Tick scoring, strategy params, markets |
| **Rewards Audit** | `/rewards` | Tick log, filters, timeline |
| **Wallets** | `/wallets` | Keys, CLOB setup, deposit / withdraw |
| **Withdrawals** | `/withdrawals` | Outbound history & reconcile |
| **Profile** | `/profile` | Account profile / avatar |
| **Diagnostics** | `/diagnostics` | Market & system checks |
| **Admin** | `/admin/*` | Users, activity, settings (admin role) |
| **Auth** | `/auth` | Sign in / register (auto-confirm signup) |

<br/>

---

<br/>

## ⚡ How it works

<div align="center">
<img src="assets/readme/workflow.svg" alt="How PolyBoot works" width="100%" />
</div>

<br/>

<table>
<tr>
<td width="50%" valign="top">

### Paper

1. Sign up → paper wallets seed  
2. Toggle **Paper** in the header  
3. Start bot or place tickets on `/engine`  
4. Fills hit the **app ledger** (not chain)  
5. Rewards ticks store scores for audit  

Real Polymarket prices / books. Fake cash.

</td>
<td width="50%" valign="top">

### Live

1. Import / generate a **key wallet**  
2. Configure CLOB funder + signature type  
3. Fund **pUSD** on Polygon  
4. Toggle **Live**, start engines when ready  
5. Orders go to Polymarket **CLOB**  

Real money. Use kill switch and risk limits.

</td>
</tr>
</table>

<br/>

**Always-on automation:** the browser autopilot only runs while a session is open. For unattended ticks use:

```bash
npm run worker
# → scripts/worker-loop.mjs → POST /api/public/* with CRON / worker secrets
```

Jobs include paper-tick, live-tick, deposit / withdrawal polls, market sync, rewards sync, and related reconcile paths under `src/routes/api/public/`.

<br/>

---

<br/>

## ⟡ Architecture

<div align="center">
<img src="assets/readme/architecture.svg" alt="Architecture diagram" width="100%" />
</div>

<br/>

| Layer | Implementation |
|-------|----------------|
| **UI** | React 19, TanStack Router, TanStack Query, Tailwind CSS 4, Radix / shadcn-style components, Recharts |
| **App server** | TanStack Start (Vite + Nitro), server functions (`.functions.ts`), SSR entry `src/server.ts` |
| **Auth** | Supabase Auth; `registerDirect` auto-confirms email (no Gmail loop) |
| **Database** | Supabase Postgres, RLS, realtime publications, storage (avatars) |
| **Trading** | Paper: `paper-tick-simple.server.ts`, matcher, ledger · Live: `polymarket-live.server.ts`, `live-trading.functions.ts` |
| **Strategy** | Pure DN builder `dn-strategy.ts`; reward math in `reward-engine.ts` |
| **Chain** | Polygon primary (pUSD collateral); multi-chain deposit config in `chains.ts` (Polygon, Ethereum, Base, Arbitrum, Optimism) |
| **Web3 UI** | wagmi, viem, RainbowKit (wallet connect / link flows) |
| **Worker** | `scripts/worker-loop.mjs` + optional Supabase Edge Function `supabase/functions/paper-tick` |
| **Deploy** | Docker / Railway (`NITRO_PRESET=node-server`), health `GET /api/public/health` |

<br/>

---

<br/>

## ◆ Technology ecosystem

<div align="center">

**Languages & runtime**

<br/>

<img src="https://skillicons.dev/icons?i=ts,js,nodejs,react,vite,html,css,supabase" alt="TypeScript JavaScript Node React Vite HTML CSS Supabase" />

<br/><br/>

**Product libraries**

<br/>

<img src="https://img.shields.io/badge/TanStack_Start-FF4154?style=flat-square&logo=react&logoColor=white" alt="TanStack Start"/>
<img src="https://img.shields.io/badge/TanStack_Query-FF4154?style=flat-square" alt="TanStack Query"/>
<img src="https://img.shields.io/badge/TanStack_Router-FF4154?style=flat-square" alt="TanStack Router"/>
<img src="https://img.shields.io/badge/Tailwind_CSS_4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind"/>
<img src="https://img.shields.io/badge/Zod-3E67B1?style=flat-square" alt="Zod"/>
<img src="https://img.shields.io/badge/Recharts-8884d8?style=flat-square" alt="Recharts"/>
<img src="https://img.shields.io/badge/ethers.js_v5-3C3C3D?style=flat-square&logo=ethereum&logoColor=white" alt="ethers"/>
<img src="https://img.shields.io/badge/viem-213147?style=flat-square" alt="viem"/>
<img src="https://img.shields.io/badge/wagmi-1C1C1C?style=flat-square" alt="wagmi"/>
<img src="https://img.shields.io/badge/Polymarket_CLOB-1a1a2e?style=flat-square" alt="Polymarket"/>
<img src="https://img.shields.io/badge/Playwright-2EAD33?style=flat-square&logo=playwright&logoColor=white" alt="Playwright"/>
<img src="https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker"/>
<img src="https://img.shields.io/badge/Railway-0B0D0E?style=flat-square&logo=railway&logoColor=white" alt="Railway"/>

</div>

<br/>

---

<br/>

## ↗ Product preview

Screens captured from this codebase (`scripts/out/guide-screens/`). Paths work when the repo includes those assets.

<table>
<tr>
<td width="50%" align="center">
<img src="scripts/out/guide-screens/dashboard.png" alt="Dashboard" width="100%"/>
<br/><sub>Bot Dashboard</sub>
</td>
<td width="50%" align="center">
<img src="scripts/out/guide-screens/engine.png" alt="Engine" width="100%"/>
<br/><sub>Live Engine</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
<img src="scripts/out/guide-screens/markets.png" alt="Markets" width="100%"/>
<br/><sub>Markets</sub>
</td>
<td width="50%" align="center">
<img src="scripts/out/guide-screens/wallets.png" alt="Wallets" width="100%"/>
<br/><sub>Wallets</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
<img src="scripts/out/guide-screens/reward-engine.png" alt="Reward Engine" width="100%"/>
<br/><sub>Reward Engine</sub>
</td>
<td width="50%" align="center">
<img src="scripts/out/guide-screens/risk.png" alt="Risk" width="100%"/>
<br/><sub>Risk Controls</sub>
</td>
</tr>
</table>

<br/>

---

<br/>

## ✦ Installation

### Prerequisites

- **Node.js** 20+ (or **Bun** for Docker/Railway image)
- A **Supabase** project
- Optional: Polygon RPC (Alchemy / Infura / QuickNode / public) for live chain ops

### 1 · Clone & install

```bash
git clone <your-repo-url>
cd <project-folder>
npm install
```

### 2 · Environment

```bash
cp .env.example .env
```

Fill required keys (see [Environment](#-environment-setup)). Full client walkthrough: **[SETUP.md](./SETUP.md)**.

### 3 · Database (one SQL script)

In Supabase → **SQL Editor**, paste and run:

```text
scripts/POLYBOOT_ONE_SCRIPT.sql
```

Creates tables, RLS, grants, RPCs, storage, and realtime pieces the app expects. Safe patterns use `IF NOT EXISTS` / `CREATE OR REPLACE`. Prefer a **fresh** project for first install.

Verify:

```bash
node scripts/check-database-all.mjs
```

Expect `FAIL=0` and the “ALL CRITICAL CHECKS PASSED” banner.

### 4 · Run locally

```bash
npm run dev
```

Open **http://localhost:8080** (see `APP_HOST` / Vite host config in this project).

```bash
# Optional always-on worker (separate terminal)
npm run worker
```

<br/>

---

<br/>

## ◎ Environment setup

Values and comments live in **`.env.example`**. Never commit real secrets.

### Required

| Variable | Role | Browser? |
|----------|------|----------|
| `VITE_SUPABASE_URL` | Supabase project URL | Yes |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Anon / publishable key | Yes |
| `VITE_SUPABASE_PROJECT_ID` | Project ref | Yes |
| `SUPABASE_URL` | Same URL (server) | **No** |
| `SUPABASE_PUBLISHABLE_KEY` | Server publishable | **No** |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role (RLS bypass) | **No** |
| `WALLET_ENCRYPTION_KEY` | AES for private keys at rest (`openssl rand -hex 32`) | **No** |
| `HOUSE_WALLET_PRIVATE_KEY` | House / settlement EOA on Polygon | **No** |
| `POLYGON_RPC_URL` | Polygon JSON-RPC | Prefer private |
| `POLYMARKET_WORKER_SECRET` | HMAC for worker posts | **No** |
| `CRON_SECRET` | Cron / paper-tick guard | **No** |
| `APP_HOST` | Public app base URL (e.g. `http://localhost:8080`) | — |

### Optional

| Variable | Role |
|----------|------|
| `POLYMARKET_FUNDER_ADDRESS` | CLOB V2 deposit funder |
| `POLYMARKET_SIGNATURE_TYPE` | `0` EOA · `1` proxy · `2` Safe · `3` POLY_1271 (common for deposit wallets) |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | Only if using `/api/public/webhooks/stripe` |
| `SIM_EASY_FILLS` | Paper debug: easier fills |
| `DATABASE_URL` | Direct Postgres (scratch scripts only) |
| `NITRO_PRESET` | `node-server` for Docker/Railway builds |

Generate secrets (PowerShell):

```powershell
-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
```

or `openssl rand -hex 32`.

<br/>

---

<br/>

## ⚡ Usage

### Daily operator path

1. Sign in at `/auth` (signup is auto-confirmed by the app).  
2. Choose **Paper** or **Live** in the shell.  
3. **Wallets** — seed / import keys; for Live set funder + signature type and fund pUSD.  
4. **Dashboard** — Start bot when ready; red = stopped, green glow = running.  
5. **Engine** — manual ticket + book, or let autopilot / worker tick.  
6. **Reward Engine** / **Rewards** — farm and audit.  
7. **Risk** — limits and kill switch.  
8. **Withdrawals** — outbound history & chain reconcile.

### Scripts (`package.json`)

| Command | Purpose |
|---------|---------|
| `npm run dev` | Vite / TanStack Start dev server |
| `npm run build` | Production build |
| `npm run preview` | Preview build |
| `npm run lint` | ESLint |
| `npm run format` | Prettier |
| `npm run worker` | Always-on public API tick loop |
| `npm run test:e2e` | Playwright suite |
| `npm run test:e2e:install` | Install Playwright Chromium |

### Additional tooling (repo scripts)

| Path | Purpose |
|------|---------|
| `scripts/check-database-all.mjs` | Schema / grants readiness |
| `scripts/e2e-*.mjs` | Focused Playwright-style delivery checks |
| `scripts/make-client-user-guide.mjs` | Client operations guide |
| `scripts/make-rewards-farming-guide.mjs` | Rewards farming guide |
| `scripts/POLYBOOT_ONE_SCRIPT.sql` | Full DB bootstrap |

Docs also available:

- [SETUP.md](./SETUP.md) — client keys + one SQL  
- [DEPLOY_RAILWAY.md](./DEPLOY_RAILWAY.md) — Railway / Docker  
- [PolyBoot-Client-Operations-Guide.html](./PolyBoot-Client-Operations-Guide.html)  
- [PolyBoot-Rewards-Farming-Guide.html](./PolyBoot-Rewards-Farming-Guide.html)

<br/>

---

<br/>

## ◇ Public API surface

Authenticated operator UI uses TanStack **server functions**. Unattended automation hits:

| Endpoint area | Examples |
|---------------|----------|
| Health | `GET /api/public/health` |
| Ticks | `POST /api/public/paper-tick`, `live-tick` |
| Sync | `sync-markets`, `sync-rewards` |
| Treasury | `poll-deposits`, `poll-withdrawals` |
| Ops | `reconcile-orders`, `heartbeat`, `ingest-fill`, `strategy` |
| Copy | `copy-queue.claim`, `copy-queue.complete` |
| Webhooks | `POST /api/public/webhooks/stripe` (optional) |

Guarded by **`CRON_SECRET`** and/or **`POLYMARKET_WORKER_SECRET`** (HMAC). Do not expose these routes without secrets.

<br/>

---

<br/>

## ⟡ Project structure

```text
├── assets/readme/          # README hero & diagrams
├── public/                 # favicon
├── scripts/
│   ├── POLYBOOT_ONE_SCRIPT.sql
│   ├── worker-loop.mjs
│   ├── check-database-all.mjs
│   ├── e2e-*.mjs
│   └── out/                # e2e reports & guide screenshots
├── src/
│   ├── assets/             # brand wallet icon
│   ├── components/         # shell, trading panels, UI kit
│   ├── hooks/              # mode, portfolio, autopilot, realtime
│   ├── integrations/       # Supabase client, auth middleware
│   ├── lib/                # server trading, DN, rewards, wallets
│   ├── routes/
│   │   ├── _authenticated/ # operator pages
│   │   ├── api/public/     # worker endpoints
│   │   ├── auth.tsx
│   │   └── __root.tsx
│   ├── styles.css
│   ├── router.tsx
│   └── server.ts
├── supabase/
│   ├── migrations/
│   └── functions/paper-tick/
├── tests/e2e/
├── Dockerfile
├── railway.json
├── SETUP.md
├── DEPLOY_RAILWAY.md
└── package.json
```

<br/>

---

<br/>

## ↗ Deployment

### Docker / Railway

- Build image: `Dockerfile` sets `NITRO_PRESET=node-server`
- Start: `bun run .output/server/index.mjs` (see `railway.json`)
- Healthcheck: `GET /api/public/health`
- Inject all env vars from the table above (including `VITE_*` at **build** time for Vite inlines)

Details: **[DEPLOY_RAILWAY.md](./DEPLOY_RAILWAY.md)**.

### Database

Use **Supabase only** for production data. Do not provision a separate Railway Postgres for the app’s primary store.

### Worker in production

Run `npm run worker` (or a process manager / cron) against your public `APP_HOST` with matching secrets. Optionally deploy `supabase/functions/paper-tick` with the same `CRON_SECRET`.

<br/>

---

<br/>

## ◆ Security notes

- **Service role**, **wallet encryption key**, **house private key**, and **worker secrets** must never ship to the client or public repos.  
- Private keys are stored encrypted; reveal paths are server-gated.  
- RLS scopes user data; server functions use service role only where required.  
- Live trading can lose real funds — use risk limits and kill switch.  
- This README does **not** publish demo passwords; see local **SETUP.md** for learner accounts if your deployment includes them.

<br/>

---

<br/>

## ◎ Roadmap (in-app)

The product includes an in-app **`/roadmap`** page for planned modules. Treat it as product status inside the running app, not as external marketing claims.

<br/>

---

<br/>

## ✦ Contributing

This repository is marked **private** in `package.json`. If you open it for collaborators:

1. Branch from the default branch  
2. Keep secrets out of commits  
3. Run `npm run lint` and relevant `scripts/e2e-*.mjs` or `npm run test:e2e` for your change  
4. Prefer small PRs with a clear Paper vs Live impact note  

<br/>

---

<br/>

## ⟡ License

No open-source license file is present in this repository. Treat the code as **proprietary / private** unless the owner adds a `LICENSE`.

<br/>

---

<br/>

## ↗ Further reading

| Document | Contents |
|----------|----------|
| [SETUP.md](./SETUP.md) | Keys + one SQL bootstrap |
| [DEPLOY_RAILWAY.md](./DEPLOY_RAILWAY.md) | Railway / Docker |
| [MIGRATE_OWN_SUPABASE.md](./MIGRATE_OWN_SUPABASE.md) | Own Supabase migration notes |
| Client HTML guides | `PolyBoot-*-Guide*.html` in repo root |

<br/>

<div align="center">

<br/>

**Polymarket Liquidity Suite · PolyBoot**

`Paper practice` · `Live CLOB` · `Rewards` · `Risk` · `Wallets`

<br/>

<sub>Built with TanStack Start · Supabase · Polymarket CLOB · Polygon</sub>

<br/>

</div>
