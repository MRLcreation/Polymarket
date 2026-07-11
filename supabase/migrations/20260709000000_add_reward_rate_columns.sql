-- Reward-market targeting: persist the per-market daily liquidity-reward rate
-- (the `rate_per_day` the Polymarket rewards page sorts by) and an eligibility
-- flag, sourced from the CLOB `sampling-markets` endpoint. The delta-neutral
-- paper engine selects candidates by rewards_daily_rate DESC among enabled rows.
--   rewards_daily_rate = USDC/day pool for the market (max of rewards.rates[])
--   rewards_enabled    = market is currently in the CLOB rewards program

ALTER TABLE public.markets
  ADD COLUMN IF NOT EXISTS rewards_daily_rate numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rewards_enabled    boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS markets_rewards_rate_idx
  ON public.markets (rewards_enabled, rewards_daily_rate DESC);
