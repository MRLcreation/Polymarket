-- =============================================================================
-- PolyBoot — ONE FILE optional/missing columns repair
-- =============================================================================
-- Run in: Supabase Dashboard → SQL Editor → New query → Run
-- Safe: ADD COLUMN IF NOT EXISTS only (no data loss)
--
-- After running, re-check with:
--   node scripts/check-database-all.mjs
-- =============================================================================

-- Live CLOB / proxy wallet support
ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS funder_address text;

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS signature_type smallint;

COMMENT ON COLUMN public.wallets.funder_address IS
  'Optional Polymarket deposit/funder address (proxy wallet) for CLOB V2';
COMMENT ON COLUMN public.wallets.signature_type IS
  'Polymarket signature type: 0=EOA, 1=POLY_PROXY, 2=POLY_GNOSIS_SAFE';

-- Copy trading knobs (optional — app may use defaults if missing)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='copy_targets') THEN
    ALTER TABLE public.copy_targets ADD COLUMN IF NOT EXISTS source_address text;
    ALTER TABLE public.copy_targets ADD COLUMN IF NOT EXISTS size_scale numeric DEFAULT 1;
    ALTER TABLE public.copy_targets ADD COLUMN IF NOT EXISTS max_notional numeric DEFAULT 1000;
  END IF;
END $$;

-- Soft-delete: allow service_role + owners to update wallets.status
CREATE OR REPLACE FUNCTION public.protect_wallet_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF auth.uid() IS NULL THEN
      RETURN NEW; -- service_role / backend
    END IF;
    IF public.has_role(auth.uid(), 'admin') THEN
      RETURN NEW;
    END IF;
    IF auth.uid() = OLD.user_id
       AND NEW.user_id = OLD.user_id
       AND NEW.status IN ('active', 'frozen', 'disabled')
       AND OLD.status IN ('active', 'frozen', 'disabled') THEN
      RETURN NEW;
    END IF;
    NEW.status := OLD.status;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS _protect_status ON public.wallets;
CREATE TRIGGER _protect_status
  BEFORE UPDATE ON public.wallets
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_wallet_status();

-- Column grants for the new wallets columns (matches POLYBOOT_ONE_SCRIPT)
GRANT SELECT (funder_address, signature_type) ON public.wallets TO authenticated;
GRANT UPDATE (funder_address, signature_type) ON public.wallets TO authenticated;

-- Done
SELECT 'fix-missing-database.sql applied' AS status;
