
DROP POLICY IF EXISTS "Profiles are viewable by authenticated users" ON public.profiles;
CREATE POLICY "Users view own profile" ON public.profiles
  FOR SELECT TO authenticated
  USING (auth.uid() = id OR public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Users view risk events for their wallets" ON public.risk_events;
CREATE POLICY "Users view risk events for their wallets" ON public.risk_events
  FOR ALL TO authenticated
  USING (
    (wallet_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR EXISTS (SELECT 1 FROM public.wallets w
               WHERE w.id = risk_events.wallet_id
                 AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin')))
  )
  WITH CHECK (
    (wallet_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR EXISTS (SELECT 1 FROM public.wallets w
               WHERE w.id = risk_events.wallet_id
                 AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin')))
  );

CREATE OR REPLACE FUNCTION public.protect_wallet_sensitive_fields()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.has_role(auth.uid(), 'admin') THEN RETURN NEW; END IF;
  NEW.rpc := OLD.rpc; NEW.vps := OLD.vps;
  NEW.proxy := OLD.proxy; NEW.prng_seed := OLD.prng_seed;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_protect_wallet_fields ON public.wallets;
CREATE TRIGGER trg_protect_wallet_fields BEFORE UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_sensitive_fields();

CREATE OR REPLACE FUNCTION public.protect_wallet_sensitive_fields_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.has_role(auth.uid(), 'admin') THEN RETURN NEW; END IF;
  NEW.rpc := NULL; NEW.vps := NULL; NEW.proxy := NULL; NEW.prng_seed := NULL;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_protect_wallet_fields_insert ON public.wallets;
CREATE TRIGGER trg_protect_wallet_fields_insert BEFORE INSERT ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_sensitive_fields_insert();

REVOKE EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields_insert() FROM PUBLIC, anon, authenticated;
