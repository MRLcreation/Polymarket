ALTER TABLE public.markets
  ADD COLUMN IF NOT EXISTS rewards_daily_rate numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rewards_enabled    boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS markets_rewards_rate_idx
  ON public.markets (rewards_enabled, rewards_daily_rate DESC);