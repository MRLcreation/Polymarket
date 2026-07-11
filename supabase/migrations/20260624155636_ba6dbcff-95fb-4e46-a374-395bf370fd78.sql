
-- 1. Clean up existing duplicate deposits per (wallet_id, chain, tx_hash), keep earliest
WITH ranked AS (
  SELECT id,
    row_number() OVER (
      PARTITION BY wallet_id, chain, tx_hash
      ORDER BY created_at ASC, log_index ASC
    ) AS rn
  FROM public.wallet_transactions
  WHERE type = 'deposit'
    AND tx_hash IS NOT NULL
    AND chain IS NOT NULL
)
DELETE FROM public.wallet_transactions wt
USING ranked r
WHERE wt.id = r.id AND r.rn > 1;

-- 2. Enforce one deposit row per (wallet, chain, tx_hash) going forward
CREATE UNIQUE INDEX IF NOT EXISTS wallet_tx_deposit_unique_per_tx
  ON public.wallet_transactions (wallet_id, chain, tx_hash)
  WHERE type = 'deposit' AND tx_hash IS NOT NULL AND chain IS NOT NULL;

-- 3. Update credit_onchain_deposit to dedup by (wallet, chain, tx_hash)
CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid, _amount numeric, _token text, _chain text,
  _tx_hash text, _log_index integer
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

  -- Skip if we've already credited a deposit for this wallet+tx (any log_index)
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
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index, to_address)
  VALUES
    (_wallet_id, _user_id, 'deposit', upper(_token), _amount, 'confirmed', _tx_hash, _chain, _log_index, _wallet_address)
  ON CONFLICT DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN RETURN NULL; END IF;

  INSERT INTO public.wallet_activity(wallet_id, user_id, actor_id, action, details)
  VALUES (
    _wallet_id, _user_id, NULL, 'deposit.confirmed',
    jsonb_build_object(
      'amount', _amount, 'token', upper(_token), 'status', 'confirmed',
      'chain', _chain, 'tx_hash', _tx_hash, 'txid', _tx_hash,
      'log_index', _log_index, 'wallet_address', _wallet_address
    )
  );

  RETURN _tx_id;
END;
$function$;
