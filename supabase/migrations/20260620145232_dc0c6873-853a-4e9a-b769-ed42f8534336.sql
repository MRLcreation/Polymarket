
-- 1) Column-level lockdown on wallets.
REVOKE SELECT ON public.wallets FROM authenticated, anon;
GRANT SELECT (
  id, user_id, label, address, balance, pnl_24h, role, api_status, country,
  created_at, updated_at, paper_mode, network, status,
  balance_usdc, balance_yes, balance_no, source
) ON public.wallets TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.wallets TO authenticated;

-- 2) Column-level lockdown on worker_heartbeats.
REVOKE SELECT ON public.worker_heartbeats FROM authenticated, anon;
GRANT SELECT (
  wallet_id, user_id, last_seen, version,
  orders_placed_1h, fills_1h, errors_1h, notes, created_at, updated_at
) ON public.worker_heartbeats TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.worker_heartbeats TO authenticated;

-- 3) user_roles: remove client-facing write policies.
DROP POLICY IF EXISTS "Only admins can insert roles" ON public.user_roles;
DROP POLICY IF EXISTS "Only admins can update roles" ON public.user_roles;
DROP POLICY IF EXISTS "Only admins can delete roles" ON public.user_roles;
REVOKE INSERT, UPDATE, DELETE ON public.user_roles FROM authenticated, anon;

-- 4) Lock down SECURITY DEFINER functions.
REVOKE EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_my_paper_wallets() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, app_role) FROM PUBLIC, anon;
