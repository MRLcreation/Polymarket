CREATE UNIQUE INDEX IF NOT EXISTS orders_wallet_client_order_id_key
  ON public.orders (wallet_id, client_order_id);
