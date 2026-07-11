# Finish reward-farming: apply migration + verify end-to-end

The code side is already in place (reward sync, engine selector, types, sync-markets route). Two things block it: the migration hasn't run on the remote DB, and we need to actually observe a paper tick pick reward markets. Nothing to rewrite.

## Steps

### 1. Apply the pending migration
`supabase/migrations/20260709000000_add_reward_rate_columns.sql` is not applied on the remote project — `psql` confirms `markets.rewards_enabled` / `rewards_daily_rate` don't exist yet. I'll run it via the migration tool (same SQL, no changes):

```sql
ALTER TABLE public.markets
  ADD COLUMN IF NOT EXISTS rewards_daily_rate numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rewards_enabled    boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS markets_rewards_rate_idx
  ON public.markets (rewards_enabled, rewards_daily_rate DESC);
```

You'll get an approval prompt from the migration tool — approve it and the columns/index land on the remote DB. `types.ts` already reflects them, so no code change is needed after.

### 2. Trigger the reward sync + verify markets populate
Once the migration is live I'll:
- Hit `/api/public/sync-markets` (or wait for the paper tick, which now calls `syncRewardMarketsFromClob()`), then
- Query `select name, rewards_daily_rate from markets where rewards_enabled order by rewards_daily_rate desc limit 10;` and compare to the Polymarket rewards page.

### 3. Run an end-to-end paper tick
With a live preview session and an active paper wallet, I'll invoke the tick server-side and confirm the logs show `[reward-sync] synced top N …` and `[simple-tick] PAIR QUOTE (limit @ bid)` on top `rate_per_day` markets. I'll also verify pair price < $1.00 and no sells below cost still hold.

### 4. Report
Summary of what changed, what I verified from logs/DB, and any items still on you.

## Not doing in this plan (per your constraints)
- No live-engine changes (`live-trading.functions.ts`) until paper is validated. If paper looks good I'll come back with a follow-up plan for step 5.
- No multi-wallet / Sybil isolation work.
- Keeps MAKER-only quoting and existing never-lose guards untouched.

## Things I need from you

- **`SUPABASE_SERVICE_ROLE_KEY`**: on Lovable Cloud the service role key is not accessible to me or exposable via the UI, and it isn't kept in `.env`. In this project the server code reads it from the runtime env via `client.server.ts` — on the deployed Lovable Cloud runtime it's already injected (that's why the sync-markets route and paper-tick work in preview). Local `bun run dev` in a shell won't have it. **Action:** confirm we're validating against the deployed preview (which has the key) rather than a local `bun run dev`. If you specifically want it working under local dev, you'd need to paste the value into a local-only `.env` yourself — I can't fetch it.
- Approve the migration when the prompt appears.
- Make sure at least one paper wallet has `engine_running = true` and non-zero balance before I trigger the tick (I can check/seed via SQL if needed).

## Technical notes
- `runSimplePaperTick` already awaits `syncRewardMarketsFromClob()` each tick (debounced 5 min), so the first post-migration tick populates the reward columns.
- `sync-markets` route additionally preserves `volume_24h` via `onConflict:"slug"` upserts — reward sync and Gamma sync are non-destructive to each other.
- Verification queries run through `supabase--read_query` (read-only) plus `stack_modern--server-function-logs` for tick output.
