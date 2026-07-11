
-- T1: positions lifecycle columns
ALTER TABLE public.positions
  ADD COLUMN IF NOT EXISTS entry_time timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS closed_at  timestamptz,
  ADD COLUMN IF NOT EXISTS status     text NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS last_mark  numeric,
  ADD COLUMN IF NOT EXISTS last_mark_at timestamptz;

CREATE INDEX IF NOT EXISTS positions_status_idx ON public.positions(status);

-- T6: separate reward accrual from trading cash
ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS rewards_usdc numeric NOT NULL DEFAULT 0;

-- T3: fill_trade_and_settle: stamp closed_at / status when quantity reaches 0
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid, _external_trade_id text, _side order_side,
  _price numeric, _size numeric, _fee_usdc numeric, _token_id text,
  _new_filled numeric, _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _pnl numeric := 0;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  ) VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;
  IF _trade_id IS NULL THEN RETURN NULL; END IF;

  _cost := _price * _size + _fee_usdc;
  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
     AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
    UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
    UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome = COALESCE(outcome, _o.outcome),
             status = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, entry_time, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome, now(), 'open');
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             outcome = COALESCE(outcome, _o.outcome),
             status = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, entry_time, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome, now(), 'closed');
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;

-- T6: route reward sweeps to rewards_usdc, not balance_usdc
CREATE OR REPLACE FUNCTION public.credit_unclaimed_rewards()
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _total numeric := 0;
  _row record;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  FOR _row IN
    SELECT r.wallet_id, SUM(GREATEST(r.total, 0))::numeric AS amt
    FROM public.rewards r JOIN public.wallets w ON w.id = r.wallet_id
    WHERE w.user_id = _uid AND r.claimed_at IS NULL AND r.total > 0
    GROUP BY r.wallet_id
  LOOP
    IF _row.amt > 0 THEN
      UPDATE public.wallets
         SET rewards_usdc = COALESCE(rewards_usdc, 0) + _row.amt,
             updated_at = now()
       WHERE id = _row.wallet_id;
      UPDATE public.rewards SET claimed_at = now()
       WHERE wallet_id = _row.wallet_id AND claimed_at IS NULL;
      _total := _total + _row.amt;
    END IF;
  END LOOP;
  RETURN _total;
END;
$function$;

-- T2: bulk mark-to-market helper (one round trip per tick instead of N updates)
CREATE OR REPLACE FUNCTION public.mark_positions(_marks jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _uid uuid := auth.uid(); _updated int := 0;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  WITH input AS (
    SELECT (x->>'wallet_id')::uuid AS wallet_id,
           (x->>'market_id')::uuid AS market_id,
           (x->>'token_id')::text  AS token_id,
           (x->>'mark')::numeric   AS mark
    FROM jsonb_array_elements(_marks) AS x
  ), upd AS (
    UPDATE public.positions p
       SET last_mark = i.mark, last_mark_at = now()
      FROM input i, public.wallets w
     WHERE p.wallet_id = i.wallet_id
       AND p.market_id = i.market_id
       AND p.token_id IS NOT DISTINCT FROM i.token_id
       AND p.wallet_id = w.id
       AND w.user_id = _uid
       AND p.quantity > 0
    RETURNING 1
  )
  SELECT count(*) INTO _updated FROM upd;
  RETURN _updated;
END;
$function$;
