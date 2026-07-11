-- Live CLOB V2: deposit funder + signature type on wallets
-- Required for POLY_1271 (signature_type=3) posts — funder must ≠ signing EOA.
-- Safe to re-run.

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS funder_address text;

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS signature_type smallint;

COMMENT ON COLUMN public.wallets.funder_address IS
  'Polymarket deposit/funder address for CLOB V2 (must differ from signing EOA)';
COMMENT ON COLUMN public.wallets.signature_type IS
  '0=EOA 1=POLY_PROXY 2=GNOSIS_SAFE 3=POLY_1271 deposit';

-- Client can read/write own funder config (RLS still scopes rows)
GRANT SELECT (funder_address, signature_type) ON public.wallets TO authenticated;
GRANT UPDATE (funder_address, signature_type) ON public.wallets TO authenticated;

SELECT 'live_clob_funder_columns applied' AS status;
