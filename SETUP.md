# PolyBoot — Easy Client Setup

**Only two things you need to do:**

1. Put all API keys into `.env`
2. Run **one SQL script** in Supabase

That’s it. Then install and start the app.

---

## Step 1 — Create a Supabase project

1. Go to [https://supabase.com/dashboard](https://supabase.com/dashboard) and create a project (or use an existing one).
2. Wait until the project is **Healthy**.
3. Note your **Project URL** (looks like `https://xxxxx.supabase.co`).

---

## Step 2 — Put all API keys (`.env`)

### 2a. Copy the example file

From the project folder (PowerShell):

```powershell
cd "C:\Users\mrlcr\Downloads\poly ( Last work )"
copy .env.example .env
```

### 2b. Open Supabase → Settings → API Keys

Dashboard path:

| What you need | Where in Supabase |
|---------------|-------------------|
| Project URL | **Settings → Data API** (or API) → Project URL |
| Publishable / anon key | **Settings → API Keys** → Publishable (or legacy **anon public**) |
| Service role key | **Settings → API Keys** → **service_role** → Reveal → Copy |
| Project ref | The `xxxxx` part of `https://xxxxx.supabase.co` |

### 2c. Fill `.env` (required keys)

Open `.env` in any editor and replace the placeholders:

```env
# ---- FRONTEND (safe in browser) ----
VITE_SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_OR_ANON_KEY
VITE_SUPABASE_PROJECT_ID=YOUR-PROJECT-REF

# ---- SERVER (never share / never put in frontend code) ----
SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_OR_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY=YOUR_SERVICE_ROLE_KEY

# Encrypt wallet private keys at rest (generate once, keep forever for this DB)
WALLET_ENCRYPTION_KEY=PASTE_openssl_rand_hex_32

# House / settlement wallet on Polygon (MetaMask → Account details → private key)
HOUSE_WALLET_PRIVATE_KEY=0xYOUR_POLYGON_PRIVATE_KEY

# Polygon RPC (Alchemy / Infura / QuickNode / public)
POLYGON_RPC_URL=https://polygon-rpc.com

# Protect worker + cron API routes
POLYMARKET_WORKER_SECRET=PASTE_openssl_rand_hex_32
CRON_SECRET=PASTE_openssl_rand_hex_32

# This app’s public URL (local dev)
APP_HOST=http://localhost:8080
```

### 2d. Generate secrets (Windows PowerShell)

```powershell
# Run twice — once for WALLET_ENCRYPTION_KEY, once for each secret
-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
```

Or if you have OpenSSL:

```powershell
openssl rand -hex 32
```

Paste each generated value into the matching line in `.env`.

### 2e. Key cheatsheet

| Variable | Purpose | Safe in browser? |
|----------|---------|------------------|
| `VITE_SUPABASE_URL` | Frontend talks to Supabase | Yes |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Login / RLS-scoped reads | Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | Server bypasses RLS (wallets, orders, keys) | **NO** |
| `WALLET_ENCRYPTION_KEY` | AES encrypt trading private keys | **NO** |
| `HOUSE_WALLET_PRIVATE_KEY` | On-chain funding / settlement | **NO** |
| `POLYGON_RPC_URL` | Read/write Polygon chain | Usually yes |
| `POLYMARKET_WORKER_SECRET` | Guard `/api/public/*` workers | **NO** |
| `CRON_SECRET` | Guard paper-tick / cron | **NO** |

Optional (only if you use them):

```env
# STRIPE_SECRET_KEY=sk_test_...
# STRIPE_WEBHOOK_SECRET=whsec_...
# POLYMARKET_FUNDER_ADDRESS=0x...
# POLYMARKET_SIGNATURE_TYPE=3
```

Full comments live in `.env.example`.

---

## Step 3 — Run ONE SQL script (creates everything)

This single file creates **all tables, columns, RLS policies, grants, RPCs, triggers, storage bucket, and realtime** — nothing missing for the app.

**File:**

```
scripts/POLYBOOT_ONE_SCRIPT.sql
```

### How to run

1. Open Supabase → **SQL Editor** → **New query**  
   Example: `https://supabase.com/dashboard/project/YOUR-PROJECT-REF/sql/new`
2. On your PC, open `scripts\POLYBOOT_ONE_SCRIPT.sql`
3. **Ctrl+A** → **Ctrl+C**
4. Paste into the SQL Editor
5. Click **Run** (or Ctrl+Enter)
6. Wait until it finishes. You should see a result row like:

   | status | public_tables | public_functions |
   |--------|---------------|------------------|
   | POLYBOOT_ONE_SCRIPT applied OK | (many) | (many) |

7. Open **Table Editor** — you should see tables such as `wallets`, `markets`, `orders`, `trades`, `positions`, `profiles`, etc.

> Safe to re-run: the script uses `IF NOT EXISTS` / `CREATE OR REPLACE` patterns.  
> Prefer a **fresh** Supabase project for first install.

---

## Step 4 — Install & start the app

```powershell
cd "C:\Users\mrlcr\Downloads\poly ( Last work )"
npm install
npm run dev
```

Open: [http://localhost:8080](http://localhost:8080)

### Always-on trading (browser closed)

**You do not need Python.** When the frontend tab is closed, trading continues via Node:

1. **Embedded worker (default on Node / `npm run dev`)** — the app process ticks paper + live engines every ~30–45s. Dashboard card: **Always-on backend**. Force with `ENABLE_BACKGROUND_WORKER=true`.
2. **External worker** — second terminal: `npm run worker` (calls `/api/public/paper-tick` + `live-tick`). Use if embedded is off or you want a dedicated process.

Operator flow: **Start bot** → close browser for hours → server keeps trading → open dashboard later to see fills/rewards. **Pause** / **Kill** stops engines.

1. **Sign up** with a new email/password — **no Gmail / email confirmation**  
   (app auto-approves the account and opens the dashboard immediately)  
2. After login, paper wallets are seeded automatically  
3. Open **Wallets**, **Markets**, **Rewards**, **Risk** pages  

### Test login (existing demo account)

| | |
|--|--|
| **Email** | `learner@polyboot.test` |
| **Password** | `LearnPoly123!` |

---

## Step 5 — Verify the database (recommended)

From the project root (with `.env` filled):

```powershell
node scripts/check-database-all.mjs
```

You want:

```text
FAIL=0
>>> ALL CRITICAL CHECKS PASSED — database ready for PolyBoot
```

Report is also written to `scripts/out/database-check-report.json`.

---

# Database manual (read this to understand the DB)

You manage data in Supabase:

- **Table Editor** — browse/edit rows
- **SQL Editor** — run queries
- **Authentication** — users
- **Storage** — avatars bucket

## Core tables (what they store)

| Table | What it is |
|-------|------------|
| `profiles` | User profile (email, display name, avatar) |
| `user_roles` | Roles (`admin`, trader, etc.) |
| `wallets` | Paper + live wallets, balances, encrypted keys |
| `markets` | Polymarket markets (name, tokens, midpoint) |
| `orders` | Open/filled orders |
| `trades` | Executed fills |
| `positions` | Open position size / avg price per market |
| `strategy_settings` | Engine on/off, limits, knobs per wallet |
| `wallet_transactions` | Deposits / withdrawals ledger |
| `wallet_activity` | Audit log of wallet actions |
| `rewards` | Rewards ledger |
| `risk_events` | Risk alerts / incidents |
| `copy_targets` | Copy-trading sources |
| `copy_queue` | Pending copy trades |
| `external_fills` | Live CLOB fill ingest |
| `worker_heartbeats` | Worker liveness |
| `siwe_nonces` | Wallet-login nonces (if used) |

## Important `wallets` columns

| Column | Meaning |
|--------|---------|
| `balance` / `balance_usdc` | Cash ledger (paper + live cash) |
| `balance_yes` / `balance_no` | Outcome token balances (if used) |
| `rewards_usdc` | Rewards cash shown on dashboard |
| `paper_mode` | `true` = paper, `false` = live |
| `status` | `active` / `frozen` / `disabled` |
| `encrypted_private_key` | **Secret** — never grant to browser role |
| `funder_address` | Optional CLOB V2 deposit wallet |
| `signature_type` | 0=EOA, 1=proxy, 2=Safe, 3=POLY_1271 |

## Useful SQL (manual checks)

List public tables:

```sql
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY 1;
```

Count wallets / orders:

```sql
SELECT
  (SELECT count(*) FROM public.wallets) AS wallets,
  (SELECT count(*) FROM public.orders) AS orders,
  (SELECT count(*) FROM public.markets) AS markets;
```

Who has admin:

```sql
SELECT * FROM public.user_roles WHERE role = 'admin';
```

Make yourself admin (replace UUID with your `auth.users` id):

```sql
INSERT INTO public.user_roles (user_id, role)
VALUES ('YOUR-USER-UUID', 'admin')
ON CONFLICT DO NOTHING;
```

## Security rules (do not break these)

- Browser uses **publishable/anon** key only → subject to **RLS**.
- Server uses **service_role** → full access (keep secret).
- `encrypted_private_key` is **not** selectable by `authenticated` / `anon`.
- Never commit a real `.env` to git.

---

# Checklist (copy/paste)

- [ ] Supabase project created and healthy  
- [ ] `.env` copied from `.env.example`  
- [ ] All required keys filled (URL, publishable, service_role, encryption, house key, secrets)  
- [ ] Ran `scripts/POLYBOOT_ONE_SCRIPT.sql` once in SQL Editor  
- [ ] Table Editor shows `wallets`, `markets`, `orders`, …  
- [ ] `npm install` + `npm run dev`  
- [ ] Sign up works  
- [ ] `node scripts/check-database-all.mjs` → **FAIL=0**  

---

# Troubleshooting

| Problem | Fix |
|---------|-----|
| SQL Editor error / timeout | Re-run the same one script; free tier can be slow on first apply |
| `permission denied for table wallets` | Re-run `scripts/POLYBOOT_ONE_SCRIPT.sql` (includes grants) |
| 401 / invalid API key | Re-copy **service_role** (full string, no spaces); prefer legacy JWT `eyJ...` if shown |
| Empty wallets after signup | Call fails without RPCs — re-run one script; check `ensure_my_paper_wallets` |
| Soft-delete / archive fails | One script includes fixed `protect_wallet_status` |
| Checker FAIL | Run: `node scripts/check-database-all.mjs` and fix listed items by re-running one script |

---

# Files you care about

| File | Use |
|------|-----|
| **`PolyBoot-Rewards-Farming-Guide-SINGLE.html`** | **Rewards farming only** (YES/NO neutral) — 1 self-contained HTML |
| **`PolyBoot-Rewards-Farming-Guide.docx`** | Same farming playbook as Word |
| **`PolyBoot-Client-Operations-Guide-SINGLE.html`** | Full app guide — 1 file, all screenshots embedded |
| **`PolyBoot-Client-Operations-Guide.html`** | Same self-contained full HTML |
| **`PolyBoot-Client-Operations-Guide.docx`** | Full Word guide |
| **`.env.example`** | Template for all keys |
| **`.env`** | Your real keys (local only) |
| **`scripts/POLYBOOT_ONE_SCRIPT.sql`** | **The only SQL file to run** |
| **`scripts/check-database-all.mjs`** | Verify DB is complete |
| **`SETUP.md`** | This install guide |

Older split files (`schema-bundle-safe.sql`, `repair-wallets-grants.sql`, etc.) are still in the repo for developers — **clients only need the one script above**.
