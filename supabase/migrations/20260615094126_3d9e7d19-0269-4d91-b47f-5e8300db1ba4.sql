ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
CREATE INDEX IF NOT EXISTS rewards_wallet_unclaimed_idx ON public.rewards(wallet_id) WHERE claimed_at IS NULL;