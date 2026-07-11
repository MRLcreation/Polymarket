# Backend E2E without Lovable service-role key

## Why local backend breaks

This app’s server code uses `SUPABASE_SERVICE_ROLE_KEY` for:

- reading encrypted private keys (column is revoked from normal users)
- inserting/settling live & paper trades as admin
- deposit credit RPCs, cron ticks, cancel-all, readiness

**Lovable Cloud** often **owns** the Supabase project and **does not give you** the service role key.  
Your publishable/anon key is not enough for those paths.

---

## Options (best → fallback)

### Option A — Best for full control: **Your own Supabase project** (recommended)

You already have full SQL migrations in `supabase/migrations/`. You do **not** need Lovable’s secret key.

1. Create a free project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. Copy **Project URL**, **publishable/anon key**, **service_role key**.
3. Put them in `.env` (local) / Railway (deploy).
4. Apply migrations (SQL Editor → run files in order, or `supabase db push` if CLI linked).
5. Point the app at **your** project (not Lovable Cloud).
6. Keep using Lovable only for UI if you want — backend is yours.

**E2E you get:** paper tick, live tick, deposits, wallets, keys — full backend locally.

```env
SUPABASE_URL=https://YOUR_REF.supabase.co
SUPABASE_PUBLISHABLE_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...          # you own this
VITE_SUPABASE_URL=https://YOUR_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=...
WALLET_ENCRYPTION_KEY=...              # openssl rand -hex 32
CRON_SECRET=...
POLYMARKET_WORKER_SECRET=...
POLYGON_RPC_URL=https://polygon-bor-rpc.publicnode.com
APP_HOST=http://localhost:8080
# HOUSE_WALLET_PRIVATE_KEY=0x...       # only if you need on-chain reward payouts
```

### Option B — Best if you stay on Lovable Cloud: **E2E only on Lovable preview/deploy**

Lovable injects `SUPABASE_SERVICE_ROLE_KEY` **on their server**, not in your downloadable `.env`.

| Where | Backend E2E |
|-------|-------------|
| Local `npm run dev` | Partial (UI + public APIs only) |
| Lovable preview / Cloud deploy | Full (paper/live server paths that need admin) |

**How to test:**

1. Push/sync this code to Lovable.
2. Open the **preview URL** (not localhost).
3. Sign in → paper bot → Live readiness.
4. Use Lovable’s logs for server errors.

Local machine will **never** get full backend E2E without a service role.

### Option C — Local Docker Supabase (full offline E2E)

```bash
# requires Docker + Supabase CLI
npx supabase init   # if needed
npx supabase start
npx supabase db reset   # applies migrations
```

CLI prints local URL + anon + **service_role**. Put those in `.env`.  
Same full E2E as Option A, entirely on your PC.

### Option D — Heavy refactor: no service role (not recommended short-term)

Replace every `supabaseAdmin` call with:

- user JWT + RLS, and/or  
- `SECURITY DEFINER` Postgres RPCs that enforce `auth.uid()`

This is weeks of work and easy to get wrong on custody/keys. Prefer A or C.

---

## What Lovable Cloud can / cannot do

| Capability | Lovable Cloud | Own Supabase |
|------------|---------------|--------------|
| See service_role key | Usually **no** | **Yes** |
| Local full backend E2E | **No** | **Yes** |
| Preview full backend E2E | **Yes** | **Yes** |
| Apply custom SQL migrations yourself | Limited / chat-based | Full SQL editor |
| Export keys for wallet encrypt | Only if they inject `WALLET_ENCRYPTION_KEY` | You set it |

---

## Recommended plan for you

1. **Today (fast):** Test backend E2E on **Lovable preview** (Option B).  
2. **Best long-term:** Create **your own Supabase** (Option A), apply migrations from this repo, put service_role in `.env`, run local full E2E.  
3. Keep Lovable for UI iteration if useful; own the backend.

---

## After Option A is set — smoke checklist

```powershell
cd "C:\Users\mrlcr\Downloads\poly ( Last work )"
npm run dev

# sync markets
$cron = (Get-Content .env | ? { $_ -match '^CRON_SECRET=' }) -replace '^CRON_SECRET=',''
Invoke-RestMethod -Method POST -Uri http://localhost:8080/api/public/sync-markets -Headers @{ "x-cron-secret" = $cron }

# paper tick (needs engine_running paper wallets)
Invoke-RestMethod -Method POST -Uri http://localhost:8080/api/public/paper-tick -Headers @{ "x-cron-secret" = $cron }
```

In app: Live mode → **Live readiness** panel → all critical green → Start Bot.
