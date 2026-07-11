
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS wallet_address text,
  ADD COLUMN IF NOT EXISTS wallet_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS wallet_chain_id integer;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_wallet_address_lower_idx
  ON public.profiles (lower(wallet_address))
  WHERE wallet_address IS NOT NULL;
