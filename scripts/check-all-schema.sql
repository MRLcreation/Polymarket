-- =============================================================================
-- PolyBoot — ONE FILE deep schema / grants / RPC health check
-- =============================================================================
-- How to run:
--   1) Supabase Dashboard → SQL Editor → New query
--   2) Paste this entire file → Run
--   3) Scroll to the final SELECT "report" (green PASS / red FAIL / yellow WARN)
--
-- Safe: read-only checks only (no data mutations except temp tables).
-- =============================================================================

CREATE TEMP TABLE IF NOT EXISTS _polyboot_check (
  section   text NOT NULL,
  check_id  text NOT NULL,
  status    text NOT NULL CHECK (status IN ('PASS', 'FAIL', 'WARN', 'INFO')),
  detail    text NOT NULL DEFAULT ''
);

TRUNCATE _polyboot_check;

CREATE OR REPLACE FUNCTION pg_temp._ok(sec text, id text, ok boolean, detail text DEFAULT '')
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _polyboot_check(section, check_id, status, detail)
  VALUES (sec, id, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END, COALESCE(detail, ''));
END $$;

CREATE OR REPLACE FUNCTION pg_temp._warn(sec text, id text, detail text)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _polyboot_check(section, check_id, status, detail)
  VALUES (sec, id, 'WARN', COALESCE(detail, ''));
END $$;

CREATE OR REPLACE FUNCTION pg_temp._info(sec text, id text, detail text)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _polyboot_check(section, check_id, status, detail)
  VALUES (sec, id, 'INFO', COALESCE(detail, ''));
END $$;

CREATE OR REPLACE FUNCTION pg_temp._table_exists(t text)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = t
  );
$$;

CREATE OR REPLACE FUNCTION pg_temp._col_exists(t text, c text)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = t AND column_name = c
  );
$$;

CREATE OR REPLACE FUNCTION pg_temp._fn_exists(n text)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.proname = n
  );
$$;

DO $$
DECLARE
  t text;
  c text;
  tables text[] := ARRAY[
    'profiles',
    'user_roles',
    'wallets',
    'markets',
    'positions',
    'orders',
    'trades',
    'rewards',
    'risk_events',
    'system_logs',
    'strategy_settings',
    'wallet_transactions',
    'wallet_activity',
    'wallet_chain_state',
    'external_fills',
    'worker_heartbeats',
    'copy_targets',
    'copy_queue',
    'siwe_nonces'
  ];
  wallet_cols text[] := ARRAY[
    'id', 'user_id', 'label', 'address', 'balance', 'balance_usdc', 'balance_yes',
    'balance_no', 'pnl_24h', 'rewards_usdc', 'role', 'status', 'paper_mode',
    'network', 'source', 'encrypted_private_key', 'created_at', 'updated_at'
  ];
  optional_wallet_cols text[] := ARRAY['funder_address', 'signature_type', 'api_status', 'country'];
  fns text[] := ARRAY[
    'has_role',
    'ensure_my_paper_wallets',
    'seed_paper_wallets',
    'handle_new_user',
    'fill_trade_and_settle',
    'cancel_pending_order',
    'credit_onchain_deposit',
    'confirm_wallet_tx',
    'fail_wallet_tx',
    'protect_wallet_sensitive_fields',
    'protect_wallet_sensitive_fields_insert',
    'protect_wallet_status',
    'set_updated_at'
  ];
  has_rls boolean;
  pol_count int;
  grant_ok boolean;
  n int;
  priv text;
