-- Ensure app/profile data reads are owner-only, even for accounts with admin role.

-- wallet_balances: remove admin read bypass; keep owner-only reads and admin maintenance writes.
DROP POLICY IF EXISTS "Owners or admins read balances" ON public.wallet_balances;
DROP POLICY IF EXISTS "Owners read own balances" ON public.wallet_balances;
CREATE POLICY "Owners read own balances"
  ON public.wallet_balances
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- trades: replace broad ALL admin policy (which included reads) with write-only admin maintenance policies.
DROP POLICY IF EXISTS "Admins manage trades" ON public.trades;
DROP POLICY IF EXISTS "Admins insert trades" ON public.trades;
DROP POLICY IF EXISTS "Admins update trades" ON public.trades;
DROP POLICY IF EXISTS "Admins delete trades" ON public.trades;
CREATE POLICY "Admins insert trades"
  ON public.trades
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins update trades"
  ON public.trades
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins delete trades"
  ON public.trades
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- rewards: replace broad ALL admin policy (which included reads) with write-only admin maintenance policies.
DROP POLICY IF EXISTS "Admins manage rewards" ON public.rewards;
DROP POLICY IF EXISTS "Admins insert rewards" ON public.rewards;
DROP POLICY IF EXISTS "Admins update rewards" ON public.rewards;
DROP POLICY IF EXISTS "Admins delete rewards" ON public.rewards;
CREATE POLICY "Admins insert rewards"
  ON public.rewards
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins update rewards"
  ON public.rewards
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins delete rewards"
  ON public.rewards
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- risk_events: owner-only reads; admin maintenance remains write-only.
DROP POLICY IF EXISTS "Owners read risk events" ON public.risk_events;
CREATE POLICY "Owners read risk events"
  ON public.risk_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.wallets w
      WHERE w.id = risk_events.wallet_id
        AND w.user_id = auth.uid()
    )
  );
DROP POLICY IF EXISTS "Admins manage risk events" ON public.risk_events;
DROP POLICY IF EXISTS "Admins insert risk events" ON public.risk_events;
DROP POLICY IF EXISTS "Admins update risk events" ON public.risk_events;
DROP POLICY IF EXISTS "Admins delete risk events" ON public.risk_events;
CREATE POLICY "Admins insert risk events"
  ON public.risk_events
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins update risk events"
  ON public.risk_events
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins delete risk events"
  ON public.risk_events
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- worker_heartbeats: remove admin read bypass from normal app reads.
DROP POLICY IF EXISTS "Users read own worker heartbeats" ON public.worker_heartbeats;
CREATE POLICY "Users read own worker heartbeats"
  ON public.worker_heartbeats
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);