
-- =========================================================
-- ROLES & PROFILES
-- =========================================================
create type public.app_role as enum ('admin', 'trader', 'viewer');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
grant select, insert, update on public.profiles to authenticated;
grant all on public.profiles to service_role;
alter table public.profiles enable row level security;
create policy "Profiles are viewable by authenticated users"
  on public.profiles for select to authenticated using (true);
create policy "Users can update their own profile"
  on public.profiles for update to authenticated using (auth.uid() = id);
create policy "Users can insert their own profile"
  on public.profiles for insert to authenticated with check (auth.uid() = id);

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.app_role not null,
  created_at timestamptz not null default now(),
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;
create policy "Users can view their own roles"
  on public.user_roles for select to authenticated using (auth.uid() = user_id);

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.user_roles where user_id = _user_id and role = _role
  )
$$;

-- Auto-create profile + default trader role on signup
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email,'@',1)));
  insert into public.user_roles (user_id, role) values (new.id, 'trader');
  return new;
end;
$$;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- =========================================================
-- WALLETS
-- =========================================================
create type public.wallet_role as enum ('Maker', 'Taker', 'Cold');
create type public.api_status as enum ('Healthy', 'Degraded', 'Offline');

create table public.wallets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null,
  address text not null,
  balance numeric(20,4) not null default 0,
  pnl_24h numeric(20,4) not null default 0,
  role public.wallet_role not null default 'Maker',
  api_status public.api_status not null default 'Healthy',
  country text,
  vps text, proxy text, rpc text, prng_seed text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
grant select, insert, update, delete on public.wallets to authenticated;
grant all on public.wallets to service_role;
alter table public.wallets enable row level security;
create policy "Users manage own wallets"
  on public.wallets for all to authenticated
  using (auth.uid() = user_id or public.has_role(auth.uid(),'admin'))
  with check (auth.uid() = user_id or public.has_role(auth.uid(),'admin'));

-- =========================================================
-- MARKETS (shared across users)
-- =========================================================
create type public.market_status as enum ('Active','Paused','Cooldown');
create type public.strategy_mode as enum ('Delta Neutral','Directional','Passive');

create table public.markets (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  midpoint numeric(8,4) not null,
  spread numeric(8,5) not null,
  reward_score int not null default 0,
  strategy public.strategy_mode not null default 'Delta Neutral',
  status public.market_status not null default 'Active',
  volume_24h numeric(20,2) not null default 0,
  rewards_max_spread numeric(8,5) not null default 0.03,
  rewards_min_size numeric(20,2) not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
grant select on public.markets to authenticated;
grant all on public.markets to service_role;
alter table public.markets enable row level security;
create policy "Markets readable by all authenticated"
  on public.markets for select to authenticated using (true);
create policy "Admins manage markets"
  on public.markets for all to authenticated
  using (public.has_role(auth.uid(),'admin'))
  with check (public.has_role(auth.uid(),'admin'));

-- =========================================================
-- POSITIONS / ORDERS / TRADES
-- =========================================================
create type public.order_side as enum ('BUY','SELL');
create type public.order_status as enum ('Open','Filled','Cancelled','PartiallyFilled');

create table public.positions (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.wallets(id) on delete cascade,
  market_id uuid not null references public.markets(id) on delete cascade,
  side public.order_side not null,
  quantity numeric(20,4) not null default 0,
  avg_price numeric(8,4) not null default 0,
  updated_at timestamptz not null default now()
);
grant select, insert, update, delete on public.positions to authenticated;
grant all on public.positions to service_role;
alter table public.positions enable row level security;
create policy "Users manage positions in their wallets"
  on public.positions for all to authenticated
  using (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))))
  with check (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))));

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.wallets(id) on delete cascade,
  market_id uuid not null references public.markets(id) on delete cascade,
  side public.order_side not null,
  price numeric(8,4) not null,
  size numeric(20,4) not null,
  filled numeric(20,4) not null default 0,
  status public.order_status not null default 'Open',
  external_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
grant select, insert, update, delete on public.orders to authenticated;
grant all on public.orders to service_role;
alter table public.orders enable row level security;
create policy "Users manage orders in their wallets"
  on public.orders for all to authenticated
  using (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))))
  with check (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))));

