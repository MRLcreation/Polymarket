
-- 1. Extend wallets
ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS network text NOT NULL DEFAULT 'polygon',
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS balance_usdc numeric(20,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS balance_yes numeric(20,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS balance_no numeric(20,4) NOT NULL DEFAULT 0;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallets_status_check') THEN
    ALTER TABLE public.wallets ADD CONSTRAINT wallets_status_check
      CHECK (status IN ('active','frozen','disabled'));
  END IF;
END $$;

-- Protect status: only admins may change it
CREATE OR REPLACE FUNCTION public.protect_wallet_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT public.has_role(auth.uid(),'admin') THEN
    NEW.status := OLD.status;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS _protect_status ON public.wallets;
CREATE TRIGGER _protect_status BEFORE UPDATE ON public.wallets
FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_status();

-- 2. wallet_transactions
CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('deposit','withdraw','trade','reward','fee')),
  amount numeric(20,6) NOT NULL,
  token text NOT NULL DEFAULT 'USDC',
  tx_hash text,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending','confirmed','failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_tx_wallet_idx ON public.wallet_transactions(wallet_id, created_at DESC);

GRANT SELECT, INSERT ON public.wallet_transactions TO authenticated;
GRANT ALL ON public.wallet_transactions TO service_role;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owners or admins read tx" ON public.wallet_transactions FOR SELECT
  TO authenticated USING (auth.uid() = user_id OR public.has_role(auth.uid(),'admin'));
CREATE POLICY "Owners insert own tx" ON public.wallet_transactions FOR INSERT
  TO authenticated WITH CHECK (auth.uid() = user_id);

-- 3. wallet_balances
CREATE TABLE IF NOT EXISTS public.wallet_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token text NOT NULL,
  balance numeric(20,6) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wallet_id, token)
);

GRANT SELECT, INSERT, UPDATE ON public.wallet_balances TO authenticated;
GRANT ALL ON public.wallet_balances TO service_role;
ALTER TABLE public.wallet_balances ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owners or admins read balances" ON public.wallet_balances FOR SELECT
  TO authenticated USING (auth.uid() = user_id OR public.has_role(auth.uid(),'admin'));
CREATE POLICY "Owners write own balances" ON public.wallet_balances FOR ALL
  TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP TRIGGER IF EXISTS _ua_wallet_balances ON public.wallet_balances;
CREATE TRIGGER _ua_wallet_balances BEFORE UPDATE ON public.wallet_balances
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. wallet_activity (audit log; no client INSERTs)
CREATE TABLE IF NOT EXISTS public.wallet_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id),
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_activity_wallet_idx ON public.wallet_activity(wallet_id, created_at DESC);

GRANT SELECT ON public.wallet_activity TO authenticated;
GRANT ALL ON public.wallet_activity TO service_role;
ALTER TABLE public.wallet_activity ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owners or admins read activity" ON public.wallet_activity FOR SELECT
  TO authenticated USING (auth.uid() = user_id OR public.has_role(auth.uid(),'admin'));
-- no insert/update/delete policies for authenticated → blocked; service_role bypasses RLS

-- 5. Auto-log balance + status changes
CREATE OR REPLACE FUNCTION public.log_wallet_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.wallet_activity(wallet_id,user_id,actor_id,action,details)
    VALUES (NEW.id, NEW.user_id, auth.uid(), 'wallet.created',
      jsonb_build_object('label',NEW.label,'address',NEW.address,'network',NEW.network));
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      INSERT INTO public.wallet_activity(wallet_id,user_id,actor_id,action,details)
      VALUES (NEW.id, NEW.user_id, auth.uid(), 'wallet.status_changed',
        jsonb_build_object('from',OLD.status,'to',NEW.status));
    END IF;
    IF NEW.balance_usdc IS DISTINCT FROM OLD.balance_usdc THEN
      INSERT INTO public.wallet_activity(wallet_id,user_id,actor_id,action,details)
      VALUES (NEW.id, NEW.user_id, auth.uid(), 'wallet.balance_changed',
        jsonb_build_object('token','USDC','from',OLD.balance_usdc,'to',NEW.balance_usdc));
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS _log_wallet_change ON public.wallets;
CREATE TRIGGER _log_wallet_change AFTER INSERT OR UPDATE ON public.wallets
FOR EACH ROW EXECUTE FUNCTION public.log_wallet_change();

-- 6. Realtime
ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_transactions;
ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_balances;
ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_activity;
