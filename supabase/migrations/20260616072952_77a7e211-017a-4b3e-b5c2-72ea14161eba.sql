
-- 1. Add encrypted private-key storage (custodial signing)
ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS encrypted_private_key text;

-- 2. Withdrawal destination
ALTER TABLE public.wallet_transactions
  ADD COLUMN IF NOT EXISTS to_address text;

-- 3. Prevent duplicate withdrawal records by tx_hash (deposits already use chain+tx_hash+log_index)
CREATE UNIQUE INDEX IF NOT EXISTS uniq_wallet_tx_withdraw_hash
  ON public.wallet_transactions (chain, tx_hash)
  WHERE tx_hash IS NOT NULL AND log_index IS NULL;

-- 4. Loosen sensitive-field triggers so service_role (auth.uid() IS NULL) can write encrypted_private_key
CREATE OR REPLACE FUNCTION public.protect_wallet_sensitive_fields_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin') THEN RETURN NEW; END IF;
  NEW.rpc := NULL; NEW.vps := NULL; NEW.proxy := NULL;
  NEW.prng_seed := NULL; NEW.encrypted_private_key := NULL;
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION public.protect_wallet_sensitive_fields()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin') THEN RETURN NEW; END IF;
  NEW.rpc := OLD.rpc; NEW.vps := OLD.vps;
  NEW.proxy := OLD.proxy; NEW.prng_seed := OLD.prng_seed;
  NEW.encrypted_private_key := OLD.encrypted_private_key;
  RETURN NEW;
END $fn$;

-- 5. RPC: confirm a pending on-chain tx (used by withdrawal poller)
CREATE OR REPLACE FUNCTION public.confirm_wallet_tx(_tx_id uuid, _tx_hash text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
  UPDATE public.wallet_transactions
     SET status = 'confirmed', tx_hash = COALESCE(_tx_hash, tx_hash)
   WHERE id = _tx_id AND status = 'pending';
END $fn$;

CREATE OR REPLACE FUNCTION public.fail_wallet_tx(_tx_id uuid, _reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE _tx public.wallet_transactions%ROWTYPE;
BEGIN
  SELECT * INTO _tx FROM public.wallet_transactions WHERE id = _tx_id AND status = 'pending' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.wallet_transactions SET status = 'failed' WHERE id = _tx_id;
  -- Refund the optimistically-debited balance for withdrawals
  IF _tx.type = 'withdraw' AND upper(_tx.token) = 'USDC' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc,0) + _tx.amount WHERE id = _tx.wallet_id;
  END IF;
END $fn$;

-- 6. Realtime for live UI updates
ALTER TABLE public.wallets REPLICA IDENTITY FULL;
ALTER TABLE public.wallet_transactions REPLICA IDENTITY FULL;
ALTER TABLE public.rewards REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='wallets') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='wallet_transactions') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_transactions;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='rewards') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.rewards;
  END IF;
END $$;
