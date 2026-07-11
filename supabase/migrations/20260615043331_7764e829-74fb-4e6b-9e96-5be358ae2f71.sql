
-- 1. Restrict system_logs reads to admins
DROP POLICY IF EXISTS "Logs readable by all authenticated" ON public.system_logs;

-- 2. Restrict sensitive wallet columns at column-grant level
REVOKE SELECT (rpc, vps, proxy, prng_seed) ON public.wallets FROM authenticated, anon;

-- Admin-only RPC to fetch wallet infra secrets when needed
CREATE OR REPLACE FUNCTION public.get_wallet_secrets(_wallet_id uuid)
RETURNS TABLE(rpc text, vps text, proxy text, prng_seed text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN QUERY
    SELECT w.rpc::text, w.vps::text, w.proxy::text, w.prng_seed::text
    FROM public.wallets w WHERE w.id = _wallet_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_wallet_secrets(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) TO authenticated;

-- Ensure realtime payloads don't leak these columns either
ALTER TABLE public.wallets REPLICA IDENTITY DEFAULT;
