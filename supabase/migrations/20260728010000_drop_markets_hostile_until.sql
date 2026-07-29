-- Revert 20260728000000_markets_hostile_until.sql.
--
-- The persistent hostile-market blacklist was rejected: it is REACTIVE (blocks a
-- market only AFTER it already cut us). The strategy instead avoids losses
-- PROACTIVELY — a strict calm/deep/paying entry gate plus a per-tick quote-pull
-- when a market turns — so this column is no longer read or written anywhere.

drop index if exists public.markets_hostile_until_idx;

alter table public.markets
  drop column if exists hostile_until;
