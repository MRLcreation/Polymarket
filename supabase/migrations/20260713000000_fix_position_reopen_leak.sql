-- Fix the paper-ledger "INVENTORY LEAK" audit finding. Two real defects:
--
-- 1. POSITION REOPEN: fill_trade_and_settle matched position rows without a
--    status filter, and the BUY branch kept status via COALESCE(status,'open').
--    After a market settled (row closed), the next BUY on the same token added
--    quantity to the CLOSED row — cash left, ledger recorded the buy, but open
--    inventory never showed it.
--
-- 2. ZERO-PNL SELLS: the RPC inserted every trade with pnl = 0, so realized
--    PnL was never recorded on exits. The audit reconstructs cost-of-sold as
--    (proceeds − pnl); with pnl always 0 every closed round-trip's loss shows
--    up as "inventory missing" instead of "trading loss".
--
-- Changes:
--   a. Lock the position row BEFORE inserting the trade and prefer the OPEN row.
--   b. SELL computes pnl = (price − avg_price) × size − fee, records it on the
--      trade AND accumulates wallets.pnl_24h (same as the settlement path).
--   c. BUY always reopens: status='open', closed_at=NULL.
--   d. SELL closes the row when quantity reaches 0.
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
  _pnl numeric := 0;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  _is_paper := COALESCE(_o.paper, false);

  -- Lock the OPEN row for this token if one exists; fall back to the most
  -- recently touched closed row (reopened by the BUY branch below).
  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id = _o.wallet_id
     AND market_id = _o.market_id
     AND side = _position_side
     AND (token_id = _token_id OR (token_id IS NULL AND _token_id IS NULL))
   ORDER BY (COALESCE(status, 'open') = 'open') DESC, updated_at DESC NULLS LAST
   LIMIT 1
   FOR UPDATE;

  -- Realized PnL on exits: sell vs the held average entry price.
  IF _side <> 'BUY' AND FOUND THEN
    _pnl := ROUND(((_price - COALESCE(_existing.avg_price, _price)) * _size - _fee_usdc)::numeric, 6);
  END IF;

  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, _pnl, _is_paper, _external_trade_id, _token_id, _fee_usdc)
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
           pnl_24h = COALESCE(pnl_24h, 0) + _pnl,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF _existing.id IS NOT NULL THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             status = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome, 'open');
    END IF;
  ELSE
    IF _existing.id IS NOT NULL THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             status = CASE WHEN quantity - _size <= 1e-9 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN quantity - _size <= 1e-9 THEN now() ELSE closed_at END,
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

-- Backfill: repair historical zero-pnl SELLs so the audit stops mislabeling
-- closed round-trips as inventory leaks. For each fully-flat (wallet, market,
-- token) group, spread the group's true realized pnl
-- (sell proceeds − buy cost − fees) across its SELL rows pro-rata by notional.
WITH grp AS (
  SELECT wallet_id, market_id, token_id,
         SUM(CASE WHEN side = 'BUY' THEN size ELSE -size END) AS net_qty,
         SUM(CASE WHEN side = 'BUY' THEN -(price * size + COALESCE(fee_usdc, 0))
                  ELSE (price * size - COALESCE(fee_usdc, 0)) END) AS true_pnl,
         SUM(CASE WHEN side <> 'BUY' THEN price * size ELSE 0 END) AS sell_notional,
         SUM(CASE WHEN side <> 'BUY' THEN COALESCE(pnl, 0) ELSE 0 END) AS recorded_pnl
    FROM public.trades
   WHERE paper = true AND token_id IS NOT NULL
   GROUP BY wallet_id, market_id, token_id
  HAVING ABS(SUM(CASE WHEN side = 'BUY' THEN size ELSE -size END)) < 0.01
     AND SUM(CASE WHEN side <> 'BUY' THEN price * size ELSE 0 END) > 0
)
UPDATE public.trades t
   SET pnl = ROUND(((g.true_pnl - g.recorded_pnl) * (t.price * t.size) / g.sell_notional)::numeric, 6)
           + COALESCE(t.pnl, 0)
  FROM grp g
 WHERE t.wallet_id = g.wallet_id AND t.market_id = g.market_id
   AND t.token_id = g.token_id AND t.side <> 'BUY' AND t.paper = true
   AND ABS(g.true_pnl - g.recorded_pnl) > 0.005;
