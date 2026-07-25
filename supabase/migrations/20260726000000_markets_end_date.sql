-- Market resolution time, so a LONE leg is never allowed to ride into settlement.
--
-- WHY
-- ---
-- `decideOrphanExit` already implements a resolution-proximity control
-- (`msToResolution` / `resolutionExitMs`): once a market is about to resolve, a
-- one-sided leg must be flattened, because at settlement it pays either $1.00 or
-- $0.00 — a coin flip, which is the exact opposite of what a delta-neutral maker
-- is here to do. The control was built and unit-tested but could never be wired,
-- because the engine had no idea WHEN a market resolves: Polymarket's Gamma API
-- returns `endDate` (see polymarket.functions.ts) and we simply never persisted
-- it.
--
-- This adds that one column. Nullable on purpose: markets whose end date the feed
-- does not supply keep `null`, the caller then leaves `msToResolution` undefined,
-- and the control stays inactive for them — exactly the current behaviour, never
-- a guess about when something resolves.

alter table public.markets
  add column if not exists end_date timestamptz;

-- Entry ranking and the orphan guard both ask "does this resolve soon?", so the
-- lookup is by time.
create index if not exists markets_end_date_idx
  on public.markets (end_date)
  where end_date is not null;

comment on column public.markets.end_date is
  'Market resolution time from Polymarket Gamma endDate. NULL = unknown; the '
  'orphan resolution-proximity guard stays inactive rather than guessing.';
