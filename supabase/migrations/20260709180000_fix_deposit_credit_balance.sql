-- Restore ledger credit on deposit + harden token normalization.
-- A later migration dropped the balance_usdc UPDATE from credit_onchain_deposit,
-- so deposits only wrote wallet_transactions rows and never funded the app ledger.
-- refreshOnchainBalances was also overwriting balance_usdc from chain, which could
-- undo optimistic withdraw debits before the on-chain tx confirmed.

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
  _token_norm text;
  _credit boolean := false;
BEGIN
  SELECT user_id, address INTO _user_id, _wallet_address
  FROM public.wallets WHERE id = _wallet_id;
  IF _user_id IS NULL THEN RAISE EXCEPTION 'wallet not found'; END IF;

  IF _amount IS NULL OR _amount <= 0 THEN
    RETURN NULL;
  END IF;

  -- Normalize stablecoin labels used by the deposit poller / UI.
  _token_norm := upper(trim(COALESCE(_token, '')));
  IF _token_norm IN ('USDC.E', 'USDC_E', 'BRIDGED USDC', 'POLYMARKET USD', 'PUSD', 'P.USD') THEN
    _token_norm := 'PUSD';
  ELSIF _token_norm = 'USDC' THEN
    _token_norm := 'PUSD'; -- unified app ledger unit
  END IF;

  -- Only credit USDC-family stables into the trading ledger (not USDT).
  -- Polymarket live trading settles in USDC/pUSD on Polygon.
  IF _token_norm = 'PUSD' THEN
    _credit := true;
  END IF;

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
    (_wallet_id, _user_id, 'deposit', _token_norm, _amount, 'confirmed', _tx_hash, _chain, _log_index, _wallet_address, _from_address)
  ON CONFLICT DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN RETURN NULL; END IF;

  IF _credit THEN
    UPDATE public.wallets
      SET balance_usdc = COALESCE(balance_usdc, 0) + _amount,
          balance = COALESCE(balance, 0) + _amount,
          updated_at = now()
      WHERE id = _wallet_id;
  END IF;

  INSERT INTO public.wallet_activity(wallet_id, user_id, actor_id, action, details)
  VALUES (
    _wallet_id, _user_id, NULL, 'deposit.confirmed',
    jsonb_build_object(
      'amount', _amount,
      'token', _token_norm,
      'status', 'confirmed',
      'chain', _chain,
      'tx_hash', _tx_hash,
      'txid', _tx_hash,
      'log_index', _log_index,
      'from_address', _from_address,
      'wallet_address', _wallet_address,
      'credited_ledger', _credit
    )
  );

  RETURN _tx_id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer, text) TO service_role;

-- Fail path: refund pUSD as well as legacy USDC labels.
CREATE OR REPLACE FUNCTION public.fail_wallet_tx(_tx_id uuid, _reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  _tx public.wallet_transactions%ROWTYPE;
BEGIN
  SELECT * INTO _tx
  FROM public.wallet_transactions
  WHERE id = _tx_id AND status = 'pending'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  UPDATE public.wallet_transactions
     SET status = 'failed'
   WHERE id = _tx_id;

  IF _tx.type = 'withdraw' AND upper(COALESCE(_tx.token, '')) IN ('USDC', 'PUSD', 'USDC.E') THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + _tx.amount,
           updated_at = now()
     WHERE id = _tx.wallet_id;
  END IF;
END;
$fn$;

REVOKE EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) TO service_role;
