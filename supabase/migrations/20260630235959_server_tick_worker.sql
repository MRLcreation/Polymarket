-- Migration: server-side tick worker support
-- Adds _user_id parameter overloads to credit_unclaimed_rewards and mark_positions
-- so the service-role admin client can call them on behalf of a specific user
-- (bypassing auth.uid() which returns NULL when called outside a user JWT context).
--
-- Both new functions coexist with their zero-arg / original originals via PostgreSQL
-- overloading. Existing calls from authenticated users continue to work unchanged.

-- ── credit_unclaimed_rewards overload (accepts explicit user id) ──────────────
CREATE OR REPLACE FUNCTION public.credit_unclaimed_rewards(_user_id uuid DEFAULT NULL)
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := COALESCE(_user_id, auth.uid());
  _total numeric := 0;
  _row record;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  FOR _row IN
    SELECT r.wallet_id, SUM(GREATEST(r.total, 0))::numeric AS amt
    FROM public.rewards r JOIN public.wallets w ON w.id = r.wallet_id
    WHERE w.user_id = _uid AND r.claimed_at IS NULL AND r.total > 0
    GROUP BY r.wallet_id
  LOOP
    IF _row.amt > 0 THEN
      UPDATE public.wallets
         SET rewards_usdc = COALESCE(rewards_usdc, 0) + _row.amt,
             updated_at = now()
       WHERE id = _row.wallet_id;
      UPDATE public.rewards SET claimed_at = now()
       WHERE wallet_id = _row.wallet_id AND claimed_at IS NULL;
      _total := _total + _row.amt;
    END IF;
  END LOOP;
  RETURN _total;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.credit_unclaimed_rewards(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.credit_unclaimed_rewards(uuid) TO service_role;


-- ── mark_positions overload (accepts explicit user id) ────────────────────────
CREATE OR REPLACE FUNCTION public.mark_positions(_marks jsonb, _user_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _uid uuid := COALESCE(_user_id, auth.uid()); _updated int := 0;
BEGIN
  IF _uid IS NULL THEN RETURN 0; END IF;
  WITH input AS (
    SELECT (x->>'wallet_id')::uuid AS wallet_id,
           (x->>'market_id')::uuid AS market_id,
           (x->>'token_id')::text  AS token_id,
           (x->>'mark')::numeric   AS mark
    FROM jsonb_array_elements(_marks) AS x
  ), upd AS (
    UPDATE public.positions p
       SET last_mark = i.mark, last_mark_at = now()
      FROM input i, public.wallets w
     WHERE p.wallet_id = i.wallet_id
       AND p.market_id = i.market_id
       AND p.token_id IS NOT DISTINCT FROM i.token_id
       AND p.wallet_id = w.id
       AND w.user_id = _uid
       AND p.quantity > 0
    RETURNING 1
  )
  SELECT count(*) INTO _updated FROM upd;
  RETURN _updated;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.mark_positions(jsonb, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_positions(jsonb, uuid) TO service_role;


-- ── pg_cron schedule (optional; skipped safely if extensions missing) ────────
-- Local/dev: paper ticks run from the app (/api/public/paper-tick) or browser.
-- Nested dollar-quotes use $outer$ / $job$ so this is valid inside SQL editors.
DO $outer$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
  AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    BEGIN
      PERFORM cron.unschedule('paper-trading-tick');
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    -- Placeholder URL — update if you enable pg_cron against your own host.
    PERFORM cron.schedule(
      'paper-trading-tick',
      '* * * * *',
      $job$SELECT 1$job$
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL; -- extensions not available on free tier / local — ignore
END $outer$;

