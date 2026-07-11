-- Dedupe strategy_settings (keep newest per wallet) and add a unique constraint
DELETE FROM public.strategy_settings s
USING public.strategy_settings s2
WHERE s.wallet_id = s2.wallet_id
  AND s.ctid < s2.ctid;

ALTER TABLE public.strategy_settings
  DROP CONSTRAINT IF EXISTS strategy_settings_wallet_id_key;
ALTER TABLE public.strategy_settings
  ADD CONSTRAINT strategy_settings_wallet_id_key UNIQUE (wallet_id);

-- Force all paper wallets to delta_neutral
UPDATE public.strategy_settings ss
SET mode = 'delta_neutral'::engine_mode, updated_at = now()
FROM public.wallets w
WHERE ss.wallet_id = w.id AND w.paper_mode = true;