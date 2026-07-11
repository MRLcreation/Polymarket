
-- 1. Build mapping of duplicate -> kept (oldest) paper wallet per (user_id, label)
CREATE TEMP TABLE _paper_dedupe AS
WITH ranked AS (
  SELECT id, user_id, label,
         FIRST_VALUE(id) OVER (PARTITION BY user_id, label ORDER BY created_at ASC, id ASC) AS keep_id
  FROM public.wallets
  WHERE paper_mode = true
)
SELECT id AS dup_id, keep_id
FROM ranked
WHERE id <> keep_id;

-- 2. Reassign children to the kept wallet
UPDATE public.orders o SET wallet_id = d.keep_id
  FROM _paper_dedupe d WHERE o.wallet_id = d.dup_id;
UPDATE public.trades t SET wallet_id = d.keep_id
  FROM _paper_dedupe d WHERE t.wallet_id = d.dup_id;
UPDATE public.positions p SET wallet_id = d.keep_id
  FROM _paper_dedupe d WHERE p.wallet_id = d.dup_id;
UPDATE public.rewards r SET wallet_id = d.keep_id
  FROM _paper_dedupe d WHERE r.wallet_id = d.dup_id;
UPDATE public.risk_events r SET wallet_id = d.keep_id
  FROM _paper_dedupe d WHERE r.wallet_id = d.dup_id;
UPDATE public.wallet_activity a SET wallet_id = d.keep_id
  FROM _paper_dedupe d WHERE a.wallet_id = d.dup_id;
UPDATE public.wallet_transactions w SET wallet_id = d.keep_id
  FROM _paper_dedupe d WHERE w.wallet_id = d.dup_id;

-- 3. Delete duplicate strategy_settings (keep the one tied to the kept wallet)
DELETE FROM public.strategy_settings s
USING _paper_dedupe d
WHERE s.wallet_id = d.dup_id;

-- 4. Delete the duplicate wallets
DELETE FROM public.wallets w
USING _paper_dedupe d
WHERE w.id = d.dup_id;

-- 5. Prevent future duplicates
CREATE UNIQUE INDEX IF NOT EXISTS wallets_paper_user_label_unique
  ON public.wallets (user_id, label)
  WHERE paper_mode = true;
