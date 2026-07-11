
-- 1. Stop broadcasting sensitive tables via Realtime
ALTER PUBLICATION supabase_realtime DROP TABLE public.wallets;
ALTER PUBLICATION supabase_realtime DROP TABLE public.system_logs;

-- 2. Rewards: read-only for owners; admins manage writes
DROP POLICY IF EXISTS "Users view rewards in their wallets" ON public.rewards;
CREATE POLICY "Owners read rewards" ON public.rewards
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = rewards.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Admins manage rewards" ON public.rewards
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- 3. Trades: read-only for owners; admins manage writes
DROP POLICY IF EXISTS "Users view trades in their wallets" ON public.trades;
CREATE POLICY "Owners read trades" ON public.trades
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = trades.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Admins manage trades" ON public.trades
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- 4. Risk events: read-only for owners; admins manage writes
DROP POLICY IF EXISTS "Users view risk events for their wallets" ON public.risk_events;
CREATE POLICY "Owners read risk events" ON public.risk_events
  FOR SELECT TO authenticated
  USING (
    (wallet_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR EXISTS (SELECT 1 FROM public.wallets w
      WHERE w.id = risk_events.wallet_id
        AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin')))
  );
CREATE POLICY "Admins manage risk events" ON public.risk_events
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- 5. Orders: owners SELECT/INSERT/UPDATE; only admins DELETE
DROP POLICY IF EXISTS "Users manage orders in their wallets" ON public.orders;
CREATE POLICY "Owners read orders" ON public.orders
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = orders.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Owners insert orders" ON public.orders
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = orders.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Owners update orders" ON public.orders
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = orders.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))))
  WITH CHECK (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = orders.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Admins delete orders" ON public.orders
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- 6. Positions: owners SELECT/INSERT/UPDATE; only admins DELETE
DROP POLICY IF EXISTS "Users manage positions in their wallets" ON public.positions;
CREATE POLICY "Owners read positions" ON public.positions
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = positions.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Owners insert positions" ON public.positions
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = positions.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Owners update positions" ON public.positions
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = positions.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))))
  WITH CHECK (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = positions.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Admins delete positions" ON public.positions
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
