-- Repair: ignore if already published (safe to run anytime)
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;
EXCEPTION WHEN duplicate_object THEN NULL; WHEN SQLSTATE '42710' THEN NULL;
END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_transactions;
EXCEPTION WHEN duplicate_object THEN NULL; WHEN SQLSTATE '42710' THEN NULL;
END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_activity;
EXCEPTION WHEN duplicate_object THEN NULL; WHEN SQLSTATE '42710' THEN NULL;
END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
EXCEPTION WHEN duplicate_object THEN NULL; WHEN SQLSTATE '42710' THEN NULL;
END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.trades;
EXCEPTION WHEN duplicate_object THEN NULL; WHEN SQLSTATE '42710' THEN NULL;
END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.positions;
EXCEPTION WHEN duplicate_object THEN NULL; WHEN SQLSTATE '42710' THEN NULL;
END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.rewards;
EXCEPTION WHEN duplicate_object THEN NULL; WHEN SQLSTATE '42710' THEN NULL;
END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.strategy_settings;
EXCEPTION WHEN duplicate_object THEN NULL; WHEN SQLSTATE '42710' THEN NULL;
END $$;
SELECT 'repair publications done' AS status;