
-- 1. Fix paper flag bug in fill_trade_and_settle (inherit from order)
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(_order_id uuid, _external_trade_id text, _side order_side, _price numeric, _size numeric, _fee_usdc numeric, _token_id text, _new_filled numeric, _new_status order_status)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, 0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc)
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

  -- Position lookup: token_id must match exactly (no NULL collapse)
  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id = _o.wallet_id
     AND market_id = _o.market_id
     AND side = _position_side
     AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome);
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome);
    END IF;
  END IF;

  UPDATE public.orders
     SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $function$;

-- Backfill existing paper trades misflagged as live
UPDATE public.trades t SET paper = o.paper
  FROM public.orders o
 WHERE t.order_id = o.id
   AND t.paper IS DISTINCT FROM o.paper;

-- 2. Dedup paper wallets: keep most-active per (user_id, label), reparent FKs, delete rest
WITH ranked AS (
  SELECT id, user_id, label,
         row_number() OVER (PARTITION BY user_id, label ORDER BY (
           (SELECT count(*) FROM public.orders o WHERE o.wallet_id = w.id)
         ) DESC, created_at ASC) rn
  FROM public.wallets w
  WHERE paper_mode = true
),
keepers AS (
  SELECT user_id, label, id AS keeper_id FROM ranked WHERE rn = 1
),
losers AS (
  SELECT r.id AS loser_id, k.keeper_id
  FROM ranked r JOIN keepers k ON k.user_id = r.user_id AND k.label = r.label
  WHERE r.rn > 1
)
SELECT 1;

-- Reparent FK rows from losers to keepers
DO $$
DECLARE _row record;
BEGIN
  FOR _row IN
    WITH ranked AS (
      SELECT id, user_id, label,
             row_number() OVER (PARTITION BY user_id, label ORDER BY (
               (SELECT count(*) FROM public.orders o WHERE o.wallet_id = w.id)
             ) DESC, created_at ASC) rn
      FROM public.wallets w
      WHERE paper_mode = true
    ),
    keepers AS (SELECT user_id, label, id AS keeper_id FROM ranked WHERE rn = 1)
    SELECT r.id AS loser_id, k.keeper_id
    FROM ranked r JOIN keepers k ON k.user_id = r.user_id AND k.label = r.label
    WHERE r.rn > 1
  LOOP
    UPDATE public.orders SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    UPDATE public.trades SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    UPDATE public.rewards SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    UPDATE public.wallet_activity SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    UPDATE public.wallet_transactions SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    DELETE FROM public.strategy_settings WHERE wallet_id = _row.loser_id;
    DELETE FROM public.positions WHERE wallet_id = _row.loser_id;
    DELETE FROM public.wallets WHERE id = _row.loser_id;
  END LOOP;
END $$;

-- Prevent future duplicates
CREATE UNIQUE INDEX IF NOT EXISTS wallets_user_paper_label_uniq
  ON public.wallets (user_id, label)
  WHERE paper_mode = true;

-- Update seeder to be conflict-safe
CREATE OR REPLACE FUNCTION public.seed_paper_wallets(_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  w_count int;
  w_id uuid;
  starter jsonb[] := array[
    '{"label":"Prime Maker","address":"0x7Aa10000000000000000000000000000000091Bd","role":"Maker","balance":10000}'::jsonb,
    '{"label":"Edge Liquidity","address":"0x12F00000000000000000000000000000000044Ac","role":"Maker","balance":10000}'::jsonb,
    '{"label":"Directional Alpha","address":"0x9Cd000000000000000000000000000000002Ef0","role":"Taker","balance":10000}'::jsonb
  ];
  spec jsonb;
begin
  select count(*) into w_count from public.wallets where user_id = _user_id and paper_mode = true;
  if w_count >= 3 then return; end if;

  foreach spec in array starter loop
    insert into public.wallets (user_id, label, address, role, balance, balance_usdc, paper_mode, api_status)
    values (_user_id, spec->>'label',
            spec->>'address' || substr(replace(_user_id::text,'-',''),1,6),
            (spec->>'role')::wallet_role,
            (spec->>'balance')::numeric,
            (spec->>'balance')::numeric,
            true, 'Healthy')
    on conflict (user_id, label) where paper_mode = true do nothing
    returning id into w_id;

    if w_id is not null then
      insert into public.strategy_settings (wallet_id, mode)
      values (w_id, case when spec->>'label' = 'Directional Alpha' then 'directional'::engine_mode
                         else 'delta_neutral'::engine_mode end)
      on conflict (wallet_id) do nothing;
    end if;
  end loop;
end$function$;

-- 3. Add exit-rule columns to strategy_settings
ALTER TABLE public.strategy_settings
  ADD COLUMN IF NOT EXISTS take_profit_bps integer NOT NULL DEFAULT 300,
  ADD COLUMN IF NOT EXISTS stop_loss_bps integer NOT NULL DEFAULT 500,
  ADD COLUMN IF NOT EXISTS max_inventory_usdc numeric NOT NULL DEFAULT 2000;

-- 6. Backfill positions.token_id from latest trade where NULL
UPDATE public.positions p
   SET token_id = sub.token_id
  FROM (
    SELECT DISTINCT ON (wallet_id, market_id) wallet_id, market_id, token_id
      FROM public.trades
     WHERE token_id IS NOT NULL
     ORDER BY wallet_id, market_id, executed_at DESC
  ) sub
 WHERE p.token_id IS NULL
   AND p.wallet_id = sub.wallet_id
   AND p.market_id = sub.market_id;

-- Unique index per (wallet, market, side, token_id) — NULLs distinct via coalesce expression
CREATE UNIQUE INDEX IF NOT EXISTS positions_wallet_market_token_uniq
  ON public.positions (wallet_id, market_id, side, COALESCE(token_id, ''));

-- 7. Add created_at to trades (separate from executed_at)
ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

UPDATE public.trades SET created_at = executed_at WHERE created_at IS DISTINCT FROM executed_at AND executed_at IS NOT NULL;
