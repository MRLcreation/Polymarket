-- Enable RLS on realtime.messages and restrict subscriptions to authenticated users.
-- All channels in this app use postgres_changes, which additionally filters row
-- payloads through each table's own RLS, so authenticated users only receive
-- rows they are allowed to SELECT.
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can receive realtime messages" ON realtime.messages;
CREATE POLICY "Authenticated users can receive realtime messages"
  ON realtime.messages
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Authenticated users can subscribe to realtime" ON realtime.messages;
CREATE POLICY "Authenticated users can subscribe to realtime"
  ON realtime.messages
  FOR INSERT
  TO authenticated
  WITH CHECK (true);