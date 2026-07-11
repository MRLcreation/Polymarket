# Next steps — finish live/paper ops

## 1. Fill the two secrets only you can provide

Edit `.env` and set (uncomment):

```env
SUPABASE_SERVICE_ROLE_KEY=eyJ...   # Supabase → Settings → API → service_role (Reveal)
HOUSE_WALLET_PRIVATE_KEY=0x...     # Optional: only for on-chain reward payouts
```

Already generated for you (local only — do not commit):

- `WALLET_ENCRYPTION_KEY`
- `CRON_SECRET`
- `POLYMARKET_WORKER_SECRET`
- `POLYGON_RPC_URL`
- `APP_HOST`

**Important:** If you already have encrypted wallet keys in the DB from Lovable/another env, set `WALLET_ENCRYPTION_KEY` to the **same** key used when those wallets were created — otherwise decrypt will fail. For a fresh local project, the generated key is fine (re-import wallets).

## 2. Restart the app

```powershell
cd "C:\Users\mrlcr\Downloads\poly ( Last work )"
npm run dev
```

Confirm startup log shows all required env present (or only `HOUSE_WALLET_PRIVATE_KEY` optional if you skip rewards payouts).

## 3. Apply deposit-credit migration (Supabase SQL editor)

Open Supabase → SQL → New query, paste contents of:

`supabase/migrations/20260709180000_fix_deposit_credit_balance.sql`

Run it. This restores `credit_onchain_deposit` balance updates.

## 4. Sync markets (once secrets are set)

```powershell
$cron = (Get-Content .env | Where-Object { $_ -match '^CRON_SECRET=' }) -replace '^CRON_SECRET=',''
Invoke-RestMethod -Method POST -Uri "http://localhost:8080/api/public/sync-markets" -Headers @{ "x-cron-secret" = $cron }
```

## 5. Paper E2E in the app

1. Sign in → ensure paper wallets exist  
2. Strategy limits → **Start Bot** on a paper wallet  
3. Watch dashboard paper tick / fills  

Or cron:

```powershell
Invoke-RestMethod -Method POST -Uri "http://localhost:8080/api/public/paper-tick" -Headers @{ "x-cron-secret" = $cron }
```

## 6. Live readiness + smoke

1. Dashboard → **Live** mode  
2. Open **Live trading readiness** panel — all critical checks green  
3. Live wallet with private key + Polygon USDC + CLOB allowances  
4. Start Bot  
5. Prefer a **tiny manual** trade first, then autopilot  

Headless live tick:

```powershell
Invoke-RestMethod -Method POST -Uri "http://localhost:8080/api/public/live-tick" -Headers @{ "x-cron-secret" = $cron }
```

## 7. Safety

- Never commit `.env`  
- Use a small test amount for first live order  
- Keep `WALLET_ENCRYPTION_KEY` backed up offline  