BEGIN
  -- ── 1) TABLES ────────────────────────────────────────────────────────────
  FOREACH t IN ARRAY tables LOOP
    PERFORM pg_temp._ok(
      '1.tables',
      'table.' || t,
      pg_temp._table_exists(t),
      CASE WHEN pg_temp._table_exists(t) THEN 'public.' || t || ' exists'
           ELSE 'MISSING — run schema-bundle / migrations' END
    );
  END LOOP;

  -- ── 2) WALLET COLUMNS (critical for Paper $0 + Live) ─────────────────────
  IF pg_temp._table_exists('wallets') THEN
    FOREACH c IN ARRAY wallet_cols LOOP
      PERFORM pg_temp._ok(
        '2.wallets.columns',
        'wallets.' || c,
        pg_temp._col_exists('wallets', c),
        CASE WHEN pg_temp._col_exists('wallets', c) THEN 'present'
             ELSE 'MISSING column — apply migrations' END
      );
    END LOOP;
    FOREACH c IN ARRAY optional_wallet_cols LOOP
      IF pg_temp._col_exists('wallets', c) THEN
        PERFORM pg_temp._ok('2.wallets.columns', 'wallets.' || c || ' (optional)', true, 'present');
      ELSE
        PERFORM pg_temp._warn(
          '2.wallets.columns',
          'wallets.' || c || ' (optional)',
          'missing — optional for CLOB V2 deposit wallet; run scripts/ensure-live-wallet-columns.sql'
        );
      END IF;
    END LOOP;
  END IF;

  -- strategy_settings engine gate
  IF pg_temp._table_exists('strategy_settings') THEN
    FOREACH c IN ARRAY ARRAY['wallet_id', 'engine_running', 'mode', 'exposure_limit', 'daily_loss_limit', 'order_cap'] LOOP
      PERFORM pg_temp._ok(
        '2.strategy_settings.columns',
        'strategy_settings.' || c,
        pg_temp._col_exists('strategy_settings', c),
        CASE WHEN pg_temp._col_exists('strategy_settings', c) THEN 'present' ELSE 'MISSING' END
      );
    END LOOP;
  END IF;

  -- wallet_chain_state (no id column — composite key)
  IF pg_temp._table_exists('wallet_chain_state') THEN
    FOREACH c IN ARRAY ARRAY['wallet_id', 'chain', 'last_block'] LOOP
      PERFORM pg_temp._ok(
        '2.wallet_chain_state.columns',
        'wallet_chain_state.' || c,
        pg_temp._col_exists('wallet_chain_state', c),
        CASE WHEN pg_temp._col_exists('wallet_chain_state', c) THEN 'present' ELSE 'MISSING' END
      );
    END LOOP;
  END IF;

  -- ── 3) RLS ENABLED ───────────────────────────────────────────────────────
  FOR t IN
    SELECT unnest(ARRAY[
      'wallets', 'positions', 'orders', 'trades', 'markets', 'strategy_settings',
      'wallet_transactions', 'wallet_activity', 'profiles', 'rewards'
    ])
  LOOP
    IF NOT pg_temp._table_exists(t) THEN
      CONTINUE;
    END IF;
    SELECT c.relrowsecurity INTO has_rls
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = t;
    PERFORM pg_temp._ok(
      '3.rls',
      'rls.' || t,
      COALESCE(has_rls, false),
      CASE WHEN has_rls THEN 'RLS enabled' ELSE 'RLS OFF — enable for security' END
    );
    SELECT count(*) INTO pol_count
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = t;
    IF pol_count = 0 THEN
      PERFORM pg_temp._warn('3.rls', 'policies.' || t, '0 policies — table may be unreadable or open');
    ELSE
      PERFORM pg_temp._ok('3.rls', 'policies.' || t, true, pol_count || ' policy(ies)');
    END IF;
  END LOOP;

  -- ── 4) GRANTS — authenticated SELECT on wallets (Paper $0 root cause) ────
  IF pg_temp._table_exists('wallets') THEN
    -- balance_usdc
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.column_privileges
      WHERE table_schema = 'public'
        AND table_name = 'wallets'
        AND column_name = 'balance_usdc'
        AND grantee IN ('authenticated', 'PUBLIC')
        AND privilege_type = 'SELECT'
    ) INTO grant_ok;
    -- also accept table-level SELECT
    IF NOT grant_ok THEN
      SELECT has_table_privilege('authenticated', 'public.wallets', 'SELECT') INTO grant_ok;
    END IF;
    PERFORM pg_temp._ok(
      '4.grants',
      'authenticated SELECT wallets.balance_usdc',
      grant_ok,
      CASE WHEN grant_ok THEN 'granted'
           ELSE 'DENIED — Paper dashboard shows $0; run wallet grants repair' END
    );

    -- rewards_usdc (the historical foot-gun)
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.column_privileges
      WHERE table_schema = 'public'
        AND table_name = 'wallets'
        AND column_name = 'rewards_usdc'
        AND grantee IN ('authenticated', 'PUBLIC')
        AND privilege_type = 'SELECT'
    ) INTO grant_ok;
    IF NOT grant_ok THEN
      -- if column privilege empty but table SELECT exists and column is not revoked hard to detect
      SELECT has_column_privilege('authenticated', 'public.wallets', 'rewards_usdc', 'SELECT') INTO grant_ok;
    END IF;
    PERFORM pg_temp._ok(
      '4.grants',
      'authenticated SELECT wallets.rewards_usdc',
      COALESCE(grant_ok, false),
      CASE WHEN COALESCE(grant_ok, false) THEN 'granted (client can select portfolio columns)'
           ELSE 'DENIED — any SELECT including rewards_usdc fails whole query' END
    );

    -- secrets must NOT be selectable by authenticated
    BEGIN
      SELECT has_column_privilege('authenticated', 'public.wallets', 'encrypted_private_key', 'SELECT') INTO grant_ok;
      IF grant_ok THEN
        PERFORM pg_temp._warn(
          '4.grants',
          'authenticated SELECT encrypted_private_key',
          'WARNING: private keys readable by authenticated — REVOKE recommended'
        );
      ELSE
        PERFORM pg_temp._ok(
          '4.grants',
          'authenticated SELECT encrypted_private_key',
          true,
          'correctly denied'
        );
      END IF;
    EXCEPTION WHEN undefined_column THEN
      PERFORM pg_temp._warn('4.grants', 'encrypted_private_key', 'column missing');
    END;

    -- service_role should have full access
    PERFORM pg_temp._ok(
      '4.grants',
      'service_role wallets access',
      has_table_privilege('service_role', 'public.wallets', 'SELECT'),
      'service_role can SELECT wallets'
    );
  END IF;

  -- EXECUTE grants for key RPCs
  IF pg_temp._fn_exists('ensure_my_paper_wallets') THEN
    PERFORM pg_temp._ok(
      '4.grants',
      'EXECUTE ensure_my_paper_wallets → authenticated',
      has_function_privilege('authenticated', 'public.ensure_my_paper_wallets()', 'EXECUTE'),
      CASE WHEN has_function_privilege('authenticated', 'public.ensure_my_paper_wallets()', 'EXECUTE')
           THEN 'callable by logged-in users'
           ELSE 'REVOKE blocked — paper seed will fail for users' END
    );
  END IF;

  IF pg_temp._fn_exists('has_role') THEN
    BEGIN
      PERFORM pg_temp._ok(
        '4.grants',
        'EXECUTE has_role → authenticated',
        has_function_privilege(
          'authenticated',
          (SELECT p.oid::regprocedure FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = 'has_role' LIMIT 1),
          'EXECUTE'
        ),
        'RLS policies depend on has_role'
      );
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_temp._warn('4.grants', 'EXECUTE has_role', SQLERRM);
    END;
  END IF;

  -- ── 5) FUNCTIONS / RPCs ──────────────────────────────────────────────────
  FOREACH t IN ARRAY fns LOOP
    PERFORM pg_temp._ok(
      '5.functions',
      'fn.' || t,
      pg_temp._fn_exists(t),
      CASE WHEN pg_temp._fn_exists(t) THEN 'exists' ELSE 'MISSING function' END
    );
  END LOOP;

  -- ── 6) DATA SANITY ───────────────────────────────────────────────────────
  IF pg_temp._table_exists('markets') THEN
    SELECT count(*) INTO n FROM public.markets
    WHERE status::text ILIKE '%active%' AND clob_token_id_yes IS NOT NULL;
    IF n > 0 THEN
      PERFORM pg_temp._ok('6.data', 'active markets with CLOB tokens', true, n || ' markets');
    ELSE
      PERFORM pg_temp._warn('6.data', 'active markets with CLOB tokens', '0 — run sync-markets / bootstrap');
    END IF;
  END IF;

  IF pg_temp._table_exists('wallets') THEN
    SELECT count(*) INTO n FROM public.wallets WHERE paper_mode = true;
    PERFORM pg_temp._info('6.data', 'paper wallets', n || ' row(s)');
    SELECT count(*) INTO n FROM public.wallets WHERE paper_mode = false;
    PERFORM pg_temp._info('6.data', 'live wallets', n || ' row(s)');
    SELECT count(*) INTO n FROM public.wallets
    WHERE paper_mode = true AND COALESCE(balance_usdc, 0) > 0;
    IF n > 0 THEN
      PERFORM pg_temp._ok('6.data', 'paper wallets with cash', true, n || ' funded paper wallet(s)');
    ELSE
      PERFORM pg_temp._warn('6.data', 'paper wallets with cash', 'none funded — call ensure_my_paper_wallets / bootstrap');
    END IF;
    SELECT count(*) INTO n FROM public.wallets
    WHERE paper_mode = false AND encrypted_private_key IS NOT NULL;
    PERFORM pg_temp._info('6.data', 'live wallets with signing key', n || ' wallet(s)');
  END IF;

  IF pg_temp._table_exists('strategy_settings') THEN
    SELECT count(*) INTO n FROM public.strategy_settings WHERE engine_running = true;
    PERFORM pg_temp._info('6.data', 'engines running', n || ' wallet(s) with engine_running=true');
  END IF;

  -- ── 7) REALTIME (optional) ───────────────────────────────────────────────
  BEGIN
    SELECT count(*) INTO n
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
      AND tablename IN ('wallets', 'orders', 'trades', 'positions');
    IF n >= 2 THEN
      PERFORM pg_temp._ok('7.realtime', 'supabase_realtime core tables', true, n || ' of wallets/orders/trades/positions published');
    ELSE
      PERFORM pg_temp._warn('7.realtime', 'supabase_realtime core tables', 'only ' || n || ' published — UI may need polling');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp._warn('7.realtime', 'publication check', SQLERRM);
  END;

  -- ── 8) SUMMARY COUNTS ────────────────────────────────────────────────────
  PERFORM pg_temp._info(
    '8.summary',
    'generated_at',
    to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') || ' UTC'
  );
