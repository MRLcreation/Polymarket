
-- 1) Tighten avatars SELECT policy: owner-only reads
DROP POLICY IF EXISTS "Avatars are publicly readable" ON storage.objects;

CREATE POLICY "Users read own avatar"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = (auth.uid())::text
);

-- 2) Add ownership-scoped INSERT policy on public.trades
CREATE POLICY "Owners insert trades"
ON public.trades
FOR INSERT
TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM public.wallets w
    WHERE w.id = trades.wallet_id
      AND w.user_id = auth.uid()
  )
);
