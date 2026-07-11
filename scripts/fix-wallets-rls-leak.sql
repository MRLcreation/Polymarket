-- =============================================================================
-- PolyBoot — fix wallets SELECT RLS leak (every signed-in user can currently
-- read every OTHER user's wallet rows: id, label, address, balance_usdc, ...)
-- =============================================================================
-- Run in: Supabase Dashboard -> SQL Editor -> New query -> Run
-- Safe: only touches policies on public.wallets, no data changes.
--
-- Root cause: migrations/20260615061606_*.sql created
--   "Owners or admins read wallets" (auth.uid() = user_id OR has_role admin)
-- and migrations/20260624135914_*.sql was meant to replace it with the
--   stricter "Owners read wallets" (auth.uid() = user_id) — but the live
-- project's deployed policies (this app applies SQL by hand via the SQL
-- Editor / scripts/POLYBOOT_ONE_SCRIPT.sql, not automatic migration runs)
-- never picked up that change, so wallets.SELECT is effectively unrestricted
-- for every authenticated user.
--
-- Verify the leak yourself first (as any two different signed-in users, or
-- via node scripts/check-database-all.mjs), then run this.
-- =============================================================================

ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;

-- Drop every historical SELECT policy name this table has ever had, so no
-- stale permissive policy survives alongside the strict one (Postgres ORs
-- all permissive policies together for the same command).
DROP POLICY IF EXISTS "Users manage own wallets" ON public.wallets;
DROP POLICY IF EXISTS "Owners or admins read wallets" ON public.wallets;
DROP POLICY IF EXISTS "Owners read wallets" ON public.wallets;

CREATE POLICY "Owners read wallets" ON public.wallets
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

-- Re-assert the matching write policies too (idempotent — same definitions
-- migrations/20260624135914_*.sql already intends).
DROP POLICY IF EXISTS "Owners or admins update wallets" ON public.wallets;
DROP POLICY IF EXISTS "Owners update wallets" ON public.wallets;
CREATE POLICY "Owners update wallets" ON public.wallets
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins delete wallets" ON public.wallets;
DROP POLICY IF EXISTS "Owners delete wallets" ON public.wallets;
CREATE POLICY "Owners delete wallets" ON public.wallets
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins insert wallets" ON public.wallets;
DROP POLICY IF EXISTS "Owners insert wallets" ON public.wallets;
CREATE POLICY "Owners insert wallets" ON public.wallets
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

-- After running, re-verify with:
--   node scripts/check-database-all.mjs
-- and confirm a second test user can no longer see another user's wallets.
