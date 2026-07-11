
-- 1) Wallets: replace blanket ALL policy with granular per-command policies,
--    and use column-level grants so non-admin owners can't SELECT sensitive cols.
DROP POLICY IF EXISTS "Users manage own wallets" ON public.wallets;

CREATE POLICY "Owners or admins read wallets"
  ON public.wallets FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins insert wallets"
  ON public.wallets FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins update wallets"
  ON public.wallets FOR UPDATE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'))
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins delete wallets"
  ON public.wallets FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

-- Column-level restriction: revoke broad SELECT, regrant only non-sensitive columns.
REVOKE SELECT ON public.wallets FROM authenticated;
GRANT SELECT (
  id, user_id, label, address, balance, pnl_24h, role, api_status, country,
  created_at, updated_at, paper_mode, network, status,
  balance_usdc, balance_yes, balance_no, source
) ON public.wallets TO authenticated;
-- INSERT/UPDATE/DELETE grants remain (defaults preserved). Re-assert for clarity.
GRANT INSERT, UPDATE, DELETE ON public.wallets TO authenticated;
-- service_role keeps full access.
GRANT ALL ON public.wallets TO service_role;

-- 2) worker_heartbeats: add owner/admin write policies.
CREATE POLICY "Owners or admins insert worker heartbeats"
  ON public.worker_heartbeats FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins update worker heartbeats"
  ON public.worker_heartbeats FOR UPDATE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'))
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins delete worker heartbeats"
  ON public.worker_heartbeats FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));
