# Learning guide — PolyBoot + your Supabase

You are learning. This is the simple path.

## What is already done

Your `.env` file is filled with:

- Project URL: `https://cvkhceslxlcmufpucmpg.supabase.co`
- Publishable key (public)
- Service/secret key (you pasted)
- Wallet / cron secrets (generated)

## Problem right now

Supabase API returns **401 Unauthorized** for the secret key.  
That means the key string is **not accepted** (wrong copy, truncated, or wrong key type).

## Fix the key (important)

1. Open this link while logged in:  
   https://supabase.com/dashboard/project/cvkhceslxlcmufpucmpg/settings/api

2. Find **Project API keys**

3. You may see TWO kinds of keys:
   - **Publishable** → starts with `sb_publishable_...` (browser)
   - **Secret / service_role** → either:
     - `sb_secret_...`  **OR**
     - long JWT starting with `eyJhbGciOi...` labeled **service_role**

4. Prefer the **legacy service_role JWT** if shown (`eyJ...`) — works best with this app.

5. Click **Reveal** → **Copy** the **entire** key (no spaces, no missing end).

6. Open file:  
   `C:\Users\mrlcr\Downloads\poly ( Last work )\.env`

7. Find the line:
   ```env
   SUPABASE_SERVICE_ROLE_KEY=...
   ```
   Replace with the full copied key. Save.

## Create tables (schema) — ONE script only

1. Open:  
   https://supabase.com/dashboard/project/cvkhceslxlcmufpucmpg/sql/new

2. On your PC open:  
   `scripts\POLYBOOT_ONE_SCRIPT.sql`

3. Ctrl+A, Ctrl+C → paste into SQL Editor → **Run**

4. Open **Table Editor** — you should see tables like `wallets`, `orders`, `markets`.

Full client guide (API keys + DB manual): **SETUP.md**

## Start the app

```powershell
cd "C:\Users\mrlcr\Downloads\poly ( Last work )"
npm run dev
```

Browser: http://localhost:8080  
Click Sign up → create a new account.  
**No email confirmation** — you go straight into the app (auto-approved).

### Demo login

| | |
|--|--|
| Email | `learner@polyboot.test` |
| Password | `LearnPoly123!` |

## Key names (learn this)

| Name | For | Safe in browser? |
|------|-----|------------------|
| Publishable / anon | Login UI, read with RLS | Yes |
| Service role / secret | Server backend (orders, keys) | **No — never** |
| WALLET_ENCRYPTION_KEY | Encrypt trading private keys | No |
| CRON_SECRET | Protect cron URLs | No |

## This is NOT a Next.js app

Ignore docs that say `NEXT_PUBLIC_...` or `utils/supabase/middleware.ts`.  
This project uses **Vite**: `VITE_SUPABASE_...` (already set).

## Security note for learning

You shared keys in chat. After it works, go to Supabase → API → **rotate/regenerate** keys and update `.env`.
