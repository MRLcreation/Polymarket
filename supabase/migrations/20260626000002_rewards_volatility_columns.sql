-- M6b Volatility Monitor: add σ, loss function L, and objective columns to rewards.
-- σ  = std-dev of log-returns computed from the rolling midpoint window.
-- L  = σ · q · |m − p|   (adverse-selection loss estimate)
-- objective = R − L       (the value the strategy actually maximises)

ALTER TABLE public.rewards
  ADD COLUMN IF NOT EXISTS sigma     numeric(10,6) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS loss_score numeric(10,6) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS objective  numeric(10,6) NOT NULL DEFAULT 0;
