-- =============================================================================
-- PolyBoot — Realtime publication: why some tables are off + enable what we need
-- =============================================================================
-- Run once in Supabase → SQL Editor.
--
-- WHY SOME ARE "DISABLED" (by design or platform limits)
-- -----------------------------------------------------------------------------
-- 1) user_roles
--    · Rarely changes (role assigned at signup).
--    · Security-sensitive (admin/trader). Broadcasting role changes to clients
--      is unnecessary; app re-reads via service role / short-lived queries.
--    · DEFAULT: leave OFF. Uncomment the ADD line only if you want live role UI.
--
-- 2) wallet_chain_state
--    · Deposit-poller cursor (wallet_id, chain, last_block).
--    · Written almost only by service_role/cron — not a trading UI surface.
--    · OPTIONAL: enable if you want the UI to react to poller progress.
--
-- 3) wallet_position_summary
--    · This is a VIEW (not a base table). Postgres logical replication /
--      supabase_realtime publication does NOT support views.
--    · Cannot enable Realtime on it. UI must listen to `positions` / `wallets`
--      (or poll). security_invoker view already used for SELECT.
--
-- 4) profiles
--    · Avatar / display name. Safe to enable (RLS: own row).
--    · ENABLE below so profile page updates live.
--
-- Core trading tables (wallets, orders, trades, positions, …) are re-asserted
-- so the dashboard Realtime invalidate hooks work.
-- =============================================================================

-- Ensure REPLICA IDENTITY for tables that need full row payloads on UPDATE
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'wallets') THEN
    ALTER TABLE public.wallets REPLICA IDENTITY FULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'profiles') THEN
    ALTER TABLE public.profiles REPLICA IDENTITY FULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'wallet_chain_state') THEN
    ALTER TABLE public.wallet_chain_state REPLICA IDENTITY FULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'orders') THEN
    ALTER TABLE public.orders REPLICA IDENTITY FULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'positions') THEN
    ALTER TABLE public.positions REPLICA IDENTITY FULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'trades') THEN
    ALTER TABLE public.trades REPLICA IDENTITY FULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'strategy_settings') THEN
    ALTER TABLE public.strategy_settings REPLICA IDENTITY FULL;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'wallet_transactions') THEN
    ALTER TABLE public.wallet_transactions REPLICA IDENTITY FULL;
  END IF;
END $$;

-- Helper: add table to supabase_realtime if not already there
CREATE OR REPLACE FUNCTION pg_temp._rt_add(t text)
RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = t
  ) THEN
    RETURN t || ': SKIP (table missing)';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
  ) THEN
    RETURN t || ': already ON';
  END IF;
  EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
  RETURN t || ': ENABLED';
EXCEPTION WHEN OTHERS THEN
  RETURN t || ': ERROR ' || SQLERRM;
END $$;

-- ── ENABLE (recommended for the app) ───────────────────────────────────────
SELECT pg_temp._rt_add(x) AS result FROM unnest(ARRAY[
  'profiles',              -- avatar / display name
  'wallets',               -- balances / paper cash
  'positions',
  'orders',
  'trades',
  'external_fills',
  'strategy_settings',     -- engine_running Start/Stop
  'wallet_transactions',   -- deposits / withdraws
  'wallet_activity',
  'rewards',
  'risk_events',
  'markets'
]) AS x;

-- ── OPTIONAL: deposit poller cursor (usually not needed in UI) ─────────────
SELECT pg_temp._rt_add('wallet_chain_state') AS result;

-- ── OPTIONAL: user_roles (security-sensitive — leave off unless you need it)
-- SELECT pg_temp._rt_add('user_roles') AS result;

-- ── CANNOT enable: wallet_position_summary is a VIEW ───────────────────────
SELECT
  CASE
    WHEN EXISTS (
      SELECT 1 FROM information_schema.views
      WHERE table_schema = 'public' AND table_name = 'wallet_position_summary'
    ) THEN 'wallet_position_summary: VIEW — Realtime not supported; use positions/wallets instead'
    WHEN EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'wallet_position_summary'
    ) THEN pg_temp._rt_add('wallet_position_summary')
    ELSE 'wallet_position_summary: missing'
  END AS result;

-- ── Current publication snapshot ───────────────────────────────────────────
SELECT
  tablename,
  'ON' AS realtime
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
ORDER BY tablename;

-- Expected app subscriptions (src/hooks):
--   wallets, positions, orders, trades, external_fills, strategy_settings,
--   wallet_transactions, rewards, risk_events, system_logs (optional)
