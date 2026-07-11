-- Optional columns for CLOB V2 deposit-wallet trading.
-- funder_address = deposit wallet / Safe / proxy that holds pUSD
-- signature_type  = 0 EOA | 1 POLY_PROXY | 2 GNOSIS_SAFE | 3 POLY_1271 (deposit)

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS funder_address text;

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS signature_type smallint;

COMMENT ON COLUMN public.wallets.funder_address IS
  'Polymarket order maker: deposit wallet or Safe. Defaults to address (EOA) if null.';
COMMENT ON COLUMN public.wallets.signature_type IS
  '0=EOA 1=POLY_PROXY 2=GNOSIS_SAFE 3=POLY_1271 deposit wallet';
