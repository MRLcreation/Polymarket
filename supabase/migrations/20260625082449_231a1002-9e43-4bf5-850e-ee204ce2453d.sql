DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'siwe_nonces'
      AND policyname = 'Backend service manages SIWE nonces'
  ) THEN
    CREATE POLICY "Backend service manages SIWE nonces"
    ON public.siwe_nonces
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);
  END IF;
END $$;