CREATE OR REPLACE FUNCTION public.credit_unclaimed_rewards()
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _total numeric := 0;
  _row record;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;

  FOR _row IN
    SELECT r.wallet_id, SUM(GREATEST(r.total, 0))::numeric AS amt
    FROM public.rewards r
    JOIN public.wallets w ON w.id = r.wallet_id
    WHERE w.user_id = _uid
      AND r.claimed_at IS NULL
      AND r.total > 0
    GROUP BY r.wallet_id
  LOOP
    IF _row.amt > 0 THEN
      UPDATE public.wallets
         SET balance_usdc = COALESCE(balance_usdc, 0) + _row.amt,
             updated_at = now()
       WHERE id = _row.wallet_id;

      UPDATE public.rewards
         SET claimed_at = now()
       WHERE wallet_id = _row.wallet_id
         AND claimed_at IS NULL;

      _total := _total + _row.amt;
    END IF;
  END LOOP;

  RETURN _total;
END;
$$;

GRANT EXECUTE ON FUNCTION public.credit_unclaimed_rewards() TO authenticated;