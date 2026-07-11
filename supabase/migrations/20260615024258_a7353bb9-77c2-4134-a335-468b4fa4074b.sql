CREATE TABLE public.external_fills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  market_id text NOT NULL,
  market_question text,
  outcome text NOT NULL CHECK (outcome IN ('YES','NO')),
  side text NOT NULL CHECK (side IN ('BUY','SELL')),
  price numeric NOT NULL,
  size numeric NOT NULL,
  fee numeric NOT NULL DEFAULT 0,
  tx_hash text,
  filled_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.external_fills TO authenticated;
GRANT ALL ON public.external_fills TO service_role;

ALTER TABLE public.external_fills ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own external fills"
ON public.external_fills FOR SELECT TO authenticated
USING (auth.uid() = user_id);

CREATE INDEX idx_external_fills_wallet ON public.external_fills(wallet_id, filled_at DESC);
CREATE INDEX idx_external_fills_user ON public.external_fills(user_id, filled_at DESC);
CREATE INDEX idx_external_fills_tx ON public.external_fills(tx_hash) WHERE tx_hash IS NOT NULL;

ALTER PUBLICATION supabase_realtime ADD TABLE public.external_fills;