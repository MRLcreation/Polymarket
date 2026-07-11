
-- 1) Column-level lock on wallets sensitive infra fields
REVOKE SELECT (rpc, vps, proxy, prng_seed) ON public.wallets FROM authenticated;
REVOKE SELECT (rpc, vps, proxy, prng_seed) ON public.wallets FROM anon;

-- 2) wallet_balances: drop owner write, keep owner read only
DROP POLICY IF EXISTS "Owners write own balances" ON public.wallet_balances;
DROP POLICY IF EXISTS "Owners read own balances" ON public.wallet_balances;
CREATE POLICY "Owners read own balances" ON public.wallet_balances
FOR SELECT TO authenticated
USING (auth.uid() = user_id);

-- 3) wallet_transactions: drop owner insert, keep owner read only
DROP POLICY IF EXISTS "Owners insert own tx" ON public.wallet_transactions;
