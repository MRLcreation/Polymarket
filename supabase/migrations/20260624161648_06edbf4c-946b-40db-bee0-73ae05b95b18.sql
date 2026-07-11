
ALTER TABLE public.wallet_transactions
  ADD COLUMN IF NOT EXISTS from_address text;

CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid,
  _amount numeric,
  _token text,
  _chain text,
  _tx_hash text,
  _log_index integer,
  _from_address text DEFAULT NULL
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _user_id uuid;
  _wallet_address text;
  _tx_id uuid;
BEGIN
  SELECT user_id, address INTO _user_id, _wallet_address
  FROM public.wallets WHERE id = _wallet_id;
  IF _user_id IS NULL THEN RAISE EXCEPTION 'wallet not found'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.wallet_transactions
    WHERE wallet_id = _wallet_id
      AND type = 'deposit'
      AND chain = _chain
      AND tx_hash = _tx_hash
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.wallet_transactions
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index, to_address, from_address)
  VALUES
    (_wallet_id, _user_id, 'deposit', upper(_token), _amount, 'confirmed', _tx_hash, _chain, _log_index, _wallet_address, _from_address)
  ON CONFLICT DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN RETURN NULL; END IF;

  INSERT INTO public.wallet_activity(wallet_id, user_id, actor_id, action, details)
  VALUES (
    _wallet_id, _user_id, NULL, 'deposit.confirmed',
    jsonb_build_object(
      'amount', _amount,
      'token', upper(_token),
      'status', 'confirmed',
      'chain', _chain,
      'tx_hash', _tx_hash,
      'txid', _tx_hash,
      'log_index', _log_index,
      'from_address', _from_address,
      'wallet_address', _wallet_address
    )
  );

  RETURN _tx_id;
END;
$function$;
