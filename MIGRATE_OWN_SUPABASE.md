# Migrate to YOUR Supabase (portable backend)

Lovable Cloud often **hides** the service-role key.  
This guide moves the backend to a **Supabase project you own**, so you can:

- run full local E2E (`npm run dev`)
- manage SQL, keys, users yourself
- move hosting anywhere (Railway, VPS, Docker, etc.)

---

## What you get

| Item | Location |
|------|----------|
| Full schema — **one script (recommended)** | `scripts/POLYBOOT_ONE_SCRIPT.sql` (~200 KB) |
| Full schema (legacy bundle) | `scripts/1/schema-bundle-safe.sql` / `schema-bundle.sql` |
| Individual migrations | `supabase/migrations/*.sql` |
| One-click .env writer | `scripts/setup-own-supabase.ps1` |
| App code | Already portable — only env changes |

**Data note:** Lovable Cloud user data usually **cannot** be exported without their dashboard.  
This migration is **schema + app**. Users re-register on your project (fresh start).  
Paper/live trading state starts clean — recommended for a controlled backend.

---

## Step 1 — Create your Supabase project (2 min)

1. Go to https://supabase.com/dashboard  
2. **New project** → pick org, name, password, region  
3. Wait until status is healthy  
4. **Project Settings → API** copy:
   - Project URL  
   - `anon` / **publishable** key  
   - **service_role** key (Reveal)  

---

## Step 2 — Apply database schema (3–5 min)

1. Supabase → **SQL Editor** → New query  
2. Open on disk:  
   `C:\Users\mrlcr\Downloads\poly ( Last work )\scripts\POLYBOOT_ONE_SCRIPT.sql`  
3. Paste **entire file** → **Run**  
4. If it times out halfway:
   - Run migrations folder files **in name order** (oldest first)  
   - Or run bundle in chunks between `-- ==========` markers  

Success = no red errors. Tables like `wallets`, `orders`, `markets`, `positions` exist under **Table Editor**.

---

## Step 3 — Write local `.env`

### Easy way (interactive)

```powershell
cd "C:\Users\mrlcr\Downloads\poly ( Last work )"
powershell -ExecutionPolicy Bypass -File .\scripts\setup-own-supabase.ps1
```

Paste URL, publishable key, service_role when asked.  
It generates `WALLET_ENCRYPTION_KEY`, `CRON_SECRET`, etc.

### Manual way

Copy from `.env.own-supabase.example` into `.env` and fill values.

**Never** put `service_role` in any `VITE_` variable.

---

## Step 4 — Run the app locally

```powershell
cd "C:\Users\mrlcr\Downloads\poly ( Last work )"
npm install
npm run dev
```

Open http://localhost:8080  

1. **Sign up** a new user (your Supabase Auth)  
2. Paper wallets should seed  
3. Sync markets:

```powershell
$cron = (Get-Content .env | Where-Object { $_ -match '^CRON_SECRET=' }) -replace '^CRON_SECRET=',''
Invoke-RestMethod -Method POST -Uri "http://localhost:8080/api/public/sync-markets" `
  -Headers @{ "x-cron-secret" = $cron }
```

4. Dashboard → paper Start Bot  
5. Live mode → **Live readiness** panel  

---

## Step 5 — Move anywhere later

Same `.env` style on any host:

| Host | What to set |
|------|-------------|
| **Local** | `.env` as above, `APP_HOST=http://localhost:8080` |
| **Railway / Render / Fly** | Same keys as env vars; `APP_HOST=https://your-domain` |
| **Docker** | Pass env into container; use `schema-bundle.sql` or migrations |
| **Lovable UI only** | Optional: reconnect Lovable to **your** Supabase if product supports “own Supabase” link |

Backend is **portable** as long as:

- Postgres schema = this bundle  
- Env secrets match  
- `WALLET_ENCRYPTION_KEY` stays the same if you keep encrypted wallet rows  

---

## Lovable prompt (optional)

If you still use Lovable for UI, paste:

```text
I migrated the backend to my own Supabase project for local E2E and portability.
Please reconfigure this Lovable project to use MY Supabase (not Lovable Cloud):
- URL: <your url>
- publishable key: <your publishable>
Do NOT embed service_role in client/VITE_ code.
Server-only secrets stay in my host env (Railway/local).
Confirm which env vars Lovable still injects vs which I must set on my server.
```

---

## Checklist

- [ ] Own Supabase project created  
- [ ] `POLYBOOT_ONE_SCRIPT.sql` applied (or legacy schema-bundle)  
- [ ] `.env` has URL + publishable + **service_role**  
- [ ] `npm run dev` starts without missing-service-role crash  
- [ ] New user signup works  
- [ ] `sync-markets` returns upserted > 0  
- [ ] Paper bot ticks  
- [ ] Live readiness shows service role OK  

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `Missing SUPABASE_SERVICE_ROLE_KEY` | Add service_role to `.env`, restart dev |
| Empty markets | Run `sync-markets` with `x-cron-secret` |
| Decrypt key errors | New project → new `WALLET_ENCRYPTION_KEY` is fine; re-import wallets |
| Migration SQL error mid-file | Re-run remaining migrations by timestamp name |
| Auth works on Lovable but not local | Local uses **new** Auth project — create new account |

---

## Security

- Commit **never** includes `.env`  
- `service_role` = full DB admin — server only  
- Rotate keys if ever leaked  
- Keep `WALLET_ENCRYPTION_KEY` offline backup if you store real trading keys  
