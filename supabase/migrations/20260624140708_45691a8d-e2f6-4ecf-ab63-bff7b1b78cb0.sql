-- Remove public execution from security-definer helpers used by wallet/account workflows.
REVOKE EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_my_paper_wallets() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.ensure_my_profile() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fail_wallet_tx(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.has_role(uuid,app_role) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.log_wallet_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields_insert() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_status() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) FROM PUBLIC, anon, authenticated;

-- Trusted backend jobs only.
GRANT EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_wallet_tx(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) TO service_role;

-- Authenticated app helpers.
GRANT EXECUTE ON FUNCTION public.ensure_my_paper_wallets() TO authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_my_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_role(uuid,app_role) TO authenticated;