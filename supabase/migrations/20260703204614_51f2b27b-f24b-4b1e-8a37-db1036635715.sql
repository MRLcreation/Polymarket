ALTER TABLE public.strategy_settings
  ADD COLUMN IF NOT EXISTS entry_fill_secs   integer DEFAULT 30,
  ADD COLUMN IF NOT EXISTS close_after_secs  integer DEFAULT 15,
  ADD COLUMN IF NOT EXISTS markets_per_tick  integer DEFAULT 5,
  ADD COLUMN IF NOT EXISTS deploy_fraction   numeric DEFAULT 0.65;