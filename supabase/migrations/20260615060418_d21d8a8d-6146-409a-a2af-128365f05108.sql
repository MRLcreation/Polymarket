
-- Copy-trading: targets the user wants to mirror, and a queue the worker drains.
CREATE TABLE public.copy_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  address text NOT NULL,
  label text,
  enabled boolean NOT NULL DEFAULT true,
  last_polled_at timestamptz,
  last_tx_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, address)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copy_targets TO authenticated;
GRANT ALL ON public.copy_targets TO service_role;
ALTER TABLE public.copy_targets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own copy targets" ON public.copy_targets
  FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE TRIGGER trg_copy_targets_updated_at BEFORE UPDATE ON public.copy_targets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TYPE public.copy_queue_status AS ENUM ('pending','claimed','done','failed','cancelled');

CREATE TABLE public.copy_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_id uuid REFERENCES public.copy_targets(id) ON DELETE SET NULL,
  source_address text NOT NULL,
  source_tx text,
  market_question text,
  market_slug text,
  asset_id text,
  side text NOT NULL,
  size numeric NOT NULL,
  price numeric,
  source_ts timestamptz,
  status public.copy_queue_status NOT NULL DEFAULT 'pending',
  claimed_by text,
  claimed_at timestamptz,
  completed_at timestamptz,
  error text,
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, source_tx, side)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copy_queue TO authenticated;
GRANT ALL ON public.copy_queue TO service_role;
ALTER TABLE public.copy_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own copy queue" ON public.copy_queue
  FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE TRIGGER trg_copy_queue_updated_at BEFORE UPDATE ON public.copy_queue
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_copy_queue_status ON public.copy_queue(status, created_at DESC);
CREATE INDEX idx_copy_queue_user ON public.copy_queue(user_id, created_at DESC);

ALTER PUBLICATION supabase_realtime ADD TABLE public.copy_targets;
ALTER PUBLICATION supabase_realtime ADD TABLE public.copy_queue;
