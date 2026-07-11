
REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) TO service_role;
