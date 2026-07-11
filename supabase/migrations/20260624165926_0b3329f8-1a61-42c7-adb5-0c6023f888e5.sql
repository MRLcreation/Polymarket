
CREATE TABLE public.siwe_nonces (
  nonce TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  consumed_at TIMESTAMPTZ
);
GRANT ALL ON public.siwe_nonces TO service_role;
ALTER TABLE public.siwe_nonces ENABLE ROW LEVEL SECURITY;
-- No policies: only accessible via service_role from server functions.

CREATE INDEX siwe_nonces_issued_at_idx ON public.siwe_nonces (issued_at);
