# PolyBoot — Full End-to-End Recheck Prompt

> Give this file to any AI coding assistant (Grok, Claude, etc.) with a short message like:
> "Read RECHECK_PROMPT.md and run the full audit."

You are auditing **PolyBoot**, a Polymarket paper-trading dashboard in THIS repository.

**STACK**: TanStack Start + React 19 + Vite 8 + Supabase (project ref `alzgcwmsjgkzxnpwudvd`,
ap-southeast-1). Keys/DB URL are in `.env`. Package manager is Bun but npm scripts work.
Dev server: `npm run dev` on port 8080. Test login: `chainforge.app@gmail.com`
(password = the email address; throwaway test fixture, safe to use).

**YOUR JOB**: independently RE-VERIFY every item below. Do not trust prior reports —
run the checks yourself and report PASS/FAIL per item with one line of evidence each
(command output, page content, numbers).

## Checklist

1. **TypeScript**: `npx tsc --noEmit` → must report 0 errors.

2. **Production build**: `npm run build` → must exit 0.

3. **E2E tests**: start the dev server, then run
   `$env:E2E_BASE_URL='http://localhost:8080'; npx playwright test --reporter=list`
   Expected: 17 passed, 3 skipped (stripe tests skip without STRIPE_WEBHOOK_SECRET).
   ZERO hydration errors allowed — previously failed 17/17 due to
   (a) the @tanstack/devtools inject-source plugin (now filtered in `vite.config.ts`) and
   (b) an auth redirect thrown during hydration (guard now lives in
   `src/routes/_authenticated/route.tsx` AuthenticatedLayout, post-mount).

4. **App walkthrough**: log in as the test user and visit every route:
   `/`, `/markets`, `/engine`, `/strategy`, `/risk`, `/copy-trading`, `/reward-engine`,
   `/rewards`, `/wallets`, `/withdrawals`, `/analytics`, `/profile`, `/modules`,
   `/diagnostics`. All must render with data, no console errors
   (ignore the React DevTools info line).

5. **Ledger integrity (critical client requirement)**: on `/diagnostics` click
   "Run ledger audit". Every wallet must show CASH Δ = +$0.00 AND INVENTORY Δ = +$0.00,
   or (if the engines have traded) a verdict that attributes any gap to REAL recorded
   PnL — never "INVENTORY LEAK" or "CASH LEAK". Baseline wallets: Prime Maker /
   Edge Liquidity / Hedge Maker, seeded $10,000.00 each, delta-neutral.

6. **DB function fix**: verify
   `supabase/migrations/20260713000000_fix_position_reopen_leak.sql` exists and its
   `fill_trade_and_settle`: computes SELL pnl vs avg entry price, sets
   `status='open'/closed_at=NULL` on BUY (reopen), prefers the OPEN row when locking,
   and closes rows at qty 0 on SELL. If you can read the deployed function
   (`pg_get_functiondef` via DATABASE_URL in `.env`), confirm the deployed version matches.

7. **Migration safety**: `scripts/apply-migrations-pg.mjs` must apply migrations one
   file per transaction with a dollar-quote-aware statement fallback, and
   `supabase/migrations/20260615033122_*.sql`'s `DELETE FROM wallets` must be scoped to
   the three demo addresses (`0x7Aa1..91Bd`, `0x12F0..44Ac`, `0x9Cd0..2Ef0`) — NOT
   unscoped `paper_mode=true`. The unscoped version previously wiped all paper wallets
   on re-apply.

8. **Worker script**: `npm run worker` must start `scripts/worker-loop.mjs` and POST
   `/api/public/paper-tick` and `/api/public/live-tick` getting HTTP 200 (needs the dev
   server running). Kill it after confirming 2–3 successful posts.

9. **Engine behavior (client feedback items)** — with engines started on the dashboard,
   observe 2–3 tick cycles: resting limit orders must appear in PAIRS (YES+NO both
   sides near mid), extreme-odds guard must hold (no quoting/rewards outside midpoint
   0.15–0.85; constants MID_MIN/MID_MAX in `src/lib/paper-tick-simple.server.ts`),
   portfolio should stay BALANCED (delta-neutral). Rewards are labeled "estimated
   credit" by design in paper mode.

## Known open items (do NOT count as failures — just confirm status)

- `/admin` returns 403 until `node scripts/grant-admin-role.mjs` is run (role grant).
- User-facing CSV export of trades/rewards (only exists behind `/admin`).
- GitBook / page-by-page docs.
- 48–72h soak test and live-order end-to-end test.

## SAFETY RULES — IMPORTANT

- NEVER run any script touching the real Polymarket CLOB with wallet keys.
- Do NOT run `scripts/apply-migrations-pg.mjs` or `scripts/full-db-setup.mjs` unless
  explicitly asked; if you must, STOP the dev server first (a running app races
  migrations by auto-reseeding wallets mid-apply).
- Do NOT delete or reset wallets. Do NOT run `npm run format` (6k-file diff).
- This machine's network resets TLS with ALPN toward Polymarket hosts; the workaround
  is `src/lib/net-compat.server.ts` — do not remove it. The CLOB orderbook is
  geo-blocked here, so the Engine page's simulated-book fallback is expected, not a bug.
- Do not commit or push anything.

## Output format

A table of the 9 checks with PASS/FAIL + one line of evidence each, then a short list
of any NEW issues found that are not mentioned above.
