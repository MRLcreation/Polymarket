
REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer, text) TO service_role;