END $$;

-- =============================================================================
-- REPORT (this is what you read)
-- =============================================================================

SELECT
  status,
  section,
  check_id,
  detail
FROM _polyboot_check
ORDER BY
  CASE status WHEN 'FAIL' THEN 0 WHEN 'WARN' THEN 1 WHEN 'PASS' THEN 2 ELSE 3 END,
  section,
  check_id;

-- One-line summary
SELECT
  count(*) FILTER (WHERE status = 'PASS') AS pass_count,
  count(*) FILTER (WHERE status = 'FAIL') AS fail_count,
  count(*) FILTER (WHERE status = 'WARN') AS warn_count,
  count(*) FILTER (WHERE status = 'INFO') AS info_count,
  CASE
    WHEN count(*) FILTER (WHERE status = 'FAIL') = 0 THEN 'ALL CRITICAL CHECKS PASSED'
    ELSE 'HAS FAILURES — fix FAIL rows above first'
  END AS verdict
FROM _polyboot_check;

-- =============================================================================
-- OPTIONAL REPAIR (commented out — uncomment and re-run ONLY if FAIL on grants)
-- =============================================================================
/*
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT (
  id, user_id, label, address, balance, pnl_24h, role, api_status, country,
  created_at, updated_at, paper_mode, network, status,
  balance_usdc, balance_yes, balance_no, source, rewards_usdc
) ON public.wallets TO authenticated;
REVOKE SELECT (encrypted_private_key) ON public.wallets FROM authenticated, anon;
GRANT EXECUTE ON FUNCTION public.ensure_my_paper_wallets() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated;
*/

-- Optional live columns:
/*
ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS funder_address text;
ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS signature_type smallint;
*/
