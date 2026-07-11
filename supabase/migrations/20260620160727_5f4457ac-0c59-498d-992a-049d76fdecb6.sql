DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

DROP TRIGGER IF EXISTS _protect_status ON public.wallets;
CREATE TRIGGER _protect_status
  BEFORE UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_status();

DROP TRIGGER IF EXISTS trg_protect_wallet_fields ON public.wallets;
CREATE TRIGGER trg_protect_wallet_fields
  BEFORE UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_sensitive_fields();

DROP TRIGGER IF EXISTS trg_protect_wallet_fields_insert ON public.wallets;
CREATE TRIGGER trg_protect_wallet_fields_insert
  BEFORE INSERT ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_sensitive_fields_insert();

DROP TRIGGER IF EXISTS _log_wallet_change ON public.wallets;
CREATE TRIGGER _log_wallet_change
  AFTER INSERT OR UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.log_wallet_change();