REVOKE EXECUTE ON FUNCTION public.ensure_my_paper_wallets() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_my_profile() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.has_role(uuid,app_role) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.ensure_my_paper_wallets() TO service_role;
GRANT EXECUTE ON FUNCTION public.ensure_my_profile() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.has_role(uuid,app_role) TO service_role;