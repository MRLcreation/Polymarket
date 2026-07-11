-- Task 9: Record which trading strategy (delta_neutral / directional) opened each order/position.
--
-- The strategy value flows: paper-trading engine → orders.strategy → fill_trade_and_settle
-- → positions.strategy (only on initial BUY INSERT — never overwritten on UPDATE/SELL
-- so the column always reflects the mode that was active when the position was opened).

-- 1. Extend orders to carry the originating strategy name
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS strategy text DEFAULT 'delta_neutral';

-- 2. Extend positions with strategy; default existing rows to delta_neutral
ALTER TABLE public.positions
  ADD COLUMN IF NOT EXISTS strategy text NOT NULL DEFAULT 'delta_neutral';

-- 3. Rebuild fill_trade_and_settle to propagate orders.strategy → positions.strategy
--    on the two INSERT paths (open BUY and defensive closed SELL).
--    UPDATE paths are intentionally left alone — strategy reflects open time, not close time.
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid, _external_trade_id text, _side order_side,
  _price numeric, _size numeric, _fee_usdc numeric, _token_id text,
  _new_filled numeric, _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _strategy   text;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  -- Resolve the strategy to stamp on new positions.
  _strategy := COALESCE(_o.strategy, 'delta_neutral');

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
      -- Position exists: accumulate quantity/avg_price; strategy is already set from open time.
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      -- New position: stamp strategy from the originating order.
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, _size, _price,
        _token_id, _o.outcome, now(), 'open', _strategy
      );
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = GREATEST(quantity - _size, 0),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      -- Defensive path: sell with no matching position (should not happen in normal flow).
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, 0, 0,
        _token_id, _o.outcome, now(), 'closed', _strategy
      );
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;
