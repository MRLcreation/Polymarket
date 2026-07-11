
-- Remove admin-bypass on SELECT for user-owned data. Admins should never see another user's
-- transactions/activity/wallets/trades/positions/orders/rewards through normal app paths.

DROP POLICY IF EXISTS "Owners or admins read tx" ON public.wallet_transactions;
CREATE POLICY "Owners read tx" ON public.wallet_transactions
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins read activity" ON public.wallet_activity;
CREATE POLICY "Owners read activity" ON public.wallet_activity
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins read wallets" ON public.wallets;
CREATE POLICY "Owners read wallets" ON public.wallets
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins update wallets" ON public.wallets;
CREATE POLICY "Owners update wallets" ON public.wallets
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins delete wallets" ON public.wallets;
CREATE POLICY "Owners delete wallets" ON public.wallets
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners read orders" ON public.orders;
CREATE POLICY "Owners read orders" ON public.orders
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = orders.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners update orders" ON public.orders;
CREATE POLICY "Owners update orders" ON public.orders
  FOR UPDATE TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = orders.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners read positions" ON public.positions;
CREATE POLICY "Owners read positions" ON public.positions
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = positions.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners update positions" ON public.positions;
CREATE POLICY "Owners update positions" ON public.positions
  FOR UPDATE TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = positions.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners read trades" ON public.trades;
CREATE POLICY "Owners read trades" ON public.trades
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = trades.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners read rewards" ON public.rewards;
CREATE POLICY "Owners read rewards" ON public.rewards
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = rewards.wallet_id AND w.user_id = auth.uid())
  );
