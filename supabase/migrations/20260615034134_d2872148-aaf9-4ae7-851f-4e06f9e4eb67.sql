ALTER TABLE public.rewards ALTER COLUMN market_id DROP NOT NULL;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS external_market_id text;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS objective numeric NOT NULL DEFAULT 0;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS loss numeric NOT NULL DEFAULT 0;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS midpoint numeric;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS mode text;