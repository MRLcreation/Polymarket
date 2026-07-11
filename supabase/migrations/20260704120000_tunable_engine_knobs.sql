-- Tunable engine knobs: let each wallet's strategy_settings override the volume
-- engine's capital-recycling parameters from the UI (all nullable → the engine
-- falls back to its built-in defaults when unset).
alter table public.strategy_settings
  add column if not exists deploy_fraction  numeric,  -- 0.10–0.95: max fraction of wallet deployed (keeps the rest as recyclable cash)
  add column if not exists markets_per_tick  integer,  -- 1–20: markets quoted per wallet per tick
  add column if not exists entry_fill_secs   integer,  -- seconds before a resting entry BUY is filled
  add column if not exists close_after_secs  integer;  -- seconds before a resting exit SELL is force-closed

comment on column public.strategy_settings.deploy_fraction  is 'Max fraction (0.10–0.95) of wallet capital deployed; the remainder stays liquid for recycling.';
comment on column public.strategy_settings.markets_per_tick is 'Markets quoted per wallet per tick (1–20). Higher = more volume, more DB load.';
comment on column public.strategy_settings.entry_fill_secs  is 'Seconds before a resting entry BUY is force-filled (shorter = faster cycles).';
comment on column public.strategy_settings.close_after_secs is 'Seconds before a resting exit SELL is force-closed to recycle capital.';
