CREATE TABLE public.worker_heartbeats (
  wallet_id uuid PRIMARY KEY REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  last_seen timestamptz NOT NULL DEFAULT now(),
  version text,
  host text,
  orders_placed_1h integer NOT NULL DEFAULT 0,
  fills_1h integer NOT NULL DEFAULT 0,
  errors_1h integer NOT NULL DEFAULT 0,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.worker_heartbeats TO authenticated;
GRANT ALL ON public.worker_heartbeats TO service_role;

ALTER TABLE public.worker_heartbeats ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own worker heartbeats"
  ON public.worker_heartbeats FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE TRIGGER _ua_worker_heartbeats
  BEFORE UPDATE ON public.worker_heartbeats
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER PUBLICATION supabase_realtime ADD TABLE public.worker_heartbeats;