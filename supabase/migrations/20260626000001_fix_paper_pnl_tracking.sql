-- ============================================================
-- Fix paper trading PnL tracking (3 bugs):
--
-- Fix 1: fill_trade_and_settle was inserting pnl=0 on every
--        trade. Now calculates realized pnl on SELL as:
--          (fill_price - avg_cost) × size
--
-- Fix 3: wallets.pnl_24h was never updated after seeding.
--        Now incremented on each SELL settlement so per-wallet
--        cards show a live cumulative gain/loss.
-- ============================================================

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
SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  -- Insert trade row; pnl starts at 0 and is patched below for SELLs
  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  )
  VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  -- Duplicate trade (already settled) — skip quietly
  IF _trade_id IS NULL THEN
    RETURN NULL;
  END IF;

  _cost := _price * _size + _fee_usdc;

  -- ── Wallet balance update ──────────────────────────────────
  IF _side = 'BUY' THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) - _cost,
           updated_at   = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc,
           updated_at   = now()
     WHERE id = _o.wallet_id;
  END IF;

  -- ── Position lookup (token_id exact match) ─────────────────
  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id  = _o.wallet_id
     AND market_id  = _o.market_id
     AND side       = _position_side
     AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  -- ── FIX 1 + FIX 3: Realized PnL on SELL ──────────────────
  -- Calculate before reducing position so avg_price is still the cost basis.
  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);

    -- Patch the trade row with the real pnl
    UPDATE public.trades
       SET pnl = _pnl
     WHERE id  = _trade_id;

    -- Accumulate on the wallet so per-wallet cards stay current
    UPDATE public.wallets
       SET pnl_24h    = COALESCE(pnl_24h, 0) + _pnl,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  -- ── Position update ────────────────────────────────────────
  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(
               ((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric,
               4
             ),
             outcome    = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome);
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity   = GREATEST(quantity - _size, 0),
             outcome    = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      -- SELL without a prior BUY position — insert a zero position (no cost basis)
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome);
    END IF;
  END IF;

  -- ── Order status update ────────────────────────────────────
  UPDATE public.orders
     SET filled     = _new_filled,
         status     = _new_status,
         updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $function$;
