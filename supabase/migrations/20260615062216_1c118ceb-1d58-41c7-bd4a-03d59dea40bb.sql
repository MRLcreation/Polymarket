
-- Drop the permissive SELECT policy on realtime.messages.
-- The app uses postgres_changes only; row delivery is gated by each table's RLS.
-- With no SELECT policy, broadcast/presence subscriptions are denied to authenticated users.
DROP POLICY IF EXISTS "Authenticated users can receive realtime messages" ON realtime.messages;
