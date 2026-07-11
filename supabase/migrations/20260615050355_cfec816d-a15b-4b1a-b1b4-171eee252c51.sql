
-- Tighten wallet_balances write policy: require wallet ownership
DROP POLICY IF EXISTS "Owners write own balances" ON public.wallet_balances;
CREATE POLICY "Owners write own balances" ON public.wallet_balances
FOR ALL TO authenticated
USING (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = wallet_balances.wallet_id AND w.user_id = auth.uid()))
WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = wallet_balances.wallet_id AND w.user_id = auth.uid()));

-- Tighten wallet_transactions insert policy: require wallet ownership
DROP POLICY IF EXISTS "Owners insert own tx" ON public.wallet_transactions;
CREATE POLICY "Owners insert own tx" ON public.wallet_transactions
FOR INSERT TO authenticated
WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = wallet_transactions.wallet_id AND w.user_id = auth.uid()));
