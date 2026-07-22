-- Post-fill markout telemetry — the measurement layer under every risk knob.
--
-- One row per fill, written at fill time with the token's midpoint and the
-- market context (spread, sigma, book). Later ticks resample the mid at fixed
-- horizons (30s / 120s / 300s) and store the SIGNED markout:
--     negative ⇒ picked off (toxic fill),  positive ⇒ favourable.
-- Averaged, mean(markout) is the bot's realized adverse selection; sliced by
-- context it says WHICH fills to stop taking. See src/lib/markout.ts.
--
-- Service-role-only, same posture as tick_leases: this is engine telemetry, not
-- user data. Analysis runs via the service role / SQL console, never the client.

create table if not exists public.fill_markouts (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  fill_ts       timestamptz not null default now(),

  wallet_id     uuid not null,
  market_id     uuid not null,
  token_id      text not null,
  outcome       text not null,              -- 'YES' | 'NO'
  side          text not null,              -- 'BUY' | 'SELL'
  paper         boolean not null default true,

  fill_price    numeric not null,
  fill_size     numeric not null,
  mid_at_fill   numeric not null,           -- reference midpoint at the fill

  -- context snapshot, for learning which CONDITIONS are toxic
  spread_at_fill numeric,
  sigma_at_fill  numeric,
  bid_at_fill    numeric,
  ask_at_fill    numeric,

  -- flow features at fill time (sweep-vs-trend, src/lib/sweep-vs-trend.ts).
  -- Logged in SHADOW MODE: they do not yet drive any decision. Calibrate them
  -- against markout_h* before letting them change hedge behaviour.
  flow_persistence     numeric,   -- signed aggression imbalance −1..1
  flow_acceleration    numeric,   -- recent/earlier volume, >1 accelerating
  flow_drift           numeric,   -- price displacement over the window
  adverse_trend_score  numeric,   -- provisional 0..1 "flow against this fill"

  -- horizon resamples, filled in on later ticks (nullable until due)
  mid_h1        numeric, markout_h1 numeric,   -- +30s
  mid_h2        numeric, markout_h2 numeric,   -- +120s
  mid_h3        numeric, markout_h3 numeric,   -- +300s

  done          boolean not null default false
);

-- The sampler only ever queries pending rows ordered by fill time.
create index if not exists fill_markouts_pending_idx
  on public.fill_markouts (fill_ts)
  where done = false;

-- Analysis queries slice by market over time.
create index if not exists fill_markouts_market_idx
  on public.fill_markouts (market_id, fill_ts);

alter table public.fill_markouts enable row level security;
-- No RLS policies on purpose: only the service role (which bypasses RLS) writes
-- or reads markouts. Clients have no business touching engine telemetry.
