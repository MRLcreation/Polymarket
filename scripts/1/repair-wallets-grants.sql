-- CRITICAL FIX: Paper dashboard showed $0 because client SELECTs that include
-- rewards_usdc (and any ungranted column) fail with:
--   permission denied for table wallets
--
-- Root cause: column-level lockdown granted a fixed column list; rewards_usdc
-- was added later and never re-granted to authenticated.
--
-- Run once in Supabase → SQL Editor (project cvkhceslxlcmufpucmpg).

GRANT USAGE ON SCHEMA public TO authenticated;

-- Re-lock secrets, then grant every safe column (including rewards_usdc)
REVOKE ALL ON public.wallets FROM anon;
REVOKE SELECT ON public.wallets FROM authenticated;

GRANT SELECT (
  id,
  user_id,
  label,
  address,
  balance,
  pnl_24h,
  role,
  api_status,
  country,
  created_at,
  updated_at,
  paper_mode,
  network,
  status,
  balance_usdc,
  balance_yes,
  balance_no,
  source,
  rewards_usdc
) ON public.wallets TO authenticated;

-- Optional live columns (ignore if missing)
DO $$
BEGIN
  EXECUTE 'GRANT SELECT (funder_address, signature_type) ON public.wallets TO authenticated';
EXCEPTION WHEN undefined_column THEN
  NULL;
WHEN OTHERS THEN
  NULL;
END $$;

GRANT INSERT (
  id, user_id, label, address, balance, role, paper_mode, network, status,
  balance_usdc, balance_yes, balance_no, source, pnl_24h, api_status, country,
  rewards_usdc
) ON public.wallets TO authenticated;

GRANT UPDATE (
  label, role, status, api_status, country, network, balance_usdc,
  balance_yes, balance_no, pnl_24h, rewards_usdc, updated_at, balance
) ON public.wallets TO authenticated;

GRANT DELETE ON public.wallets TO authenticated;

-- Secrets stay locked
REVOKE SELECT (encrypted_private_key) ON public.wallets FROM authenticated, anon;
DO $$
BEGIN
  EXECUTE 'REVOKE SELECT (rpc, vps, proxy, prng_seed) ON public.wallets FROM authenticated, anon';
EXCEPTION WHEN undefined_column THEN NULL;
WHEN OTHERS THEN NULL;
END $$;

-- RLS policies (idempotent)
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners or admins read wallets" ON public.wallets;
CREATE POLICY "Owners or admins read wallets"
  ON public.wallets FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Owners or admins insert wallets" ON public.wallets;
CREATE POLICY "Owners or admins insert wallets"
  ON public.wallets FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Owners or admins update wallets" ON public.wallets;
CREATE POLICY "Owners or admins update wallets"
  ON public.wallets FOR UPDATE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'))
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Owners or admins delete wallets" ON public.wallets;
CREATE POLICY "Owners or admins delete wallets"
  ON public.wallets FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

-- Paper seed RPC
GRANT EXECUTE ON FUNCTION public.ensure_my_paper_wallets() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated;

-- Backfill starting balance when cash is funded but seed balance is 0
UPDATE public.wallets
SET
  balance = CASE
    WHEN COALESCE(balance_usdc, 0) >= 9000 THEN 10000
    WHEN COALESCE(balance_usdc, 0) >= 4000 THEN 5000
    ELSE COALESCE(NULLIF(balance_usdc, 0), 10000)
  END,
  status = COALESCE(status, 'active')
WHERE paper_mode = true
  AND COALESCE(balance, 0) = 0
  AND COALESCE(balance_usdc, 0) > 0;

-- Service role full access
GRANT ALL ON public.wallets TO service_role;
