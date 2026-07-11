CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid,
  _amount numeric,
  _token text,
  _chain text,
  _tx_hash text,
  _log_index integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _user_id uuid;
  _wallet_address text;
  _tx_id uuid;
BEGIN
  SELECT user_id, address
    INTO _user_id, _wallet_address
  FROM public.wallets
  WHERE id = _wallet_id;

  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'wallet not found';
  END IF;

  INSERT INTO public.wallet_transactions
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index, to_address)
  VALUES
    (_wallet_id, _user_id, 'deposit', upper(_token), _amount, 'confirmed', _tx_hash, _chain, _log_index, _wallet_address)
  ON CONFLICT (chain, tx_hash, log_index) WHERE tx_hash IS NOT NULL AND log_index IS NOT NULL
  DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF upper(_token) = 'USDC' THEN
    UPDATE public.wallets
      SET balance_usdc = COALESCE(balance_usdc, 0) + _amount
      WHERE id = _wallet_id;
  END IF;

  INSERT INTO public.wallet_activity(wallet_id, user_id, actor_id, action, details)
  VALUES (
    _wallet_id,
    _user_id,
    NULL,
    'deposit.confirmed',
    jsonb_build_object(
      'amount', _amount,
      'token', upper(_token),
      'status', 'confirmed',
      'chain', _chain,
      'tx_hash', _tx_hash,
      'txid', _tx_hash,
      'log_index', _log_index,
      'wallet_address', _wallet_address
    )
  );

  RETURN _tx_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) TO service_role;