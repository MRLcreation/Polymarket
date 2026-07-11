
-- 1. Per-(wallet, chain) cursor for the deposit poller
CREATE TABLE IF NOT EXISTS public.wallet_chain_state (
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  chain text NOT NULL,
  last_block bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet_id, chain)
);

GRANT SELECT ON public.wallet_chain_state TO authenticated;
GRANT ALL ON public.wallet_chain_state TO service_role;

ALTER TABLE public.wallet_chain_state ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owners read chain state"
  ON public.wallet_chain_state FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.wallets w
    WHERE w.id = wallet_chain_state.wallet_id AND w.user_id = auth.uid()
  ));

-- 2. Add chain + log_index for on-chain deposits and make deposits idempotent
ALTER TABLE public.wallet_transactions
  ADD COLUMN IF NOT EXISTS chain text,
  ADD COLUMN IF NOT EXISTS log_index integer;

CREATE UNIQUE INDEX IF NOT EXISTS wallet_tx_onchain_unique
  ON public.wallet_transactions (chain, tx_hash, log_index)
  WHERE tx_hash IS NOT NULL AND log_index IS NOT NULL;

-- 3. Atomic credit RPC — service_role only
CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid,
  _amount numeric,
  _token text,
  _chain text,
  _tx_hash text,
  _log_index integer
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _user_id uuid;
  _tx_id uuid;
BEGIN
  SELECT user_id INTO _user_id FROM public.wallets WHERE id = _wallet_id;
  IF _user_id IS NULL THEN RAISE EXCEPTION 'wallet not found'; END IF;

  INSERT INTO public.wallet_transactions
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index)
  VALUES
    (_wallet_id, _user_id, 'deposit', _token, _amount, 'confirmed', _tx_hash, _chain, _log_index)
  ON CONFLICT (chain, tx_hash, log_index) WHERE tx_hash IS NOT NULL AND log_index IS NOT NULL
  DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN RETURN NULL; END IF;

  IF upper(_token) = 'USDC' THEN
    UPDATE public.wallets
      SET balance_usdc = COALESCE(balance_usdc,0) + _amount
      WHERE id = _wallet_id;
  END IF;

  RETURN _tx_id;
END;
$$;

REVOKE ALL ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) TO service_role;
