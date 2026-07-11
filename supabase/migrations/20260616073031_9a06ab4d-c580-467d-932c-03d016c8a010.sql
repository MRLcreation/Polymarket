
REVOKE EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) TO service_role;
