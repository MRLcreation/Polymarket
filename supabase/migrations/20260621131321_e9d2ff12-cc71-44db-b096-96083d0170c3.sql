
-- Revoke any write privileges from anon/authenticated; keep service_role full
REVOKE INSERT, UPDATE, DELETE ON public.external_fills FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.wallet_balances FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.wallet_transactions FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.wallet_chain_state FROM anon, authenticated;

GRANT ALL ON public.external_fills TO service_role;
GRANT ALL ON public.wallet_balances TO service_role;
GRANT ALL ON public.wallet_transactions TO service_role;
GRANT ALL ON public.wallet_chain_state TO service_role;

-- Belt-and-suspenders: add explicit restrictive policies so RLS evaluation
-- makes intent crystal clear. Only admins (via has_role) may write through
-- the Data API; service_role bypasses RLS automatically.

-- external_fills
DROP POLICY IF EXISTS "external_fills admin insert" ON public.external_fills;
DROP POLICY IF EXISTS "external_fills admin update" ON public.external_fills;
DROP POLICY IF EXISTS "external_fills admin delete" ON public.external_fills;
CREATE POLICY "external_fills admin insert" ON public.external_fills
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "external_fills admin update" ON public.external_fills
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "external_fills admin delete" ON public.external_fills
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- wallet_balances
DROP POLICY IF EXISTS "wallet_balances admin insert" ON public.wallet_balances;
DROP POLICY IF EXISTS "wallet_balances admin update" ON public.wallet_balances;
DROP POLICY IF EXISTS "wallet_balances admin delete" ON public.wallet_balances;
CREATE POLICY "wallet_balances admin insert" ON public.wallet_balances
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_balances admin update" ON public.wallet_balances
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_balances admin delete" ON public.wallet_balances
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- wallet_transactions
DROP POLICY IF EXISTS "wallet_transactions admin insert" ON public.wallet_transactions;
DROP POLICY IF EXISTS "wallet_transactions admin update" ON public.wallet_transactions;
DROP POLICY IF EXISTS "wallet_transactions admin delete" ON public.wallet_transactions;
CREATE POLICY "wallet_transactions admin insert" ON public.wallet_transactions
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_transactions admin update" ON public.wallet_transactions
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_transactions admin delete" ON public.wallet_transactions
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- wallet_chain_state
DROP POLICY IF EXISTS "wallet_chain_state admin insert" ON public.wallet_chain_state;
DROP POLICY IF EXISTS "wallet_chain_state admin update" ON public.wallet_chain_state;
DROP POLICY IF EXISTS "wallet_chain_state admin delete" ON public.wallet_chain_state;
CREATE POLICY "wallet_chain_state admin insert" ON public.wallet_chain_state
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_chain_state admin update" ON public.wallet_chain_state
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_chain_state admin delete" ON public.wallet_chain_state
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));
