-- 1) Markets: CLOB metadata + slug uniqueness for upsert.
ALTER TABLE public.markets
  ADD COLUMN IF NOT EXISTS slug TEXT,
  ADD COLUMN IF NOT EXISTS condition_id TEXT,
  ADD COLUMN IF NOT EXISTS clob_token_id_yes TEXT,
  ADD COLUMN IF NOT EXISTS clob_token_id_no TEXT,
  ADD COLUMN IF NOT EXISTS neg_risk BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS markets_slug_uidx ON public.markets(slug) WHERE slug IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS markets_condition_id_uidx ON public.markets(condition_id) WHERE condition_id IS NOT NULL;

-- 2) Add Pending to order_status enum (used while CLOB acceptance is in flight).
DO $$ BEGIN
  ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'Pending' BEFORE 'Open';
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 3) Orders: CLOB references + idempotency key + outcome/token.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS client_order_id TEXT,
  ADD COLUMN IF NOT EXISTS token_id TEXT,
  ADD COLUMN IF NOT EXISTS outcome TEXT,
  ADD COLUMN IF NOT EXISTS amount_usdc NUMERIC(20,4);

CREATE UNIQUE INDEX IF NOT EXISTS orders_client_order_id_uidx
  ON public.orders(wallet_id, client_order_id) WHERE client_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orders_external_id_uidx
  ON public.orders(external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_status_paper_idx ON public.orders(status, paper);

-- 4) Trades: CLOB trade ID + token, with idempotent unique index.
ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS external_id TEXT,
  ADD COLUMN IF NOT EXISTS token_id TEXT,
  ADD COLUMN IF NOT EXISTS fee_usdc NUMERIC(20,6) NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS trades_external_id_uidx
  ON public.trades(external_id) WHERE external_id IS NOT NULL;

-- 5) Atomic fill settlement: insert trade (idempotent), update order, debit/credit balance_usdc, upsert position.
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
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  -- Idempotent trade insert
  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, 0, false, _external_trade_id, _token_id, _fee_usdc)
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  IF _trade_id IS NULL THEN
    -- Already settled this fill.
    RETURN NULL;
  END IF;

  -- Settle USDC on the on-chain wallet.
  _cost := _price * _size + _fee_usdc;
  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc,0) - _cost WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc,0) + (_price * _size) - _fee_usdc WHERE id = _o.wallet_id;
  END IF;

  -- Upsert CTF position (positions table is keyed by wallet_id+market_id+side).
  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id AND side = _side FOR UPDATE;
  IF FOUND THEN
    IF _side = 'BUY' THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             updated_at = now()
       WHERE id = _existing.id;
    END IF;
  ELSE
    INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price)
    VALUES (_o.wallet_id, _o.market_id, _side, _size, _price);
  END IF;

  -- Update order progress.
  UPDATE public.orders
     SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $$;

REVOKE ALL ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) TO service_role;

-- 6) Refund helper for orders that fail before any fill (Pending → Cancelled).
CREATE OR REPLACE FUNCTION public.cancel_pending_order(_order_id uuid, _reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.orders SET status = 'Cancelled', updated_at = now()
   WHERE id = _order_id AND status IN ('Pending','Open','PartiallyFilled');
END $$;

REVOKE ALL ON FUNCTION public.cancel_pending_order(uuid,text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_pending_order(uuid,text) TO service_role;

-- 7) Realtime publication for the trading tables (idempotent).
DO $$ BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.orders; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.trades; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.positions; EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;