create table public.trades (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders(id) on delete set null,
  wallet_id uuid not null references public.wallets(id) on delete cascade,
  market_id uuid not null references public.markets(id) on delete cascade,
  side public.order_side not null,
  price numeric(8,4) not null,
  size numeric(20,4) not null,
  pnl numeric(20,4) not null default 0,
  executed_at timestamptz not null default now()
);
grant select, insert, update, delete on public.trades to authenticated;
grant all on public.trades to service_role;
alter table public.trades enable row level security;
create policy "Users view trades in their wallets"
  on public.trades for all to authenticated
  using (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))))
  with check (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))));

-- =========================================================
-- REWARDS
-- =========================================================
create table public.rewards (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.wallets(id) on delete cascade,
  market_id uuid not null references public.markets(id) on delete cascade,
  spread_score numeric(6,4) not null,
  size_score numeric(6,4) not null,
  mid_score numeric(6,4) not null,
  inv_score numeric(6,4) not null,
  lambda numeric(6,4) not null default 1,
  total numeric(20,4) not null,
  computed_at timestamptz not null default now()
);
grant select, insert, update, delete on public.rewards to authenticated;
grant all on public.rewards to service_role;
alter table public.rewards enable row level security;
create policy "Users view rewards in their wallets"
  on public.rewards for all to authenticated
  using (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))))
  with check (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))));

-- =========================================================
-- RISK EVENTS
-- =========================================================
create type public.risk_severity as enum ('low','medium','high','critical');
create type public.risk_type as enum ('daily_loss','exposure','inventory_drift','latency','connection','toxic_flow');

create table public.risk_events (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid references public.wallets(id) on delete cascade,
  type public.risk_type not null,
  severity public.risk_severity not null,
  message text not null,
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);
grant select, insert, update, delete on public.risk_events to authenticated;
grant all on public.risk_events to service_role;
alter table public.risk_events enable row level security;
create policy "Users view risk events for their wallets"
  on public.risk_events for all to authenticated
  using (wallet_id is null or exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))))
  with check (wallet_id is null or exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))));

-- =========================================================
-- SYSTEM LOGS
-- =========================================================
create type public.log_level as enum ('debug','info','warn','error');

create table public.system_logs (
  id uuid primary key default gen_random_uuid(),
  level public.log_level not null default 'info',
  component text not null,
  message text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
grant select on public.system_logs to authenticated;
grant all on public.system_logs to service_role;
alter table public.system_logs enable row level security;
create policy "Logs readable by all authenticated"
  on public.system_logs for select to authenticated using (true);
create policy "Admins manage logs"
  on public.system_logs for all to authenticated
  using (public.has_role(auth.uid(),'admin'))
  with check (public.has_role(auth.uid(),'admin'));

-- =========================================================
-- STRATEGY SETTINGS (per wallet)
-- =========================================================
create type public.engine_mode as enum ('delta_neutral','directional');

create table public.strategy_settings (
  wallet_id uuid primary key references public.wallets(id) on delete cascade,
  mode public.engine_mode not null default 'delta_neutral',
  extreme_odds_override boolean not null default true,
  lambda_dir numeric(6,4) not null default 1.5,
  daily_loss_limit numeric(20,2) not null default 50000,
  exposure_limit numeric(20,2) not null default 5000,
  order_cap int not null default 200,
  engine_running boolean not null default true,
  updated_at timestamptz not null default now()
);
grant select, insert, update, delete on public.strategy_settings to authenticated;
grant all on public.strategy_settings to service_role;
alter table public.strategy_settings enable row level security;
create policy "Users manage strategy settings for their wallets"
  on public.strategy_settings for all to authenticated
  using (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))))
  with check (exists (select 1 from public.wallets w where w.id = wallet_id and (w.user_id = auth.uid() or public.has_role(auth.uid(),'admin'))));

-- =========================================================
-- updated_at trigger
-- =========================================================
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end; $$;

create trigger _ua_profiles before update on public.profiles for each row execute function public.set_updated_at();
create trigger _ua_wallets before update on public.wallets for each row execute function public.set_updated_at();
create trigger _ua_markets before update on public.markets for each row execute function public.set_updated_at();
create trigger _ua_orders before update on public.orders for each row execute function public.set_updated_at();
create trigger _ua_strategy before update on public.strategy_settings for each row execute function public.set_updated_at();

-- =========================================================
-- REALTIME
-- =========================================================
alter publication supabase_realtime add table public.markets;
alter publication supabase_realtime add table public.orders;
alter publication supabase_realtime add table public.trades;
alter publication supabase_realtime add table public.rewards;
alter publication supabase_realtime add table public.risk_events;
alter publication supabase_realtime add table public.wallets;
