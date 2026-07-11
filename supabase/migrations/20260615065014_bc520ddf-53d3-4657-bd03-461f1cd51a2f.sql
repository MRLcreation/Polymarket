CREATE POLICY "Owners insert rewards" ON public.rewards
FOR INSERT TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM public.wallets w
    WHERE w.id = rewards.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'::app_role))
  )
);