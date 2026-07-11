-- Fix Paper dashboard $0: grant rewards_usdc (and reassert safe columns) to authenticated.
-- rewards_usdc was added after column-level lockdown and was never granted.

GRANT SELECT (
  id, user_id, label, address, balance, pnl_24h, role, api_status, country,
  created_at, updated_at, paper_mode, network, status,
  balance_usdc, balance_yes, balance_no, source, rewards_usdc
) ON public.wallets TO authenticated;

GRANT UPDATE (
  label, role, status, api_status, country, network, balance_usdc,
  balance_yes, balance_no, pnl_24h, rewards_usdc, updated_at, balance
) ON public.wallets TO authenticated;

REVOKE SELECT (encrypted_private_key) ON public.wallets FROM authenticated, anon;

DO $$
BEGIN
  EXECUTE 'REVOKE SELECT (rpc, vps, proxy, prng_seed) ON public.wallets FROM authenticated, anon';
EXCEPTION WHEN undefined_column THEN NULL;
WHEN OTHERS THEN NULL;
END $$;

GRANT EXECUTE ON FUNCTION public.ensure_my_paper_wallets() TO authenticated;

UPDATE public.wallets
SET
  balance = CASE
    WHEN COALESCE(balance_usdc, 0) >= 9000 THEN 10000
    WHEN COALESCE(balance_usdc, 0) >= 4000 THEN 5000
    ELSE COALESCE(NULLIF(balance_usdc, 0), 10000)
  END
WHERE paper_mode = true
  AND COALESCE(balance, 0) = 0
  AND COALESCE(balance_usdc, 0) > 0;
