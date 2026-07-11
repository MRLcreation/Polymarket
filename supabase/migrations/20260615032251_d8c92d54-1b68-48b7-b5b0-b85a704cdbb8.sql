-- 1) Realtime: remove the permissive INSERT (broadcast/presence) policy.
-- The app uses only postgres_changes subscriptions; INSERT into realtime.messages
-- is what authorises broadcast/presence sends, which we don't use. Dropping the
-- policy denies broadcast/presence by default while postgres_changes delivery
-- (governed by SELECT + each table's own RLS) continues to work.
DROP POLICY IF EXISTS "Authenticated users can subscribe to realtime" ON realtime.messages;

-- 2) user_roles: explicit admin-only write policies (defense-in-depth).
DROP POLICY IF EXISTS "Only admins can insert roles" ON public.user_roles;
CREATE POLICY "Only admins can insert roles"
  ON public.user_roles FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Only admins can update roles" ON public.user_roles;
CREATE POLICY "Only admins can update roles"
  ON public.user_roles FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Only admins can delete roles" ON public.user_roles;
CREATE POLICY "Only admins can delete roles"
  ON public.user_roles FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role));

-- 3) wallet_activity: explicit admin-only writes. The log_wallet_change trigger
-- is SECURITY DEFINER and continues to insert audit rows regardless of RLS.
DROP POLICY IF EXISTS "Only admins can insert activity" ON public.wallet_activity;
CREATE POLICY "Only admins can insert activity"
  ON public.wallet_activity FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Only admins can update activity" ON public.wallet_activity;
CREATE POLICY "Only admins can update activity"
  ON public.wallet_activity FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Only admins can delete activity" ON public.wallet_activity;
CREATE POLICY "Only admins can delete activity"
  ON public.wallet_activity FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role));