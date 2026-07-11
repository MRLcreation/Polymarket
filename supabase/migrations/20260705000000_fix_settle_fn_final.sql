-- FINAL corrected fill_trade_and_settle.
--
-- The 20260704140000 migration (remove DN sell-below-cost limit) accidentally
-- REINTRODUCED the "vanishing position" bug: PL/pgSQL `FOUND` is reset by every
-- SQL statement, so its BUY branch checked a stale FOUND (always true after the
-- wallets UPDATE) and the position-INSERT branch was dead code — first-time buys
-- debited cash but created NO position (this is what previously evaporated
-- ~$27k of inventory).
--
-- This version keeps BOTH intents:
--   • DN sell-below-cost restriction stays REMOVED (per 20260704140000).
--   • `_pos_found` captured immediately after the SELECT (position bug fix) and
--     the paper insufficient-balance guard stay IN (per 20260704130000).
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(_order_id uuid, _external_trade_id text, _side order_side, _price numeric, _size numeric, _fee_usdc numeric, _token_id text, _new_filled numeric, _new_status order_status)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _strategy   text;
  _bal        numeric;
  _pos_found  boolean := false;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF _side IS DISTINCT FROM _o.side THEN
    RAISE EXCEPTION 'settlement side mismatch for order %', _order_id;
  END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  _strategy := COALESCE(_o.strategy, 'delta_neutral');
  _cost := _price * _size + _fee_usdc;

  -- No-negative-cash guard (paper): a BUY must be fully funded.
  IF _side = 'BUY' AND COALESCE(_o.paper, false) THEN
    SELECT balance_usdc INTO _bal FROM public.wallets WHERE id = _o.wallet_id FOR UPDATE;
    IF COALESCE(_bal, 0) < _cost THEN
      RAISE EXCEPTION 'insufficient paper balance: have %, need %', COALESCE(_bal, 0), _cost;
    END IF;
  END IF;

  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
     AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;
  -- Capture NOW: every later SQL statement resets FOUND (this was the bug).
  _pos_found := FOUND;

  IF _side = 'SELL' THEN
    IF NOT _pos_found OR COALESCE(_existing.quantity, 0) <= 0 THEN
      RAISE EXCEPTION 'sell rejected: no open position for token %', _token_id;
    END IF;
    IF _size > COALESCE(_existing.quantity, 0) + 1e-6 THEN
      RAISE EXCEPTION 'sell rejected: size exceeds position quantity';
    END IF;
    -- (DN sell-below-average-cost restriction intentionally removed —
    --  20260704140000 — so sells work identically to buys.)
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

  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'SELL' AND _pos_found AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
    UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
    UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF _pos_found THEN
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, _size, _price,
        _token_id, _o.outcome, now(), 'open', _strategy
      );
    END IF;
  ELSE
    IF _pos_found THEN
      UPDATE public.positions
         SET quantity  = GREATEST(quantity - _size, 0),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;

-- Also harden the externally-added summary view: run with the CALLER's rights so
-- row-level security on `positions` applies (otherwise any authenticated user
-- could read every wallet's aggregates).
ALTER VIEW public.wallet_position_summary SET (security_invoker = true);
