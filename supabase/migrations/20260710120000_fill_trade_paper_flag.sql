-- Tag trades.paper from the parent order so paper fills show in paper activity.
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid,
  _external_trade_id text,
  _side order_side,
  _price numeric,
  _size numeric,
  _fee_usdc numeric,
  _token_id text,
  _new_filled numeric,
  _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _is_paper boolean := false;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  _is_paper := COALESCE(_o.paper, false);

  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, 0, _is_paper, _external_trade_id, _token_id, _fee_usdc)
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  IF _trade_id IS NULL THEN
    RETURN NULL;
  END IF;

  _cost := _price * _size + _fee_usdc;

  IF _side = 'BUY' THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) - _cost,
           updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id = _o.wallet_id
     AND market_id = _o.market_id
     AND side = _position_side
     AND (token_id = _token_id OR (token_id IS NULL AND _token_id IS NULL))
   FOR UPDATE;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             status = COALESCE(status, 'open'),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome, 'open');
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome, 'open');
    END IF;
  END IF;

  UPDATE public.orders
     SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $$;

REVOKE ALL ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) TO service_role;
