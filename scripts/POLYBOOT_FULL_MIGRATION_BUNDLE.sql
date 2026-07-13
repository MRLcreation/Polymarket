-- FULL BUNDLE 2026-07-13T05:27:32.390Z files=100

-- ========== 20260615015306_4b0baa5b-cb56-4e1a-8612-cea0f2a3e781.sql ==========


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

-- ========== 20260615015331_4b90e61a-fb77-488a-b5d7-aee047af3300.sql ==========


create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at = now(); return new; end; $$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.has_role(uuid, public.app_role) from public, anon;

-- ========== 20260615015352_3fd635e7-f364-4b58-ab14-4e5e5aae6657.sql ==========

revoke execute on function public.has_role(uuid, public.app_role) from authenticated;

-- ========== 20260615015417_69a64f2f-574c-4cdc-8982-af3be07a12d5.sql ==========

grant execute on function public.has_role(uuid, public.app_role) to authenticated;

-- ========== 20260615020344_91be8b5e-7c7b-4725-90a1-c0af6b3fdcb7.sql ==========


-- Paper-mode flags ---------------------------------------------------
alter table public.wallets  add column if not exists paper_mode boolean not null default true;
alter table public.orders   add column if not exists paper boolean not null default true;
alter table public.trades   add column if not exists paper boolean not null default true;
alter table public.rewards  add column if not exists paper boolean not null default true;

-- Realtime additions --------------------------------------------------
do $$
begin
  begin alter publication supabase_realtime add table public.wallets; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.positions; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.strategy_settings; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.system_logs; exception when duplicate_object then null; end;
end$$;

alter table public.wallets replica identity full;
alter table public.positions replica identity full;
alter table public.strategy_settings replica identity full;

-- Starter-wallet seed -------------------------------------------------
create or replace function public.seed_paper_wallets(_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  w_count int;
  w_id uuid;
  starter jsonb[] := array[
    '{"label":"Prime Maker","address":"0x7Aa10000000000000000000000000000000091Bd","role":"Maker","balance":500000}'::jsonb,
    '{"label":"Edge Liquidity","address":"0x12F00000000000000000000000000000000044Ac","role":"Maker","balance":250000}'::jsonb,
    '{"label":"Directional Alpha","address":"0x9Cd000000000000000000000000000000002Ef0","role":"Taker","balance":100000}'::jsonb
  ];
  spec jsonb;
begin
  select count(*) into w_count from public.wallets where user_id = _user_id;
  if w_count > 0 then return; end if;

  foreach spec in array starter loop
    insert into public.wallets (user_id, label, address, role, balance, paper_mode, api_status)
    values (_user_id, spec->>'label', spec->>'address', (spec->>'role')::wallet_role,
            (spec->>'balance')::numeric, true, 'Healthy')
    returning id into w_id;
    insert into public.strategy_settings (wallet_id, mode)
    values (w_id, case when spec->>'label' = 'Directional Alpha' then 'directional'::engine_mode
                       else 'delta_neutral'::engine_mode end);
  end loop;
end$$;

grant execute on function public.seed_paper_wallets(uuid) to authenticated;

-- Extend new-user trigger to seed wallets ----------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email,'@',1)));
  insert into public.user_roles (user_id, role) values (new.id, 'trader');
  perform public.seed_paper_wallets(new.id);
  return new;
end$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ========== 20260615020412_dc62e682-5855-43f8-89f0-89d26af5ebcc.sql ==========


revoke execute on function public.seed_paper_wallets(uuid) from public, authenticated, anon;
grant execute on function public.seed_paper_wallets(uuid) to service_role;

create or replace function public.ensure_my_paper_wallets()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  perform public.seed_paper_wallets(auth.uid());
end$$;

revoke execute on function public.ensure_my_paper_wallets() from public, anon;
grant execute on function public.ensure_my_paper_wallets() to authenticated;

-- ========== 20260615022325_653531ba-2219-487f-8e62-ca8046576bb5.sql ==========


DROP POLICY IF EXISTS "Profiles are viewable by authenticated users" ON public.profiles;
CREATE POLICY "Users view own profile" ON public.profiles
  FOR SELECT TO authenticated
  USING (auth.uid() = id OR public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Users view risk events for their wallets" ON public.risk_events;
CREATE POLICY "Users view risk events for their wallets" ON public.risk_events
  FOR ALL TO authenticated
  USING (
    (wallet_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR EXISTS (SELECT 1 FROM public.wallets w
               WHERE w.id = risk_events.wallet_id
                 AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin')))
  )
  WITH CHECK (
    (wallet_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR EXISTS (SELECT 1 FROM public.wallets w
               WHERE w.id = risk_events.wallet_id
                 AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin')))
  );

CREATE OR REPLACE FUNCTION public.protect_wallet_sensitive_fields()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.has_role(auth.uid(), 'admin') THEN RETURN NEW; END IF;
  NEW.rpc := OLD.rpc; NEW.vps := OLD.vps;
  NEW.proxy := OLD.proxy; NEW.prng_seed := OLD.prng_seed;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_protect_wallet_fields ON public.wallets;
CREATE TRIGGER trg_protect_wallet_fields BEFORE UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_sensitive_fields();

CREATE OR REPLACE FUNCTION public.protect_wallet_sensitive_fields_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.has_role(auth.uid(), 'admin') THEN RETURN NEW; END IF;
  NEW.rpc := NULL; NEW.vps := NULL; NEW.proxy := NULL; NEW.prng_seed := NULL;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_protect_wallet_fields_insert ON public.wallets;
CREATE TRIGGER trg_protect_wallet_fields_insert BEFORE INSERT ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_sensitive_fields_insert();

REVOKE EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields_insert() FROM PUBLIC, anon, authenticated;

-- ========== 20260615022403_e5384d03-37c0-4113-98f7-8e64a83c277b.sql ==========

REVOKE EXECUTE ON FUNCTION public.ensure_my_paper_wallets() FROM PUBLIC, anon, authenticated;

-- ========== 20260615022423_d75d98e9-04c9-4b4c-a9a4-4849fd0481d9.sql ==========

REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon, authenticated;

-- ========== 20260615023654_408135e5-465f-4b47-9e85-4bedb2161683.sql ==========

GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated;

-- ========== 20260615024258_a7353bb9-77c2-4134-a335-468b4fa4074b.sql ==========

CREATE TABLE public.external_fills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  market_id text NOT NULL,
  market_question text,
  outcome text NOT NULL CHECK (outcome IN ('YES','NO')),
  side text NOT NULL CHECK (side IN ('BUY','SELL')),
  price numeric NOT NULL,
  size numeric NOT NULL,
  fee numeric NOT NULL DEFAULT 0,
  tx_hash text,
  filled_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.external_fills TO authenticated;
GRANT ALL ON public.external_fills TO service_role;

ALTER TABLE public.external_fills ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own external fills"
ON public.external_fills FOR SELECT TO authenticated
USING (auth.uid() = user_id);

CREATE INDEX idx_external_fills_wallet ON public.external_fills(wallet_id, filled_at DESC);
CREATE INDEX idx_external_fills_user ON public.external_fills(user_id, filled_at DESC);
CREATE INDEX idx_external_fills_tx ON public.external_fills(tx_hash) WHERE tx_hash IS NOT NULL;

ALTER PUBLICATION supabase_realtime ADD TABLE public.external_fills;

-- ========== 20260615030126_ab3b9983-cb63-41c4-aae8-ea157eabfb12.sql ==========


-- 1. Extend wallets
ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS network text NOT NULL DEFAULT 'polygon',
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS balance_usdc numeric(20,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS balance_yes numeric(20,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS balance_no numeric(20,4) NOT NULL DEFAULT 0;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallets_status_check') THEN
    ALTER TABLE public.wallets ADD CONSTRAINT wallets_status_check
      CHECK (status IN ('active','frozen','disabled'));
  END IF;
END $$;

-- Protect status: only admins may change it
CREATE OR REPLACE FUNCTION public.protect_wallet_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT public.has_role(auth.uid(),'admin') THEN
    NEW.status := OLD.status;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS _protect_status ON public.wallets;
CREATE TRIGGER _protect_status BEFORE UPDATE ON public.wallets
FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_status();

-- 2. wallet_transactions
CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('deposit','withdraw','trade','reward','fee')),
  amount numeric(20,6) NOT NULL,
  token text NOT NULL DEFAULT 'USDC',
  tx_hash text,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending','confirmed','failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_tx_wallet_idx ON public.wallet_transactions(wallet_id, created_at DESC);

GRANT SELECT, INSERT ON public.wallet_transactions TO authenticated;
GRANT ALL ON public.wallet_transactions TO service_role;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owners or admins read tx" ON public.wallet_transactions FOR SELECT
  TO authenticated USING (auth.uid() = user_id OR public.has_role(auth.uid(),'admin'));
CREATE POLICY "Owners insert own tx" ON public.wallet_transactions FOR INSERT
  TO authenticated WITH CHECK (auth.uid() = user_id);

-- 3. wallet_balances
CREATE TABLE IF NOT EXISTS public.wallet_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token text NOT NULL,
  balance numeric(20,6) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wallet_id, token)
);

GRANT SELECT, INSERT, UPDATE ON public.wallet_balances TO authenticated;
GRANT ALL ON public.wallet_balances TO service_role;
ALTER TABLE public.wallet_balances ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owners or admins read balances" ON public.wallet_balances FOR SELECT
  TO authenticated USING (auth.uid() = user_id OR public.has_role(auth.uid(),'admin'));
CREATE POLICY "Owners write own balances" ON public.wallet_balances FOR ALL
  TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP TRIGGER IF EXISTS _ua_wallet_balances ON public.wallet_balances;
CREATE TRIGGER _ua_wallet_balances BEFORE UPDATE ON public.wallet_balances
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. wallet_activity (audit log; no client INSERTs)
CREATE TABLE IF NOT EXISTS public.wallet_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id),
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_activity_wallet_idx ON public.wallet_activity(wallet_id, created_at DESC);

GRANT SELECT ON public.wallet_activity TO authenticated;
GRANT ALL ON public.wallet_activity TO service_role;
ALTER TABLE public.wallet_activity ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owners or admins read activity" ON public.wallet_activity FOR SELECT
  TO authenticated USING (auth.uid() = user_id OR public.has_role(auth.uid(),'admin'));
-- no insert/update/delete policies for authenticated → blocked; service_role bypasses RLS

-- 5. Auto-log balance + status changes
CREATE OR REPLACE FUNCTION public.log_wallet_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.wallet_activity(wallet_id,user_id,actor_id,action,details)
    VALUES (NEW.id, NEW.user_id, auth.uid(), 'wallet.created',
      jsonb_build_object('label',NEW.label,'address',NEW.address,'network',NEW.network));
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      INSERT INTO public.wallet_activity(wallet_id,user_id,actor_id,action,details)
      VALUES (NEW.id, NEW.user_id, auth.uid(), 'wallet.status_changed',
        jsonb_build_object('from',OLD.status,'to',NEW.status));
    END IF;
    IF NEW.balance_usdc IS DISTINCT FROM OLD.balance_usdc THEN
      INSERT INTO public.wallet_activity(wallet_id,user_id,actor_id,action,details)
      VALUES (NEW.id, NEW.user_id, auth.uid(), 'wallet.balance_changed',
        jsonb_build_object('token','USDC','from',OLD.balance_usdc,'to',NEW.balance_usdc));
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS _log_wallet_change ON public.wallets;
CREATE TRIGGER _log_wallet_change AFTER INSERT OR UPDATE ON public.wallets
FOR EACH ROW EXECUTE FUNCTION public.log_wallet_change();

-- 6. Realtime
ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_transactions;
ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_balances;
ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_activity;

-- ========== 20260615030152_a5a2ce08-5ea3-4a00-a07f-cedca2fbc94a.sql ==========


REVOKE EXECUTE ON FUNCTION public.protect_wallet_status() FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.log_wallet_change() FROM public, anon, authenticated;

-- ========== 20260615031715_da73d04d-4d36-4537-9e02-882335fd1a47.sql ==========

-- Enable RLS on realtime.messages and restrict subscriptions to authenticated users.
-- All channels in this app use postgres_changes, which additionally filters row
-- payloads through each table's own RLS, so authenticated users only receive
-- rows they are allowed to SELECT.
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can receive realtime messages" ON realtime.messages;
CREATE POLICY "Authenticated users can receive realtime messages"
  ON realtime.messages
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Authenticated users can subscribe to realtime" ON realtime.messages;
CREATE POLICY "Authenticated users can subscribe to realtime"
  ON realtime.messages
  FOR INSERT
  TO authenticated
  WITH CHECK (true);

-- ========== 20260615032251_d8c92d54-1b68-48b7-b5b0-b85a704cdbb8.sql ==========

-- 1) Realtime: remove the permissive INSERT (broadcast/presence) policy.
-- The app uses only postgres_changes subscriptions; INSERT into realtime.messages
-- is what authorises broadcast/presence sends, which we don't use. Dropping the
-- policy denies broadcast/presence by default while postgres_changes delivery
-- (governed by SELECT + each table's own RLS) continues to work.
DROP POLICY IF EXISTS "Authenticated users can subscribe to realtime" ON realtime.messages;

-- 2) user_roles: explicit admin-only write policies (defense-in-depth).
DROP POLICY IF EXISTS "Only admins can insert roles" ON public.user_roles;
CREATE POLICY "Only admins can insert roles"
  ON public.user_roles FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Only admins can update roles" ON public.user_roles;
CREATE POLICY "Only admins can update roles"
  ON public.user_roles FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Only admins can delete roles" ON public.user_roles;
CREATE POLICY "Only admins can delete roles"
  ON public.user_roles FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role));

-- 3) wallet_activity: explicit admin-only writes. The log_wallet_change trigger
-- is SECURITY DEFINER and continues to insert audit rows regardless of RLS.
DROP POLICY IF EXISTS "Only admins can insert activity" ON public.wallet_activity;
CREATE POLICY "Only admins can insert activity"
  ON public.wallet_activity FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Only admins can update activity" ON public.wallet_activity;
CREATE POLICY "Only admins can update activity"
  ON public.wallet_activity FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Only admins can delete activity" ON public.wallet_activity;
CREATE POLICY "Only admins can delete activity"
  ON public.wallet_activity FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role));

-- ========== 20260615033122_d13bbd81-9967-458c-9a7a-d48fd835e3e7.sql ==========

-- Stop auto-seeding demo wallets on new user signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email,'@',1)));
  insert into public.user_roles (user_id, role) values (new.id, 'trader');
  return new;
end$function$;

-- Remove the ORIGINAL demo wallets and their child rows (cascades).
-- Scoped to the fixed demo addresses (no per-user suffix) so re-applying the
-- migration bundle can never wipe real paper wallets again — on 2026-07-13 the
-- unscoped `WHERE paper_mode = true` version of this statement deleted every
-- paper wallet (plus trades/rewards) during a bundle re-apply.
DELETE FROM public.wallets
 WHERE paper_mode = true
   AND address IN (
     '0x7Aa10000000000000000000000000000000091Bd',
     '0x12F00000000000000000000000000000000044Ac',
     '0x9Cd000000000000000000000000000000002Ef0'
   );

-- New wallets default to live (not paper)
ALTER TABLE public.wallets ALTER COLUMN paper_mode SET DEFAULT false;

-- Track how the wallet was added (generated in-app, imported via key, or watch-only)
DO $$ BEGIN
  CREATE TYPE public.wallet_source AS ENUM ('generated','imported','watch_only');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS source public.wallet_source NOT NULL DEFAULT 'watch_only';

-- ========== 20260615034134_d2872148-aaf9-4ae7-851f-4e06f9e4eb67.sql ==========

ALTER TABLE public.rewards ALTER COLUMN market_id DROP NOT NULL;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS external_market_id text;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS objective numeric NOT NULL DEFAULT 0;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS loss numeric NOT NULL DEFAULT 0;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS midpoint numeric;
ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS mode text;

-- ========== 20260615043331_7764e829-74fb-4e6b-9e96-5be358ae2f71.sql ==========


-- 1. Restrict system_logs reads to admins
DROP POLICY IF EXISTS "Logs readable by all authenticated" ON public.system_logs;

-- 2. Restrict sensitive wallet columns at column-grant level
REVOKE SELECT (rpc, vps, proxy, prng_seed) ON public.wallets FROM authenticated, anon;

-- Admin-only RPC to fetch wallet infra secrets when needed
CREATE OR REPLACE FUNCTION public.get_wallet_secrets(_wallet_id uuid)
RETURNS TABLE(rpc text, vps text, proxy text, prng_seed text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN QUERY
    SELECT w.rpc::text, w.vps::text, w.proxy::text, w.prng_seed::text
    FROM public.wallets w WHERE w.id = _wallet_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_wallet_secrets(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) TO authenticated;

-- Ensure realtime payloads don't leak these columns either
ALTER TABLE public.wallets REPLICA IDENTITY DEFAULT;

-- ========== 20260615044118_0effd56e-6fa9-4a2a-b8dc-7ecfbd79c5b6.sql ==========


-- 1. Stop broadcasting sensitive tables via Realtime
ALTER PUBLICATION supabase_realtime DROP TABLE public.wallets;
ALTER PUBLICATION supabase_realtime DROP TABLE public.system_logs;

-- 2. Rewards: read-only for owners; admins manage writes
DROP POLICY IF EXISTS "Users view rewards in their wallets" ON public.rewards;
CREATE POLICY "Owners read rewards" ON public.rewards
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = rewards.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Admins manage rewards" ON public.rewards
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- 3. Trades: read-only for owners; admins manage writes
DROP POLICY IF EXISTS "Users view trades in their wallets" ON public.trades;
CREATE POLICY "Owners read trades" ON public.trades
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = trades.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Admins manage trades" ON public.trades
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- 4. Risk events: read-only for owners; admins manage writes
DROP POLICY IF EXISTS "Users view risk events for their wallets" ON public.risk_events;
CREATE POLICY "Owners read risk events" ON public.risk_events
  FOR SELECT TO authenticated
  USING (
    (wallet_id IS NULL AND public.has_role(auth.uid(), 'admin'))
    OR EXISTS (SELECT 1 FROM public.wallets w
      WHERE w.id = risk_events.wallet_id
        AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin')))
  );
CREATE POLICY "Admins manage risk events" ON public.risk_events
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- 5. Orders: owners SELECT/INSERT/UPDATE; only admins DELETE
DROP POLICY IF EXISTS "Users manage orders in their wallets" ON public.orders;
CREATE POLICY "Owners read orders" ON public.orders
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = orders.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Owners insert orders" ON public.orders
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = orders.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Owners update orders" ON public.orders
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = orders.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))))
  WITH CHECK (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = orders.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Admins delete orders" ON public.orders
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- 6. Positions: owners SELECT/INSERT/UPDATE; only admins DELETE
DROP POLICY IF EXISTS "Users manage positions in their wallets" ON public.positions;
CREATE POLICY "Owners read positions" ON public.positions
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = positions.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Owners insert positions" ON public.positions
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = positions.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Owners update positions" ON public.positions
  FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = positions.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))))
  WITH CHECK (EXISTS (SELECT 1 FROM public.wallets w
    WHERE w.id = positions.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))));
CREATE POLICY "Admins delete positions" ON public.positions
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- ========== 20260615045243_1d150522-e6ed-4749-9b0e-6a12c477fd04.sql ==========


-- 1. Per-(wallet, chain) cursor for the deposit poller
CREATE TABLE IF NOT EXISTS public.wallet_chain_state (
  wallet_id uuid NOT NULL REFERENCES public.wallets(id) ON DELETE CASCADE,
  chain text NOT NULL,
  last_block bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet_id, chain)
);

GRANT SELECT ON public.wallet_chain_state TO authenticated;
GRANT ALL ON public.wallet_chain_state TO service_role;

ALTER TABLE public.wallet_chain_state ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owners read chain state"
  ON public.wallet_chain_state FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.wallets w
    WHERE w.id = wallet_chain_state.wallet_id AND w.user_id = auth.uid()
  ));

-- 2. Add chain + log_index for on-chain deposits and make deposits idempotent
ALTER TABLE public.wallet_transactions
  ADD COLUMN IF NOT EXISTS chain text,
  ADD COLUMN IF NOT EXISTS log_index integer;

CREATE UNIQUE INDEX IF NOT EXISTS wallet_tx_onchain_unique
  ON public.wallet_transactions (chain, tx_hash, log_index)
  WHERE tx_hash IS NOT NULL AND log_index IS NOT NULL;

-- 3. Atomic credit RPC — service_role only
CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid,
  _amount numeric,
  _token text,
  _chain text,
  _tx_hash text,
  _log_index integer
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _user_id uuid;
  _tx_id uuid;
BEGIN
  SELECT user_id INTO _user_id FROM public.wallets WHERE id = _wallet_id;
  IF _user_id IS NULL THEN RAISE EXCEPTION 'wallet not found'; END IF;

  INSERT INTO public.wallet_transactions
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index)
  VALUES
    (_wallet_id, _user_id, 'deposit', _token, _amount, 'confirmed', _tx_hash, _chain, _log_index)
  ON CONFLICT (chain, tx_hash, log_index) WHERE tx_hash IS NOT NULL AND log_index IS NOT NULL
  DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN RETURN NULL; END IF;

  IF upper(_token) = 'USDC' THEN
    UPDATE public.wallets
      SET balance_usdc = COALESCE(balance_usdc,0) + _amount
      WHERE id = _wallet_id;
  END IF;

  RETURN _tx_id;
END;
$$;

REVOKE ALL ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) TO service_role;

-- ========== 20260615045310_d3205985-2517-42e0-9e44-8ed9bf60a422.sql ==========


REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) TO service_role;

-- ========== 20260615050355_cfec816d-a15b-4b1a-b1b4-171eee252c51.sql ==========


-- Tighten wallet_balances write policy: require wallet ownership
DROP POLICY IF EXISTS "Owners write own balances" ON public.wallet_balances;
CREATE POLICY "Owners write own balances" ON public.wallet_balances
FOR ALL TO authenticated
USING (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = wallet_balances.wallet_id AND w.user_id = auth.uid()))
WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = wallet_balances.wallet_id AND w.user_id = auth.uid()));

-- Tighten wallet_transactions insert policy: require wallet ownership
DROP POLICY IF EXISTS "Owners insert own tx" ON public.wallet_transactions;
CREATE POLICY "Owners insert own tx" ON public.wallet_transactions
FOR INSERT TO authenticated
WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = wallet_transactions.wallet_id AND w.user_id = auth.uid()));

-- ========== 20260615051120_3612ba40-4f26-4209-96bc-5a618f8c4566.sql ==========


-- 1) Column-level lock on wallets sensitive infra fields
REVOKE SELECT (rpc, vps, proxy, prng_seed) ON public.wallets FROM authenticated;
REVOKE SELECT (rpc, vps, proxy, prng_seed) ON public.wallets FROM anon;

-- 2) wallet_balances: drop owner write, keep owner read only
DROP POLICY IF EXISTS "Owners write own balances" ON public.wallet_balances;
DROP POLICY IF EXISTS "Owners read own balances" ON public.wallet_balances;
CREATE POLICY "Owners read own balances" ON public.wallet_balances
FOR SELECT TO authenticated
USING (auth.uid() = user_id);

-- 3) wallet_transactions: drop owner insert, keep owner read only
DROP POLICY IF EXISTS "Owners insert own tx" ON public.wallet_transactions;

-- ========== 20260615053512_13716d44-ef3c-4e52-b31a-baaf64a566cb.sql ==========

ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;

-- ========== 20260615055333_380bc61e-f842-4fb6-b377-76da03eea989.sql ==========

CREATE TABLE public.worker_heartbeats (
  wallet_id uuid PRIMARY KEY REFERENCES public.wallets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  last_seen timestamptz NOT NULL DEFAULT now(),
  version text,
  host text,
  orders_placed_1h integer NOT NULL DEFAULT 0,
  fills_1h integer NOT NULL DEFAULT 0,
  errors_1h integer NOT NULL DEFAULT 0,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.worker_heartbeats TO authenticated;
GRANT ALL ON public.worker_heartbeats TO service_role;

ALTER TABLE public.worker_heartbeats ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own worker heartbeats"
  ON public.worker_heartbeats FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE TRIGGER _ua_worker_heartbeats
  BEFORE UPDATE ON public.worker_heartbeats
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER PUBLICATION supabase_realtime ADD TABLE public.worker_heartbeats;

-- ========== 20260615060418_d21d8a8d-6146-409a-a2af-128365f05108.sql ==========


-- Copy-trading: targets the user wants to mirror, and a queue the worker drains.
CREATE TABLE public.copy_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  address text NOT NULL,
  label text,
  enabled boolean NOT NULL DEFAULT true,
  last_polled_at timestamptz,
  last_tx_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, address)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copy_targets TO authenticated;
GRANT ALL ON public.copy_targets TO service_role;
ALTER TABLE public.copy_targets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own copy targets" ON public.copy_targets
  FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE TRIGGER trg_copy_targets_updated_at BEFORE UPDATE ON public.copy_targets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TYPE public.copy_queue_status AS ENUM ('pending','claimed','done','failed','cancelled');

CREATE TABLE public.copy_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_id uuid REFERENCES public.copy_targets(id) ON DELETE SET NULL,
  source_address text NOT NULL,
  source_tx text,
  market_question text,
  market_slug text,
  asset_id text,
  side text NOT NULL,
  size numeric NOT NULL,
  price numeric,
  source_ts timestamptz,
  status public.copy_queue_status NOT NULL DEFAULT 'pending',
  claimed_by text,
  claimed_at timestamptz,
  completed_at timestamptz,
  error text,
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, source_tx, side)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copy_queue TO authenticated;
GRANT ALL ON public.copy_queue TO service_role;
ALTER TABLE public.copy_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own copy queue" ON public.copy_queue
  FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE TRIGGER trg_copy_queue_updated_at BEFORE UPDATE ON public.copy_queue
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_copy_queue_status ON public.copy_queue(status, created_at DESC);
CREATE INDEX idx_copy_queue_user ON public.copy_queue(user_id, created_at DESC);

ALTER PUBLICATION supabase_realtime ADD TABLE public.copy_targets;
ALTER PUBLICATION supabase_realtime ADD TABLE public.copy_queue;

-- ========== 20260615061606_ee210149-6d7b-488d-b283-6d7774282a2d.sql ==========


-- 1) Wallets: replace blanket ALL policy with granular per-command policies,
--    and use column-level grants so non-admin owners can't SELECT sensitive cols.
DROP POLICY IF EXISTS "Users manage own wallets" ON public.wallets;

CREATE POLICY "Owners or admins read wallets"
  ON public.wallets FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins insert wallets"
  ON public.wallets FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins update wallets"
  ON public.wallets FOR UPDATE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'))
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins delete wallets"
  ON public.wallets FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

-- Column-level restriction: revoke broad SELECT, regrant only non-sensitive columns.
REVOKE SELECT ON public.wallets FROM authenticated;
GRANT SELECT (
  id, user_id, label, address, balance, pnl_24h, role, api_status, country,
  created_at, updated_at, paper_mode, network, status,
  balance_usdc, balance_yes, balance_no, source
) ON public.wallets TO authenticated;
-- INSERT/UPDATE/DELETE grants remain (defaults preserved). Re-assert for clarity.
GRANT INSERT, UPDATE, DELETE ON public.wallets TO authenticated;
-- service_role keeps full access.
GRANT ALL ON public.wallets TO service_role;

-- 2) worker_heartbeats: add owner/admin write policies.
CREATE POLICY "Owners or admins insert worker heartbeats"
  ON public.worker_heartbeats FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins update worker heartbeats"
  ON public.worker_heartbeats FOR UPDATE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'))
  WITH CHECK (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Owners or admins delete worker heartbeats"
  ON public.worker_heartbeats FOR DELETE TO authenticated
  USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

-- ========== 20260615062216_1c118ceb-1d58-41c7-bd4a-03d59dea40bb.sql ==========


-- Drop the permissive SELECT policy on realtime.messages.
-- The app uses postgres_changes only; row delivery is gated by each table's RLS.
-- With no SELECT policy, broadcast/presence subscriptions are denied to authenticated users.
DROP POLICY IF EXISTS "Authenticated users can receive realtime messages" ON realtime.messages;

-- ========== 20260615062531_911b5dd6-7c5a-4c9a-b9f0-e0d286c4cb53.sql ==========


ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url text;

-- Storage policies for the 'avatars' bucket. Users manage files under a folder
-- whose name equals their auth uid (e.g. '<uid>/avatar.png').
DROP POLICY IF EXISTS "Avatars are publicly readable" ON storage.objects;
CREATE POLICY "Avatars are publicly readable"
  ON storage.objects FOR SELECT TO public
  USING (bucket_id = 'avatars');

DROP POLICY IF EXISTS "Users upload own avatar" ON storage.objects;
CREATE POLICY "Users upload own avatar"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "Users update own avatar" ON storage.objects;
CREATE POLICY "Users update own avatar"
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid()::text)
  WITH CHECK (bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "Users delete own avatar" ON storage.objects;
CREATE POLICY "Users delete own avatar"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'avatars' AND (storage.foldername(name))[1] = auth.uid()::text);

-- ========== 20260615063707_0420f6bc-fb5d-4354-ad09-3c37cd5dafad.sql ==========


ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS wallet_address text,
  ADD COLUMN IF NOT EXISTS wallet_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS wallet_chain_id integer;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_wallet_address_lower_idx
  ON public.profiles (lower(wallet_address))
  WHERE wallet_address IS NOT NULL;

-- ========== 20260615065014_bc520ddf-53d3-4657-bd03-461f1cd51a2f.sql ==========

CREATE POLICY "Owners insert rewards" ON public.rewards
FOR INSERT TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM public.wallets w
    WHERE w.id = rewards.wallet_id
      AND (w.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'::app_role))
  )
);

-- ========== 20260615094126_3d9e7d19-0269-4d91-b47f-5e8300db1ba4.sql ==========

ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
CREATE INDEX IF NOT EXISTS rewards_wallet_unclaimed_idx ON public.rewards(wallet_id) WHERE claimed_at IS NULL;

-- ========== 20260615094907_528f5f39-f92c-44ab-94c3-63bdcfd1ab59.sql ==========

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role app_role)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Only allow checking another user's role if the caller is themselves an admin.
  IF _user_id IS DISTINCT FROM auth.uid()
     AND NOT EXISTS (
       SELECT 1 FROM public.user_roles
       WHERE user_id = auth.uid() AND role = 'admin'
     )
  THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role = _role
  );
END
$$;

-- ========== 20260616072952_77a7e211-017a-4b3e-b5c2-72ea14161eba.sql ==========


-- 1. Add encrypted private-key storage (custodial signing)
ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS encrypted_private_key text;

-- 2. Withdrawal destination
ALTER TABLE public.wallet_transactions
  ADD COLUMN IF NOT EXISTS to_address text;

-- 3. Prevent duplicate withdrawal records by tx_hash (deposits already use chain+tx_hash+log_index)
CREATE UNIQUE INDEX IF NOT EXISTS uniq_wallet_tx_withdraw_hash
  ON public.wallet_transactions (chain, tx_hash)
  WHERE tx_hash IS NOT NULL AND log_index IS NULL;

-- 4. Loosen sensitive-field triggers so service_role (auth.uid() IS NULL) can write encrypted_private_key
CREATE OR REPLACE FUNCTION public.protect_wallet_sensitive_fields_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin') THEN RETURN NEW; END IF;
  NEW.rpc := NULL; NEW.vps := NULL; NEW.proxy := NULL;
  NEW.prng_seed := NULL; NEW.encrypted_private_key := NULL;
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION public.protect_wallet_sensitive_fields()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin') THEN RETURN NEW; END IF;
  NEW.rpc := OLD.rpc; NEW.vps := OLD.vps;
  NEW.proxy := OLD.proxy; NEW.prng_seed := OLD.prng_seed;
  NEW.encrypted_private_key := OLD.encrypted_private_key;
  RETURN NEW;
END $fn$;

-- 5. RPC: confirm a pending on-chain tx (used by withdrawal poller)
CREATE OR REPLACE FUNCTION public.confirm_wallet_tx(_tx_id uuid, _tx_hash text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
  UPDATE public.wallet_transactions
     SET status = 'confirmed', tx_hash = COALESCE(_tx_hash, tx_hash)
   WHERE id = _tx_id AND status = 'pending';
END $fn$;

CREATE OR REPLACE FUNCTION public.fail_wallet_tx(_tx_id uuid, _reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE _tx public.wallet_transactions%ROWTYPE;
BEGIN
  SELECT * INTO _tx FROM public.wallet_transactions WHERE id = _tx_id AND status = 'pending' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.wallet_transactions SET status = 'failed' WHERE id = _tx_id;
  -- Refund the optimistically-debited balance for withdrawals
  IF _tx.type = 'withdraw' AND upper(_tx.token) = 'USDC' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc,0) + _tx.amount WHERE id = _tx.wallet_id;
  END IF;
END $fn$;

-- 6. Realtime for live UI updates
ALTER TABLE public.wallets REPLICA IDENTITY FULL;
ALTER TABLE public.wallet_transactions REPLICA IDENTITY FULL;
ALTER TABLE public.rewards REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='wallets') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='wallet_transactions') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_transactions;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='rewards') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.rewards;
  END IF;
END $$;

-- ========== 20260616073031_9a06ab4d-c580-467d-932c-03d016c8a010.sql ==========


REVOKE EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) TO service_role;

-- ========== 20260620145232_dc0c6873-853a-4e9a-b769-ed42f8534336.sql ==========


-- 1) Column-level lockdown on wallets.
REVOKE SELECT ON public.wallets FROM authenticated, anon;
GRANT SELECT (
  id, user_id, label, address, balance, pnl_24h, role, api_status, country,
  created_at, updated_at, paper_mode, network, status,
  balance_usdc, balance_yes, balance_no, source
) ON public.wallets TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.wallets TO authenticated;

-- 2) Column-level lockdown on worker_heartbeats.
REVOKE SELECT ON public.worker_heartbeats FROM authenticated, anon;
GRANT SELECT (
  wallet_id, user_id, last_seen, version,
  orders_placed_1h, fills_1h, errors_1h, notes, created_at, updated_at
) ON public.worker_heartbeats TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.worker_heartbeats TO authenticated;

-- 3) user_roles: remove client-facing write policies.
DROP POLICY IF EXISTS "Only admins can insert roles" ON public.user_roles;
DROP POLICY IF EXISTS "Only admins can update roles" ON public.user_roles;
DROP POLICY IF EXISTS "Only admins can delete roles" ON public.user_roles;
REVOKE INSERT, UPDATE, DELETE ON public.user_roles FROM authenticated, anon;

-- 4) Lock down SECURITY DEFINER functions.
REVOKE EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_my_paper_wallets() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, app_role) FROM PUBLIC, anon;

-- ========== 20260620145257_1e1b3f2a-267d-4201-a24c-2e646e39fa2d.sql ==========


REVOKE EXECUTE ON FUNCTION public.log_wallet_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields_insert() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_status() FROM PUBLIC, anon, authenticated;

-- ========== 20260620154405_7f5a1702-a348-4245-9baa-3ef097df7356.sql ==========

REVOKE SELECT (encrypted_private_key) ON public.wallets FROM authenticated;
REVOKE SELECT (encrypted_private_key) ON public.wallets FROM anon;

-- ========== 20260620160727_5f4457ac-0c59-498d-992a-049d76fdecb6.sql ==========

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

DROP TRIGGER IF EXISTS _protect_status ON public.wallets;
CREATE TRIGGER _protect_status
  BEFORE UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_status();

DROP TRIGGER IF EXISTS trg_protect_wallet_fields ON public.wallets;
CREATE TRIGGER trg_protect_wallet_fields
  BEFORE UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_sensitive_fields();

DROP TRIGGER IF EXISTS trg_protect_wallet_fields_insert ON public.wallets;
CREATE TRIGGER trg_protect_wallet_fields_insert
  BEFORE INSERT ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.protect_wallet_sensitive_fields_insert();

DROP TRIGGER IF EXISTS _log_wallet_change ON public.wallets;
CREATE TRIGGER _log_wallet_change
  AFTER INSERT OR UPDATE ON public.wallets
  FOR EACH ROW EXECUTE FUNCTION public.log_wallet_change();

-- ========== 20260621130140_e48df9b6-588d-4118-a4c7-b1a92347257a.sql ==========


-- Backfill missing profiles and default trader roles for users created before the handle_new_user trigger was in place
INSERT INTO public.profiles (id, email, display_name)
SELECT u.id, u.email, COALESCE(u.raw_user_meta_data->>'display_name', split_part(u.email, '@', 1))
FROM auth.users u
LEFT JOIN public.profiles p ON p.id = u.id
WHERE p.id IS NULL;

INSERT INTO public.user_roles (user_id, role)
SELECT u.id, 'trader'::app_role
FROM auth.users u
WHERE NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = u.id);

-- Self-heal RPC: callers ensure their own profile row exists. Used by the auth flow
-- because the auth.users trigger is managed externally and may not be installed.
CREATE OR REPLACE FUNCTION public.ensure_my_profile()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _email text;
  _name text;
BEGIN
  IF _uid IS NULL THEN RETURN; END IF;

  SELECT email, COALESCE(raw_user_meta_data->>'display_name', split_part(email, '@', 1))
    INTO _email, _name
  FROM auth.users
  WHERE id = _uid;

  INSERT INTO public.profiles (id, email, display_name)
  VALUES (_uid, _email, _name)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'trader'::app_role)
  ON CONFLICT (user_id, role) DO NOTHING;
END;
$$;

GRANT EXECUTE ON FUNCTION public.ensure_my_profile() TO authenticated;

-- ========== 20260621131321_e9d2ff12-cc71-44db-b096-96083d0170c3.sql ==========


-- Revoke any write privileges from anon/authenticated; keep service_role full
REVOKE INSERT, UPDATE, DELETE ON public.external_fills FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.wallet_balances FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.wallet_transactions FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.wallet_chain_state FROM anon, authenticated;

GRANT ALL ON public.external_fills TO service_role;
GRANT ALL ON public.wallet_balances TO service_role;
GRANT ALL ON public.wallet_transactions TO service_role;
GRANT ALL ON public.wallet_chain_state TO service_role;

-- Belt-and-suspenders: add explicit restrictive policies so RLS evaluation
-- makes intent crystal clear. Only admins (via has_role) may write through
-- the Data API; service_role bypasses RLS automatically.

-- external_fills
DROP POLICY IF EXISTS "external_fills admin insert" ON public.external_fills;
DROP POLICY IF EXISTS "external_fills admin update" ON public.external_fills;
DROP POLICY IF EXISTS "external_fills admin delete" ON public.external_fills;
CREATE POLICY "external_fills admin insert" ON public.external_fills
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "external_fills admin update" ON public.external_fills
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "external_fills admin delete" ON public.external_fills
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- wallet_balances
DROP POLICY IF EXISTS "wallet_balances admin insert" ON public.wallet_balances;
DROP POLICY IF EXISTS "wallet_balances admin update" ON public.wallet_balances;
DROP POLICY IF EXISTS "wallet_balances admin delete" ON public.wallet_balances;
CREATE POLICY "wallet_balances admin insert" ON public.wallet_balances
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_balances admin update" ON public.wallet_balances
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_balances admin delete" ON public.wallet_balances
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- wallet_transactions
DROP POLICY IF EXISTS "wallet_transactions admin insert" ON public.wallet_transactions;
DROP POLICY IF EXISTS "wallet_transactions admin update" ON public.wallet_transactions;
DROP POLICY IF EXISTS "wallet_transactions admin delete" ON public.wallet_transactions;
CREATE POLICY "wallet_transactions admin insert" ON public.wallet_transactions
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_transactions admin update" ON public.wallet_transactions
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_transactions admin delete" ON public.wallet_transactions
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- wallet_chain_state
DROP POLICY IF EXISTS "wallet_chain_state admin insert" ON public.wallet_chain_state;
DROP POLICY IF EXISTS "wallet_chain_state admin update" ON public.wallet_chain_state;
DROP POLICY IF EXISTS "wallet_chain_state admin delete" ON public.wallet_chain_state;
CREATE POLICY "wallet_chain_state admin insert" ON public.wallet_chain_state
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_chain_state admin update" ON public.wallet_chain_state
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "wallet_chain_state admin delete" ON public.wallet_chain_state
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- ========== 20260624054806_347baf11-664c-470f-a689-c8e708b356fa.sql ==========

ALTER TABLE public.wallets REPLICA IDENTITY FULL;
ALTER TABLE public.wallet_transactions REPLICA IDENTITY FULL;
ALTER TABLE public.wallet_activity REPLICA IDENTITY FULL;
ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;
ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_transactions;
ALTER PUBLICATION supabase_realtime ADD TABLE public.wallet_activity;

-- ========== 20260624055152_50cf3dc9-6a85-4cdf-bb90-9fb3ba40bc67.sql ==========

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- Replace any prior schedule
DO $$ BEGIN
  PERFORM cron.unschedule('poll-onchain-deposits');
EXCEPTION WHEN OTHERS THEN NULL; END $$;

SELECT cron.schedule(
  'poll-onchain-deposits',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--dexfiapeukhhycvtqymz.lovable.app/api/public/poll-deposits',
    headers := '{"Content-Type":"application/json","apikey":"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRleGZpYXBldWtoaHljdnRxeW16Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE5NTQ2OTAsImV4cCI6MjA5NzUzMDY5MH0.qvUha-MUxIlLOTy9Xczp5_EFmDAUlVx4u21fmiBnipQ"}'::jsonb,
    body := '{}'::jsonb
  );
  $$
);

-- ========== 20260624060403_c708f543-13e5-42b5-87cd-b75820164824.sql ==========

SELECT cron.unschedule('poll-onchain-deposits');

SELECT cron.schedule(
  'poll-onchain-deposits',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--7adc9ca5-6b03-4ce7-81d4-537b3ce7af88.lovable.app/api/public/poll-deposits',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', current_setting('app.settings.cron_secret', true)
    ),
    body := '{}'::jsonb
  );
  $$
);

-- Store the CRON_SECRET value in a database-level setting so the cron job can read it.
-- This must be done by an admin (set via ALTER DATABASE) — the placeholder below is fine for now;
-- you can rotate by ALTER DATABASE postgres SET app.settings.cron_secret = '<new value>';
-- For now, fall back to the SUPABASE_PUBLISHABLE_KEY path that's already accepted by the route.

-- ========== 20260624060431_80faf775-8398-4bfa-abaf-e396da4c825c.sql ==========

SELECT cron.unschedule('poll-onchain-deposits');

SELECT cron.schedule(
  'poll-onchain-deposits',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--7adc9ca5-6b03-4ce7-81d4-537b3ce7af88.lovable.app/api/public/poll-deposits',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRleGZpYXBldWtoaHljdnRxeW16Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE5NTQ2OTAsImV4cCI6MjA5NzUzMDY5MH0.qvUha-MUxIlLOTy9Xczp5_EFmDAUlVx4u21fmiBnipQ'
    ),
    body := '{}'::jsonb
  );
  $$
);

-- ========== 20260624060928_46c9b5a1-1e8d-4839-9d4c-64f1674f7aaf.sql ==========

-- 1) Markets: CLOB metadata + slug uniqueness for upsert.
ALTER TABLE public.markets
  ADD COLUMN IF NOT EXISTS slug TEXT,
  ADD COLUMN IF NOT EXISTS condition_id TEXT,
  ADD COLUMN IF NOT EXISTS clob_token_id_yes TEXT,
  ADD COLUMN IF NOT EXISTS clob_token_id_no TEXT,
  ADD COLUMN IF NOT EXISTS neg_risk BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS markets_slug_uidx ON public.markets(slug) WHERE slug IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS markets_condition_id_uidx ON public.markets(condition_id) WHERE condition_id IS NOT NULL;

-- 2) Add Pending to order_status enum (used while CLOB acceptance is in flight).
DO $$ BEGIN
  ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'Pending' BEFORE 'Open';
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 3) Orders: CLOB references + idempotency key + outcome/token.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS client_order_id TEXT,
  ADD COLUMN IF NOT EXISTS token_id TEXT,
  ADD COLUMN IF NOT EXISTS outcome TEXT,
  ADD COLUMN IF NOT EXISTS amount_usdc NUMERIC(20,4);

CREATE UNIQUE INDEX IF NOT EXISTS orders_client_order_id_uidx
  ON public.orders(wallet_id, client_order_id) WHERE client_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orders_external_id_uidx
  ON public.orders(external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_status_paper_idx ON public.orders(status, paper);

-- 4) Trades: CLOB trade ID + token, with idempotent unique index.
ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS external_id TEXT,
  ADD COLUMN IF NOT EXISTS token_id TEXT,
  ADD COLUMN IF NOT EXISTS fee_usdc NUMERIC(20,6) NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS trades_external_id_uidx
  ON public.trades(external_id) WHERE external_id IS NOT NULL;

-- 5) Atomic fill settlement: insert trade (idempotent), update order, debit/credit balance_usdc, upsert position.
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid,
  _external_trade_id text,
  _side order_side,
  _price numeric,
  _size numeric,
  _fee_usdc numeric,
  _token_id text,
  _new_filled numeric,
  _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _existing public.positions%ROWTYPE;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  -- Idempotent trade insert
  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, 0, false, _external_trade_id, _token_id, _fee_usdc)
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  IF _trade_id IS NULL THEN
    -- Already settled this fill.
    RETURN NULL;
  END IF;

  -- Settle USDC on the on-chain wallet.
  _cost := _price * _size + _fee_usdc;
  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc,0) - _cost WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc,0) + (_price * _size) - _fee_usdc WHERE id = _o.wallet_id;
  END IF;

  -- Upsert CTF position (positions table is keyed by wallet_id+market_id+side).
  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id AND side = _side FOR UPDATE;
  IF FOUND THEN
    IF _side = 'BUY' THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             updated_at = now()
       WHERE id = _existing.id;
    END IF;
  ELSE
    INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price)
    VALUES (_o.wallet_id, _o.market_id, _side, _size, _price);
  END IF;

  -- Update order progress.
  UPDATE public.orders
     SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $$;

REVOKE ALL ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) TO service_role;

-- 6) Refund helper for orders that fail before any fill (Pending → Cancelled).
CREATE OR REPLACE FUNCTION public.cancel_pending_order(_order_id uuid, _reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.orders SET status = 'Cancelled', updated_at = now()
   WHERE id = _order_id AND status IN ('Pending','Open','PartiallyFilled');
END $$;

REVOKE ALL ON FUNCTION public.cancel_pending_order(uuid,text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_pending_order(uuid,text) TO service_role;

-- 7) Realtime publication for the trading tables (idempotent).
DO $$ BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.orders; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.trades; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.positions; EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

-- ========== 20260624065252_12ab7fd2-7f08-4317-8363-1fce6848ea6c.sql ==========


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

-- ========== 20260624065621_639f5f3f-5a32-4d61-8811-7bccbff94b36.sql ==========


ALTER TABLE public.strategy_settings
  ADD COLUMN IF NOT EXISTS s_max numeric(6,4) NOT NULL DEFAULT 0.03,
  ADD COLUMN IF NOT EXISTS half_spread numeric(6,4) NOT NULL DEFAULT 0.005,
  ADD COLUMN IF NOT EXISTS q_min numeric(20,4) NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS q_bid numeric(20,4) NOT NULL DEFAULT 250,
  ADD COLUMN IF NOT EXISTS q_ask numeric(20,4) NOT NULL DEFAULT 250,
  ADD COLUMN IF NOT EXISTS w_yes numeric(4,3) NOT NULL DEFAULT 0.5;

-- ========== 20260624135914_ae54d499-395a-4140-860b-772bd48c33b1.sql ==========


-- Remove admin-bypass on SELECT for user-owned data. Admins should never see another user's
-- transactions/activity/wallets/trades/positions/orders/rewards through normal app paths.

DROP POLICY IF EXISTS "Owners or admins read tx" ON public.wallet_transactions;
CREATE POLICY "Owners read tx" ON public.wallet_transactions
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins read activity" ON public.wallet_activity;
CREATE POLICY "Owners read activity" ON public.wallet_activity
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins read wallets" ON public.wallets;
CREATE POLICY "Owners read wallets" ON public.wallets
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins update wallets" ON public.wallets;
CREATE POLICY "Owners update wallets" ON public.wallets
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners or admins delete wallets" ON public.wallets;
CREATE POLICY "Owners delete wallets" ON public.wallets
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners read orders" ON public.orders;
CREATE POLICY "Owners read orders" ON public.orders
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = orders.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners update orders" ON public.orders;
CREATE POLICY "Owners update orders" ON public.orders
  FOR UPDATE TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = orders.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners read positions" ON public.positions;
CREATE POLICY "Owners read positions" ON public.positions
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = positions.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners update positions" ON public.positions;
CREATE POLICY "Owners update positions" ON public.positions
  FOR UPDATE TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = positions.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners read trades" ON public.trades;
CREATE POLICY "Owners read trades" ON public.trades
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = trades.wallet_id AND w.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Owners read rewards" ON public.rewards;
CREATE POLICY "Owners read rewards" ON public.rewards
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.wallets w WHERE w.id = rewards.wallet_id AND w.user_id = auth.uid())
  );

-- ========== 20260624140614_dbff619e-5262-412c-886b-a174cacea65b.sql ==========

-- Ensure app/profile data reads are owner-only, even for accounts with admin role.

-- wallet_balances: remove admin read bypass; keep owner-only reads and admin maintenance writes.
DROP POLICY IF EXISTS "Owners or admins read balances" ON public.wallet_balances;
DROP POLICY IF EXISTS "Owners read own balances" ON public.wallet_balances;
CREATE POLICY "Owners read own balances"
  ON public.wallet_balances
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- trades: replace broad ALL admin policy (which included reads) with write-only admin maintenance policies.
DROP POLICY IF EXISTS "Admins manage trades" ON public.trades;
DROP POLICY IF EXISTS "Admins insert trades" ON public.trades;
DROP POLICY IF EXISTS "Admins update trades" ON public.trades;
DROP POLICY IF EXISTS "Admins delete trades" ON public.trades;
CREATE POLICY "Admins insert trades"
  ON public.trades
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins update trades"
  ON public.trades
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins delete trades"
  ON public.trades
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- rewards: replace broad ALL admin policy (which included reads) with write-only admin maintenance policies.
DROP POLICY IF EXISTS "Admins manage rewards" ON public.rewards;
DROP POLICY IF EXISTS "Admins insert rewards" ON public.rewards;
DROP POLICY IF EXISTS "Admins update rewards" ON public.rewards;
DROP POLICY IF EXISTS "Admins delete rewards" ON public.rewards;
CREATE POLICY "Admins insert rewards"
  ON public.rewards
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins update rewards"
  ON public.rewards
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins delete rewards"
  ON public.rewards
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- risk_events: owner-only reads; admin maintenance remains write-only.
DROP POLICY IF EXISTS "Owners read risk events" ON public.risk_events;
CREATE POLICY "Owners read risk events"
  ON public.risk_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.wallets w
      WHERE w.id = risk_events.wallet_id
        AND w.user_id = auth.uid()
    )
  );
DROP POLICY IF EXISTS "Admins manage risk events" ON public.risk_events;
DROP POLICY IF EXISTS "Admins insert risk events" ON public.risk_events;
DROP POLICY IF EXISTS "Admins update risk events" ON public.risk_events;
DROP POLICY IF EXISTS "Admins delete risk events" ON public.risk_events;
CREATE POLICY "Admins insert risk events"
  ON public.risk_events
  FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins update risk events"
  ON public.risk_events
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "Admins delete risk events"
  ON public.risk_events
  FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- worker_heartbeats: remove admin read bypass from normal app reads.
DROP POLICY IF EXISTS "Users read own worker heartbeats" ON public.worker_heartbeats;
CREATE POLICY "Users read own worker heartbeats"
  ON public.worker_heartbeats
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- ========== 20260624140708_45691a8d-e2f6-4ecf-ab63-bff7b1b78cb0.sql ==========

-- Remove public execution from security-definer helpers used by wallet/account workflows.
REVOKE EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_my_paper_wallets() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.ensure_my_profile() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fail_wallet_tx(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.has_role(uuid,app_role) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.log_wallet_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_sensitive_fields_insert() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_wallet_status() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) FROM PUBLIC, anon, authenticated;

-- Trusted backend jobs only.
GRANT EXECUTE ON FUNCTION public.confirm_wallet_tx(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_wallet_tx(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) TO service_role;

-- Authenticated app helpers.
GRANT EXECUTE ON FUNCTION public.ensure_my_paper_wallets() TO authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_my_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_role(uuid,app_role) TO authenticated;

-- ========== 20260624140855_e5d5ddde-0c40-41ff-a92f-3274d4889a22.sql ==========

REVOKE EXECUTE ON FUNCTION public.ensure_my_paper_wallets() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ensure_my_profile() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.has_role(uuid,app_role) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.ensure_my_paper_wallets() TO service_role;
GRANT EXECUTE ON FUNCTION public.ensure_my_profile() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_wallet_secrets(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.has_role(uuid,app_role) TO service_role;

-- ========== 20260624143134_75afc796-7cb2-4d81-9c48-bddd6dc51a5c.sql ==========

CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid,
  _amount numeric,
  _token text,
  _chain text,
  _tx_hash text,
  _log_index integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _user_id uuid;
  _wallet_address text;
  _tx_id uuid;
BEGIN
  SELECT user_id, address
    INTO _user_id, _wallet_address
  FROM public.wallets
  WHERE id = _wallet_id;

  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'wallet not found';
  END IF;

  INSERT INTO public.wallet_transactions
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index, to_address)
  VALUES
    (_wallet_id, _user_id, 'deposit', upper(_token), _amount, 'confirmed', _tx_hash, _chain, _log_index, _wallet_address)
  ON CONFLICT (chain, tx_hash, log_index) WHERE tx_hash IS NOT NULL AND log_index IS NOT NULL
  DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF upper(_token) = 'USDC' THEN
    UPDATE public.wallets
      SET balance_usdc = COALESCE(balance_usdc, 0) + _amount
      WHERE id = _wallet_id;
  END IF;

  INSERT INTO public.wallet_activity(wallet_id, user_id, actor_id, action, details)
  VALUES (
    _wallet_id,
    _user_id,
    NULL,
    'deposit.confirmed',
    jsonb_build_object(
      'amount', _amount,
      'token', upper(_token),
      'status', 'confirmed',
      'chain', _chain,
      'tx_hash', _tx_hash,
      'txid', _tx_hash,
      'log_index', _log_index,
      'wallet_address', _wallet_address
    )
  );

  RETURN _tx_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) TO service_role;

-- ========== 20260624143304_b42a6195-6ffd-47fb-a5f7-3d60ff113179.sql ==========

CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid,
  _amount numeric,
  _token text,
  _chain text,
  _tx_hash text,
  _log_index integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _user_id uuid;
  _wallet_address text;
  _tx_id uuid;
BEGIN
  SELECT user_id, address
    INTO _user_id, _wallet_address
  FROM public.wallets
  WHERE id = _wallet_id;

  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'wallet not found';
  END IF;

  INSERT INTO public.wallet_transactions
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index, to_address)
  VALUES
    (_wallet_id, _user_id, 'deposit', upper(_token), _amount, 'confirmed', _tx_hash, _chain, _log_index, _wallet_address)
  ON CONFLICT (chain, tx_hash, log_index) WHERE tx_hash IS NOT NULL AND log_index IS NOT NULL
  DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.wallet_activity(wallet_id, user_id, actor_id, action, details)
  VALUES (
    _wallet_id,
    _user_id,
    NULL,
    'deposit.confirmed',
    jsonb_build_object(
      'amount', _amount,
      'token', upper(_token),
      'status', 'confirmed',
      'chain', _chain,
      'tx_hash', _tx_hash,
      'txid', _tx_hash,
      'log_index', _log_index,
      'wallet_address', _wallet_address
    )
  );

  RETURN _tx_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid,numeric,text,text,text,integer) TO service_role;

-- ========== 20260624143912_b2442975-52de-4f54-a595-269080ee3d07.sql ==========

DROP EXTENSION IF EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- ========== 20260624144618_7e7a8f54-7036-4355-ab29-bbdf64b4972f.sql ==========

-- Deduplicate any existing rows with the same slug, then enforce uniqueness so ensure_market's ON CONFLICT (slug) works.
WITH ranked AS (
  SELECT id, slug, ROW_NUMBER() OVER (PARTITION BY slug ORDER BY created_at NULLS LAST, id) AS rn
  FROM public.markets
  WHERE slug IS NOT NULL
)
DELETE FROM public.markets m USING ranked r WHERE m.id = r.id AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS markets_slug_key ON public.markets (slug);

-- ========== 20260624145041_c005dbc6-b1e4-48b4-9a5d-33217ec946ba.sql ==========

CREATE UNIQUE INDEX IF NOT EXISTS orders_wallet_client_order_id_key
  ON public.orders (wallet_id, client_order_id);

-- ========== 20260624151349_7974c898-daa9-4e09-a852-215d191594f8.sql ==========

GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO service_role;

-- ========== 20260624151452_6a3c488b-262e-4386-ae02-3c82a1254f88.sql ==========

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF _user_id IS DISTINCT FROM auth.uid() THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND role = _role
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO service_role;

-- ========== 20260624154137_9c7bd3ec-eb18-4ac3-8a84-67a3544a61eb.sql ==========

CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid,
  _external_trade_id text,
  _side order_side,
  _price numeric,
  _size numeric,
  _fee_usdc numeric,
  _token_id text,
  _new_filled numeric,
  _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, 0, false, _external_trade_id, _token_id, _fee_usdc)
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  IF _trade_id IS NULL THEN
    RETURN NULL;
  END IF;

  _cost := _price * _size + _fee_usdc;

  IF _side = 'BUY' THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) - _cost,
           updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id = _o.wallet_id
     AND market_id = _o.market_id
     AND side = _position_side
   FOR UPDATE;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price);
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0);
    END IF;
  END IF;

  UPDATE public.orders
     SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $$;

REVOKE ALL ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) TO service_role;

DO $$ BEGIN
  PERFORM cron.unschedule('reconcile-polymarket-orders');
EXCEPTION WHEN OTHERS THEN NULL; END $$;

SELECT cron.schedule(
  'reconcile-polymarket-orders',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--7adc9ca5-6b03-4ce7-81d4-537b3ce7af88.lovable.app/api/public/reconcile-orders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', current_setting('app.settings.publishable_key', true)
    ),
    body := '{}'::jsonb
  );
  $$
);

-- ========== 20260624154504_9b39d5ff-583d-4a5a-9bd9-c570f5d25379.sql ==========

ALTER TABLE public.positions
  ADD COLUMN IF NOT EXISTS token_id TEXT,
  ADD COLUMN IF NOT EXISTS outcome TEXT;

CREATE INDEX IF NOT EXISTS positions_wallet_market_token_idx
  ON public.positions(wallet_id, market_id, token_id);

CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid,
  _external_trade_id text,
  _side order_side,
  _price numeric,
  _size numeric,
  _fee_usdc numeric,
  _token_id text,
  _new_filled numeric,
  _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, 0, false, _external_trade_id, _token_id, _fee_usdc)
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  IF _trade_id IS NULL THEN
    RETURN NULL;
  END IF;

  _cost := _price * _size + _fee_usdc;

  IF _side = 'BUY' THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) - _cost,
           updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id = _o.wallet_id
     AND market_id = _o.market_id
     AND side = _position_side
     AND (token_id = _token_id OR (token_id IS NULL AND _token_id IS NULL))
   FOR UPDATE;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome);
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome);
    END IF;
  END IF;

  UPDATE public.orders
     SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $$;

REVOKE ALL ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) TO service_role;

-- ========== 20260624155148_4374c1c9-a8b4-4039-860b-db5474c70f17.sql ==========

DO $$ BEGIN
  PERFORM cron.unschedule('reconcile-polymarket-orders');
EXCEPTION WHEN OTHERS THEN NULL; END $$;

SELECT cron.schedule(
  'reconcile-polymarket-orders',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := 'https://project--7adc9ca5-6b03-4ce7-81d4-537b3ce7af88.lovable.app/api/public/reconcile-orders',
    headers := '{"Content-Type":"application/json","apikey":"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzYmRleGZpYXBldWtoaHljdnRxeW16Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE5NTQ2OTAsImV4cCI6MjA5NzUzMDY5MH0.qvUha-MUxIlLOTy9Xczp5_EFmDAUlVx4u21fmiBnipQ"}'::jsonb,
    body := '{}'::jsonb
  );
  $$
);

-- ========== 20260624155636_ba6dbcff-95fb-4e46-a374-395bf370fd78.sql ==========


-- 1. Clean up existing duplicate deposits per (wallet_id, chain, tx_hash), keep earliest
WITH ranked AS (
  SELECT id,
    row_number() OVER (
      PARTITION BY wallet_id, chain, tx_hash
      ORDER BY created_at ASC, log_index ASC
    ) AS rn
  FROM public.wallet_transactions
  WHERE type = 'deposit'
    AND tx_hash IS NOT NULL
    AND chain IS NOT NULL
)
DELETE FROM public.wallet_transactions wt
USING ranked r
WHERE wt.id = r.id AND r.rn > 1;

-- 2. Enforce one deposit row per (wallet, chain, tx_hash) going forward
CREATE UNIQUE INDEX IF NOT EXISTS wallet_tx_deposit_unique_per_tx
  ON public.wallet_transactions (wallet_id, chain, tx_hash)
  WHERE type = 'deposit' AND tx_hash IS NOT NULL AND chain IS NOT NULL;

-- 3. Update credit_onchain_deposit to dedup by (wallet, chain, tx_hash)
CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid, _amount numeric, _token text, _chain text,
  _tx_hash text, _log_index integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _user_id uuid;
  _wallet_address text;
  _tx_id uuid;
BEGIN
  SELECT user_id, address INTO _user_id, _wallet_address
  FROM public.wallets WHERE id = _wallet_id;
  IF _user_id IS NULL THEN RAISE EXCEPTION 'wallet not found'; END IF;

  -- Skip if we've already credited a deposit for this wallet+tx (any log_index)
  IF EXISTS (
    SELECT 1 FROM public.wallet_transactions
    WHERE wallet_id = _wallet_id
      AND type = 'deposit'
      AND chain = _chain
      AND tx_hash = _tx_hash
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.wallet_transactions
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index, to_address)
  VALUES
    (_wallet_id, _user_id, 'deposit', upper(_token), _amount, 'confirmed', _tx_hash, _chain, _log_index, _wallet_address)
  ON CONFLICT DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN RETURN NULL; END IF;

  INSERT INTO public.wallet_activity(wallet_id, user_id, actor_id, action, details)
  VALUES (
    _wallet_id, _user_id, NULL, 'deposit.confirmed',
    jsonb_build_object(
      'amount', _amount, 'token', upper(_token), 'status', 'confirmed',
      'chain', _chain, 'tx_hash', _tx_hash, 'txid', _tx_hash,
      'log_index', _log_index, 'wallet_address', _wallet_address
    )
  );

  RETURN _tx_id;
END;
$function$;

-- ========== 20260624160033_c89fae3f-229b-4a24-902f-9972c7fb07c9.sql ==========


-- Delete on-chain scanned deposits (those with tx_hash + log_index set).
-- Manual deposits (no tx_hash) are preserved. Wallet balance is independent —
-- the next sync reads the real on-chain balance.
DELETE FROM public.wallet_transactions
 WHERE type = 'deposit'
   AND tx_hash IS NOT NULL
   AND log_index IS NOT NULL;

-- Also clear the matching activity log entries so the wallet activity feed
-- doesn't reference the deleted rows.
DELETE FROM public.wallet_activity
 WHERE action = 'deposit.confirmed';

-- Reset wallet_chain_state so the next scan walks from the configured
-- lookback window forward and only the EOA-origin transfers get credited.
DELETE FROM public.wallet_chain_state;

-- ========== 20260624160938_b0902aa1-e27b-4164-87cf-dbcefd9bd7ae.sql ==========

DELETE FROM public.wallet_activity
WHERE action = 'deposit.confirmed'
  AND COALESCE(details->>'chain', '') IN ('polygon', 'ethereum', 'base', 'arbitrum', 'optimism');

DELETE FROM public.wallet_transactions
WHERE type = 'deposit'
  AND tx_hash IS NOT NULL
  AND COALESCE(chain, '') IN ('polygon', 'ethereum', 'base', 'arbitrum', 'optimism');

DELETE FROM public.wallet_chain_state
WHERE chain IN ('polygon', 'ethereum', 'base', 'arbitrum', 'optimism');

-- ========== 20260624161648_06edbf4c-946b-40db-bee0-73ae05b95b18.sql ==========


ALTER TABLE public.wallet_transactions
  ADD COLUMN IF NOT EXISTS from_address text;

CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid,
  _amount numeric,
  _token text,
  _chain text,
  _tx_hash text,
  _log_index integer,
  _from_address text DEFAULT NULL
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _user_id uuid;
  _wallet_address text;
  _tx_id uuid;
BEGIN
  SELECT user_id, address INTO _user_id, _wallet_address
  FROM public.wallets WHERE id = _wallet_id;
  IF _user_id IS NULL THEN RAISE EXCEPTION 'wallet not found'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.wallet_transactions
    WHERE wallet_id = _wallet_id
      AND type = 'deposit'
      AND chain = _chain
      AND tx_hash = _tx_hash
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.wallet_transactions
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index, to_address, from_address)
  VALUES
    (_wallet_id, _user_id, 'deposit', upper(_token), _amount, 'confirmed', _tx_hash, _chain, _log_index, _wallet_address, _from_address)
  ON CONFLICT DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN RETURN NULL; END IF;

  INSERT INTO public.wallet_activity(wallet_id, user_id, actor_id, action, details)
  VALUES (
    _wallet_id, _user_id, NULL, 'deposit.confirmed',
    jsonb_build_object(
      'amount', _amount,
      'token', upper(_token),
      'status', 'confirmed',
      'chain', _chain,
      'tx_hash', _tx_hash,
      'txid', _tx_hash,
      'log_index', _log_index,
      'from_address', _from_address,
      'wallet_address', _wallet_address
    )
  );

  RETURN _tx_id;
END;
$function$;

-- ========== 20260624161713_4a334624-a456-4eeb-ac38-cc3f02fc22cd.sql ==========


REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer, text) TO service_role;

-- ========== 20260624165926_0b3329f8-1a61-42c7-adb5-0c6023f888e5.sql ==========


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

-- ========== 20260625070718_fd25a516-125c-419e-80ea-9eee569c1104.sql ==========

CREATE OR REPLACE FUNCTION public.seed_paper_wallets(_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  w_count int;
  w_id uuid;
  starter jsonb[] := array[
    '{"label":"Prime Maker","address":"0x7Aa10000000000000000000000000000000091Bd","role":"Maker","balance":500000}'::jsonb,
    '{"label":"Edge Liquidity","address":"0x12F00000000000000000000000000000000044Ac","role":"Maker","balance":250000}'::jsonb,
    '{"label":"Directional Alpha","address":"0x9Cd000000000000000000000000000000002Ef0","role":"Taker","balance":100000}'::jsonb
  ];
  spec jsonb;
begin
  -- Only check for existing PAPER wallets; users may already have live wallets.
  select count(*) into w_count from public.wallets where user_id = _user_id and paper_mode = true;
  if w_count > 0 then return; end if;

  foreach spec in array starter loop
    insert into public.wallets (user_id, label, address, role, balance, paper_mode, api_status)
    values (_user_id, spec->>'label',
            -- Make paper addresses unique per user to avoid global address collisions
            spec->>'address' || substr(replace(_user_id::text,'-',''),1,6),
            (spec->>'role')::wallet_role,
            (spec->>'balance')::numeric, true, 'Healthy')
    returning id into w_id;
    insert into public.strategy_settings (wallet_id, mode)
    values (w_id, case when spec->>'label' = 'Directional Alpha' then 'directional'::engine_mode
                       else 'delta_neutral'::engine_mode end);
  end loop;
end$function$;

-- ========== 20260625073312_13d894eb-df57-46b8-827b-96a693a1b422.sql ==========


-- Update seed_paper_wallets to also seed balance_usdc
CREATE OR REPLACE FUNCTION public.seed_paper_wallets(_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  w_count int;
  w_id uuid;
  starter jsonb[] := array[
    '{"label":"Prime Maker","address":"0x7Aa10000000000000000000000000000000091Bd","role":"Maker","balance":10000}'::jsonb,
    '{"label":"Edge Liquidity","address":"0x12F00000000000000000000000000000000044Ac","role":"Maker","balance":10000}'::jsonb,
    '{"label":"Directional Alpha","address":"0x9Cd000000000000000000000000000000002Ef0","role":"Taker","balance":10000}'::jsonb
  ];
  spec jsonb;
begin
  select count(*) into w_count from public.wallets where user_id = _user_id and paper_mode = true;
  if w_count > 0 then return; end if;

  foreach spec in array starter loop
    insert into public.wallets (user_id, label, address, role, balance, balance_usdc, paper_mode, api_status)
    values (_user_id, spec->>'label',
            spec->>'address' || substr(replace(_user_id::text,'-',''),1,6),
            (spec->>'role')::wallet_role,
            (spec->>'balance')::numeric,
            (spec->>'balance')::numeric,
            true, 'Healthy')
    returning id into w_id;
    insert into public.strategy_settings (wallet_id, mode)
    values (w_id, case when spec->>'label' = 'Directional Alpha' then 'directional'::engine_mode
                       else 'delta_neutral'::engine_mode end);
  end loop;
end$function$;

-- Backfill: any existing paper wallet with zero/null balance_usdc gets its `balance` mirrored
UPDATE public.wallets
   SET balance_usdc = COALESCE(NULLIF(balance_usdc, 0), balance, 10000)
 WHERE paper_mode = true
   AND (balance_usdc IS NULL OR balance_usdc = 0);

-- ========== 20260625082233_5784c706-0c5a-40a9-911a-8eaedfee51f5.sql ==========

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.external_fills; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.strategy_settings; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.rewards; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.risk_events; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.system_logs; EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

-- ========== 20260625082449_231a1002-9e43-4bf5-850e-ee204ce2453d.sql ==========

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

-- ========== 20260625162046_9d609e52-73e5-4819-8a30-3b3a8fb0e689.sql ==========


-- 1. Fix paper flag bug in fill_trade_and_settle (inherit from order)
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(_order_id uuid, _external_trade_id text, _side order_side, _price numeric, _size numeric, _fee_usdc numeric, _token_id text, _new_filled numeric, _new_status order_status)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, 0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc)
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  IF _trade_id IS NULL THEN
    RETURN NULL;
  END IF;

  _cost := _price * _size + _fee_usdc;

  IF _side = 'BUY' THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) - _cost,
           updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  -- Position lookup: token_id must match exactly (no NULL collapse)
  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id = _o.wallet_id
     AND market_id = _o.market_id
     AND side = _position_side
     AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome);
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome);
    END IF;
  END IF;

  UPDATE public.orders
     SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $function$;

-- Backfill existing paper trades misflagged as live
UPDATE public.trades t SET paper = o.paper
  FROM public.orders o
 WHERE t.order_id = o.id
   AND t.paper IS DISTINCT FROM o.paper;

-- 2. Dedup paper wallets: keep most-active per (user_id, label), reparent FKs, delete rest
WITH ranked AS (
  SELECT id, user_id, label,
         row_number() OVER (PARTITION BY user_id, label ORDER BY (
           (SELECT count(*) FROM public.orders o WHERE o.wallet_id = w.id)
         ) DESC, created_at ASC) rn
  FROM public.wallets w
  WHERE paper_mode = true
),
keepers AS (
  SELECT user_id, label, id AS keeper_id FROM ranked WHERE rn = 1
),
losers AS (
  SELECT r.id AS loser_id, k.keeper_id
  FROM ranked r JOIN keepers k ON k.user_id = r.user_id AND k.label = r.label
  WHERE r.rn > 1
)
SELECT 1;

-- Reparent FK rows from losers to keepers
DO $$
DECLARE _row record;
BEGIN
  FOR _row IN
    WITH ranked AS (
      SELECT id, user_id, label,
             row_number() OVER (PARTITION BY user_id, label ORDER BY (
               (SELECT count(*) FROM public.orders o WHERE o.wallet_id = w.id)
             ) DESC, created_at ASC) rn
      FROM public.wallets w
      WHERE paper_mode = true
    ),
    keepers AS (SELECT user_id, label, id AS keeper_id FROM ranked WHERE rn = 1)
    SELECT r.id AS loser_id, k.keeper_id
    FROM ranked r JOIN keepers k ON k.user_id = r.user_id AND k.label = r.label
    WHERE r.rn > 1
  LOOP
    UPDATE public.orders SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    UPDATE public.trades SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    UPDATE public.rewards SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    UPDATE public.wallet_activity SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    UPDATE public.wallet_transactions SET wallet_id = _row.keeper_id WHERE wallet_id = _row.loser_id;
    DELETE FROM public.strategy_settings WHERE wallet_id = _row.loser_id;
    DELETE FROM public.positions WHERE wallet_id = _row.loser_id;
    DELETE FROM public.wallets WHERE id = _row.loser_id;
  END LOOP;
END $$;

-- Prevent future duplicates
CREATE UNIQUE INDEX IF NOT EXISTS wallets_user_paper_label_uniq
  ON public.wallets (user_id, label)
  WHERE paper_mode = true;

-- Update seeder to be conflict-safe
CREATE OR REPLACE FUNCTION public.seed_paper_wallets(_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  w_count int;
  w_id uuid;
  starter jsonb[] := array[
    '{"label":"Prime Maker","address":"0x7Aa10000000000000000000000000000000091Bd","role":"Maker","balance":10000}'::jsonb,
    '{"label":"Edge Liquidity","address":"0x12F00000000000000000000000000000000044Ac","role":"Maker","balance":10000}'::jsonb,
    '{"label":"Directional Alpha","address":"0x9Cd000000000000000000000000000000002Ef0","role":"Taker","balance":10000}'::jsonb
  ];
  spec jsonb;
begin
  select count(*) into w_count from public.wallets where user_id = _user_id and paper_mode = true;
  if w_count >= 3 then return; end if;

  foreach spec in array starter loop
    insert into public.wallets (user_id, label, address, role, balance, balance_usdc, paper_mode, api_status)
    values (_user_id, spec->>'label',
            spec->>'address' || substr(replace(_user_id::text,'-',''),1,6),
            (spec->>'role')::wallet_role,
            (spec->>'balance')::numeric,
            (spec->>'balance')::numeric,
            true, 'Healthy')
    on conflict (user_id, label) where paper_mode = true do nothing
    returning id into w_id;

    if w_id is not null then
      insert into public.strategy_settings (wallet_id, mode)
      values (w_id, case when spec->>'label' = 'Directional Alpha' then 'directional'::engine_mode
                         else 'delta_neutral'::engine_mode end)
      on conflict (wallet_id) do nothing;
    end if;
  end loop;
end$function$;

-- 3. Add exit-rule columns to strategy_settings
ALTER TABLE public.strategy_settings
  ADD COLUMN IF NOT EXISTS take_profit_bps integer NOT NULL DEFAULT 300,
  ADD COLUMN IF NOT EXISTS stop_loss_bps integer NOT NULL DEFAULT 500,
  ADD COLUMN IF NOT EXISTS max_inventory_usdc numeric NOT NULL DEFAULT 2000;

-- 6. Backfill positions.token_id from latest trade where NULL
UPDATE public.positions p
   SET token_id = sub.token_id
  FROM (
    SELECT DISTINCT ON (wallet_id, market_id) wallet_id, market_id, token_id
      FROM public.trades
     WHERE token_id IS NOT NULL
     ORDER BY wallet_id, market_id, executed_at DESC
  ) sub
 WHERE p.token_id IS NULL
   AND p.wallet_id = sub.wallet_id
   AND p.market_id = sub.market_id;

-- Unique index per (wallet, market, side, token_id) — NULLs distinct via coalesce expression
CREATE UNIQUE INDEX IF NOT EXISTS positions_wallet_market_token_uniq
  ON public.positions (wallet_id, market_id, side, COALESCE(token_id, ''));

-- 7. Add created_at to trades (separate from executed_at)
ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

UPDATE public.trades SET created_at = executed_at WHERE created_at IS DISTINCT FROM executed_at AND executed_at IS NOT NULL;

-- ========== 20260625165342_eb4378df-dda1-434c-81f6-a279c972d8fb.sql ==========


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

-- ========== 20260625195935_5324efbb-9f1f-4f14-92de-81f4d985e3bb.sql ==========

ALTER TABLE public.rewards ADD COLUMN IF NOT EXISTS sigma numeric NOT NULL DEFAULT 0;

-- ========== 20260625200407_1275b058-0eeb-4ea8-a5b5-37af9718d7b5.sql ==========

CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid,
  _external_trade_id text,
  _side order_side,
  _price numeric,
  _size numeric,
  _fee_usdc numeric,
  _token_id text,
  _new_filled numeric,
  _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _pnl numeric := 0;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1
      FROM public.wallets w
      WHERE w.id = _o.wallet_id
        AND w.user_id = auth.uid()
    ) THEN
      RAISE EXCEPTION 'forbidden';
    END IF;
  END IF;

  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  )
  VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  IF _trade_id IS NULL THEN
    RETURN NULL;
  END IF;

  _cost := _price * _size + _fee_usdc;

  IF _side = 'BUY' THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) - _cost,
           updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id = _o.wallet_id
     AND market_id = _o.market_id
     AND side = _position_side
     AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);

    UPDATE public.trades
       SET pnl = _pnl
     WHERE id = _trade_id;

    UPDATE public.wallets
       SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome);
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome);
    END IF;
  END IF;

  UPDATE public.orders
     SET filled = _new_filled,
         status = _new_status,
         updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $function$;

REVOKE ALL ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) TO service_role;

REVOKE EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_paper_wallets(uuid) TO service_role;

GRANT EXECUTE ON FUNCTION public.ensure_my_paper_wallets() TO authenticated;

-- ========== 20260626000001_fix_paper_pnl_tracking.sql ==========

-- ============================================================
-- Fix paper trading PnL tracking (3 bugs):
--
-- Fix 1: fill_trade_and_settle was inserting pnl=0 on every
--        trade. Now calculates realized pnl on SELL as:
--          (fill_price - avg_cost) × size
--
-- Fix 3: wallets.pnl_24h was never updated after seeding.
--        Now incremented on each SELL settlement so per-wallet
--        cards show a live cumulative gain/loss.
-- ============================================================

CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid,
  _external_trade_id text,
  _side order_side,
  _price numeric,
  _size numeric,
  _fee_usdc numeric,
  _token_id text,
  _new_filled numeric,
  _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  -- Insert trade row; pnl starts at 0 and is patched below for SELLs
  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  )
  VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  -- Duplicate trade (already settled) — skip quietly
  IF _trade_id IS NULL THEN
    RETURN NULL;
  END IF;

  _cost := _price * _size + _fee_usdc;

  -- ── Wallet balance update ──────────────────────────────────
  IF _side = 'BUY' THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) - _cost,
           updated_at   = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc,
           updated_at   = now()
     WHERE id = _o.wallet_id;
  END IF;

  -- ── Position lookup (token_id exact match) ─────────────────
  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id  = _o.wallet_id
     AND market_id  = _o.market_id
     AND side       = _position_side
     AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  -- ── FIX 1 + FIX 3: Realized PnL on SELL ──────────────────
  -- Calculate before reducing position so avg_price is still the cost basis.
  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);

    -- Patch the trade row with the real pnl
    UPDATE public.trades
       SET pnl = _pnl
     WHERE id  = _trade_id;

    -- Accumulate on the wallet so per-wallet cards stay current
    UPDATE public.wallets
       SET pnl_24h    = COALESCE(pnl_24h, 0) + _pnl,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  -- ── Position update ────────────────────────────────────────
  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(
               ((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric,
               4
             ),
             outcome    = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome);
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity   = GREATEST(quantity - _size, 0),
             outcome    = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      -- SELL without a prior BUY position — insert a zero position (no cost basis)
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome);
    END IF;
  END IF;

  -- ── Order status update ────────────────────────────────────
  UPDATE public.orders
     SET filled     = _new_filled,
         status     = _new_status,
         updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $function$;

-- ========== 20260626000002_rewards_volatility_columns.sql ==========

-- M6b Volatility Monitor: add σ, loss function L, and objective columns to rewards.
-- σ  = std-dev of log-returns computed from the rolling midpoint window.
-- L  = σ · q · |m − p|   (adverse-selection loss estimate)
-- objective = R − L       (the value the strategy actually maximises)

ALTER TABLE public.rewards
  ADD COLUMN IF NOT EXISTS sigma     numeric(10,6) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS loss_score numeric(10,6) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS objective  numeric(10,6) NOT NULL DEFAULT 0;

-- ========== 20260629092429_3f03275d-ea94-4194-ac00-2be78bf0be12.sql ==========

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

-- ========== 20260629093355_f86d981b-6213-48e2-ade2-8e7745c0eea9.sql ==========

CREATE OR REPLACE FUNCTION public.credit_unclaimed_rewards()
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _total numeric := 0;
  _row record;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;

  FOR _row IN
    SELECT r.wallet_id, SUM(GREATEST(r.total, 0))::numeric AS amt
    FROM public.rewards r
    JOIN public.wallets w ON w.id = r.wallet_id
    WHERE w.user_id = _uid
      AND r.claimed_at IS NULL
      AND r.total > 0
    GROUP BY r.wallet_id
  LOOP
    IF _row.amt > 0 THEN
      UPDATE public.wallets
         SET balance_usdc = COALESCE(balance_usdc, 0) + _row.amt,
             updated_at = now()
       WHERE id = _row.wallet_id;

      UPDATE public.rewards
         SET claimed_at = now()
       WHERE wallet_id = _row.wallet_id
         AND claimed_at IS NULL;

      _total := _total + _row.amt;
    END IF;
  END LOOP;

  RETURN _total;
END;
$$;

GRANT EXECUTE ON FUNCTION public.credit_unclaimed_rewards() TO authenticated;

-- ========== 20260630141223_520231e9-81c5-44d7-a7a1-0e787ca57c28.sql ==========


-- T1: positions lifecycle columns
ALTER TABLE public.positions
  ADD COLUMN IF NOT EXISTS entry_time timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS closed_at  timestamptz,
  ADD COLUMN IF NOT EXISTS status     text NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS last_mark  numeric,
  ADD COLUMN IF NOT EXISTS last_mark_at timestamptz;

CREATE INDEX IF NOT EXISTS positions_status_idx ON public.positions(status);

-- T6: separate reward accrual from trading cash
ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS rewards_usdc numeric NOT NULL DEFAULT 0;

-- T3: fill_trade_and_settle: stamp closed_at / status when quantity reaches 0
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid, _external_trade_id text, _side order_side,
  _price numeric, _size numeric, _fee_usdc numeric, _token_id text,
  _new_filled numeric, _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _pnl numeric := 0;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  ) VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;
  IF _trade_id IS NULL THEN RETURN NULL; END IF;

  _cost := _price * _size + _fee_usdc;
  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
     AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
    UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
    UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome = COALESCE(outcome, _o.outcome),
             status = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, entry_time, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome, now(), 'open');
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             outcome = COALESCE(outcome, _o.outcome),
             status = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, entry_time, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome, now(), 'closed');
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;

-- T6: route reward sweeps to rewards_usdc, not balance_usdc
CREATE OR REPLACE FUNCTION public.credit_unclaimed_rewards()
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _total numeric := 0;
  _row record;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  FOR _row IN
    SELECT r.wallet_id, SUM(GREATEST(r.total, 0))::numeric AS amt
    FROM public.rewards r JOIN public.wallets w ON w.id = r.wallet_id
    WHERE w.user_id = _uid AND r.claimed_at IS NULL AND r.total > 0
    GROUP BY r.wallet_id
  LOOP
    IF _row.amt > 0 THEN
      UPDATE public.wallets
         SET rewards_usdc = COALESCE(rewards_usdc, 0) + _row.amt,
             updated_at = now()
       WHERE id = _row.wallet_id;
      UPDATE public.rewards SET claimed_at = now()
       WHERE wallet_id = _row.wallet_id AND claimed_at IS NULL;
      _total := _total + _row.amt;
    END IF;
  END LOOP;
  RETURN _total;
END;
$function$;

-- T2: bulk mark-to-market helper (one round trip per tick instead of N updates)
CREATE OR REPLACE FUNCTION public.mark_positions(_marks jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _uid uuid := auth.uid(); _updated int := 0;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  WITH input AS (
    SELECT (x->>'wallet_id')::uuid AS wallet_id,
           (x->>'market_id')::uuid AS market_id,
           (x->>'token_id')::text  AS token_id,
           (x->>'mark')::numeric   AS mark
    FROM jsonb_array_elements(_marks) AS x
  ), upd AS (
    UPDATE public.positions p
       SET last_mark = i.mark, last_mark_at = now()
      FROM input i, public.wallets w
     WHERE p.wallet_id = i.wallet_id
       AND p.market_id = i.market_id
       AND p.token_id IS NOT DISTINCT FROM i.token_id
       AND p.wallet_id = w.id
       AND w.user_id = _uid
       AND p.quantity > 0
    RETURNING 1
  )
  SELECT count(*) INTO _updated FROM upd;
  RETURN _updated;
END;
$function$;

-- ========== 20260630153512_58ecf40f-4995-444f-bddb-e0e67c963ea2.sql ==========


ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS strategy text DEFAULT 'delta_neutral';

ALTER TABLE public.positions
  ADD COLUMN IF NOT EXISTS strategy text NOT NULL DEFAULT 'delta_neutral';

CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid, _external_trade_id text, _side order_side,
  _price numeric, _size numeric, _fee_usdc numeric, _token_id text,
  _new_filled numeric, _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _strategy   text;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  _strategy := COALESCE(_o.strategy, 'delta_neutral');

  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  ) VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;
  IF _trade_id IS NULL THEN RETURN NULL; END IF;

  _cost := _price * _size + _fee_usdc;
  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
     AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
    UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
    UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, _size, _price,
        _token_id, _o.outcome, now(), 'open', _strategy
      );
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = GREATEST(quantity - _size, 0),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, 0, 0,
        _token_id, _o.outcome, now(), 'closed', _strategy
      );
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;

-- ========== 20260630235959_server_tick_worker.sql ==========

-- Migration: server-side tick worker support
-- Adds _user_id parameter overloads to credit_unclaimed_rewards and mark_positions
-- so the service-role admin client can call them on behalf of a specific user
-- (bypassing auth.uid() which returns NULL when called outside a user JWT context).
--
-- Both new functions coexist with their zero-arg / original originals via PostgreSQL
-- overloading. Existing calls from authenticated users continue to work unchanged.

-- ── credit_unclaimed_rewards overload (accepts explicit user id) ──────────────
CREATE OR REPLACE FUNCTION public.credit_unclaimed_rewards(_user_id uuid DEFAULT NULL)
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := COALESCE(_user_id, auth.uid());
  _total numeric := 0;
  _row record;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  FOR _row IN
    SELECT r.wallet_id, SUM(GREATEST(r.total, 0))::numeric AS amt
    FROM public.rewards r JOIN public.wallets w ON w.id = r.wallet_id
    WHERE w.user_id = _uid AND r.claimed_at IS NULL AND r.total > 0
    GROUP BY r.wallet_id
  LOOP
    IF _row.amt > 0 THEN
      UPDATE public.wallets
         SET rewards_usdc = COALESCE(rewards_usdc, 0) + _row.amt,
             updated_at = now()
       WHERE id = _row.wallet_id;
      UPDATE public.rewards SET claimed_at = now()
       WHERE wallet_id = _row.wallet_id AND claimed_at IS NULL;
      _total := _total + _row.amt;
    END IF;
  END LOOP;
  RETURN _total;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.credit_unclaimed_rewards(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.credit_unclaimed_rewards(uuid) TO service_role;


-- ── mark_positions overload (accepts explicit user id) ────────────────────────
CREATE OR REPLACE FUNCTION public.mark_positions(_marks jsonb, _user_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _uid uuid := COALESCE(_user_id, auth.uid()); _updated int := 0;
BEGIN
  IF _uid IS NULL THEN RETURN 0; END IF;
  WITH input AS (
    SELECT (x->>'wallet_id')::uuid AS wallet_id,
           (x->>'market_id')::uuid AS market_id,
           (x->>'token_id')::text  AS token_id,
           (x->>'mark')::numeric   AS mark
    FROM jsonb_array_elements(_marks) AS x
  ), upd AS (
    UPDATE public.positions p
       SET last_mark = i.mark, last_mark_at = now()
      FROM input i, public.wallets w
     WHERE p.wallet_id = i.wallet_id
       AND p.market_id = i.market_id
       AND p.token_id IS NOT DISTINCT FROM i.token_id
       AND p.wallet_id = w.id
       AND w.user_id = _uid
       AND p.quantity > 0
    RETURNING 1
  )
  SELECT count(*) INTO _updated FROM upd;
  RETURN _updated;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.mark_positions(jsonb, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_positions(jsonb, uuid) TO service_role;


-- ── pg_cron schedule (optional; skipped safely if extensions missing) ────────
-- Local/dev: paper ticks run from the app (/api/public/paper-tick) or browser.
-- Nested dollar-quotes use $outer$ / $job$ so this is valid inside SQL editors.
DO $outer$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
  AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    BEGIN
      PERFORM cron.unschedule('paper-trading-tick');
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    -- Placeholder URL — update if you enable pg_cron against your own host.
    PERFORM cron.schedule(
      'paper-trading-tick',
      '* * * * *',
      $job$SELECT 1$job$
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL; -- extensions not available on free tier / local — ignore
END $outer$;

-- ========== 20260701000001_add_strategy_to_positions.sql ==========

-- Task 9: Record which trading strategy (delta_neutral / directional) opened each order/position.
--
-- The strategy value flows: paper-trading engine → orders.strategy → fill_trade_and_settle
-- → positions.strategy (only on initial BUY INSERT — never overwritten on UPDATE/SELL
-- so the column always reflects the mode that was active when the position was opened).

-- 1. Extend orders to carry the originating strategy name
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS strategy text DEFAULT 'delta_neutral';

-- 2. Extend positions with strategy; default existing rows to delta_neutral
ALTER TABLE public.positions
  ADD COLUMN IF NOT EXISTS strategy text NOT NULL DEFAULT 'delta_neutral';

-- 3. Rebuild fill_trade_and_settle to propagate orders.strategy → positions.strategy
--    on the two INSERT paths (open BUY and defensive closed SELL).
--    UPDATE paths are intentionally left alone — strategy reflects open time, not close time.
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid, _external_trade_id text, _side order_side,
  _price numeric, _size numeric, _fee_usdc numeric, _token_id text,
  _new_filled numeric, _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _strategy   text;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  -- Resolve the strategy to stamp on new positions.
  _strategy := COALESCE(_o.strategy, 'delta_neutral');

  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  ) VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;
  IF _trade_id IS NULL THEN RETURN NULL; END IF;

  _cost := _price * _size + _fee_usdc;
  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
     AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
    UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
    UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      -- Position exists: accumulate quantity/avg_price; strategy is already set from open time.
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      -- New position: stamp strategy from the originating order.
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, _size, _price,
        _token_id, _o.outcome, now(), 'open', _strategy
      );
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = GREATEST(quantity - _size, 0),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      -- Defensive path: sell with no matching position (should not happen in normal flow).
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, 0, 0,
        _token_id, _o.outcome, now(), 'closed', _strategy
      );
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;

-- ========== 20260701153401_3a8b8461-16ce-489a-86a5-ff3898e41ea5.sql ==========

CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(_order_id uuid, _external_trade_id text, _side order_side, _price numeric, _size numeric, _fee_usdc numeric, _token_id text, _new_filled numeric, _new_status order_status)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _strategy   text;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF _side IS DISTINCT FROM _o.side THEN
    RAISE EXCEPTION 'settlement side mismatch for order %', _order_id;
  END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  _strategy := COALESCE(_o.strategy, 'delta_neutral');

  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
     AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'SELL' THEN
    IF NOT FOUND OR COALESCE(_existing.quantity, 0) <= 0 THEN
      RAISE EXCEPTION 'sell rejected: no open position for token %', _token_id;
    END IF;
    IF _size > COALESCE(_existing.quantity, 0) + 1e-6 THEN
      RAISE EXCEPTION 'sell rejected: size exceeds position quantity';
    END IF;
    IF _strategy = 'delta_neutral' AND _price < COALESCE(_existing.avg_price, 0) THEN
      RAISE EXCEPTION 'delta-neutral sell rejected: price below average cost';
    END IF;
  END IF;

  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  ) VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;
  IF _trade_id IS NULL THEN RETURN NULL; END IF;

  _cost := _price * _size + _fee_usdc;
  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
    UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
    UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, _size, _price,
        _token_id, _o.outcome, now(), 'open', _strategy
      );
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = GREATEST(quantity - _size, 0),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;

-- ========== 20260703204547_e52250dd-109a-44ee-a257-2af39e72a286.sql ==========

-- Harden fill_trade_and_settle: block BUYs that would overdraw the wallet,
-- add position lookup even when strategy is directional (no-op for those),
-- and keep all existing SELL guards intact.
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid, _external_trade_id text, _side order_side,
  _price numeric, _size numeric, _fee_usdc numeric, _token_id text,
  _new_filled numeric, _new_status order_status
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _strategy   text;
  _cash       numeric;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF _side IS DISTINCT FROM _o.side THEN
    RAISE EXCEPTION 'settlement side mismatch for order %', _order_id;
  END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  _strategy := COALESCE(_o.strategy, 'delta_neutral');

  -- ── HARD CASH GUARD (BUY only) ────────────────────────────────────────
  -- Prevents wallets from going negative. Applies to paper AND live orders;
  -- live orders should never trip this because Polymarket rejects them first,
  -- but this is the last line of defense.
  IF _side = 'BUY' THEN
    SELECT COALESCE(balance_usdc, 0) INTO _cash
      FROM public.wallets WHERE id = _o.wallet_id FOR UPDATE;
    _cost := _price * _size + COALESCE(_fee_usdc, 0);
    IF _cash < _cost - 1e-6 THEN
      RAISE EXCEPTION 'insufficient_paper_balance: wallet % has $% but BUY needs $%',
        _o.wallet_id, _cash, _cost;
    END IF;
  END IF;

  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
     AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'SELL' THEN
    IF NOT FOUND OR COALESCE(_existing.quantity, 0) <= 0 THEN
      RAISE EXCEPTION 'sell rejected: no open position for token %', _token_id;
    END IF;
    IF _size > COALESCE(_existing.quantity, 0) + 1e-6 THEN
      RAISE EXCEPTION 'sell rejected: size exceeds position quantity';
    END IF;
    -- Delta-neutral still enforces "never below cost" at the RPC boundary;
    -- the engine's aged-exit path uses strategy='directional' when it wants
    -- to close a stuck position at a small loss to recycle capital.
    IF _strategy = 'delta_neutral' AND _price < COALESCE(_existing.avg_price, 0) THEN
      RAISE EXCEPTION 'delta-neutral sell rejected: price below average cost';
    END IF;
  END IF;

  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  ) VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, COALESCE(_fee_usdc, 0)
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;
  IF _trade_id IS NULL THEN RETURN NULL; END IF;

  _cost := _price * _size + COALESCE(_fee_usdc, 0);
  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - COALESCE(_fee_usdc, 0), updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
    UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
    UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, _size, _price,
        _token_id, _o.outcome, now(), 'open', _strategy
      );
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = GREATEST(quantity - _size, 0),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;

-- ========== 20260703204614_51f2b27b-f24b-4b1e-8a37-db1036635715.sql ==========

ALTER TABLE public.strategy_settings
  ADD COLUMN IF NOT EXISTS entry_fill_secs   integer DEFAULT 30,
  ADD COLUMN IF NOT EXISTS close_after_secs  integer DEFAULT 15,
  ADD COLUMN IF NOT EXISTS markets_per_tick  integer DEFAULT 5,
  ADD COLUMN IF NOT EXISTS deploy_fraction   numeric DEFAULT 0.65;

-- ========== 20260704120000_tunable_engine_knobs.sql ==========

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

-- ========== 20260704130000_no_negative_cash.sql ==========

-- No-negative-cash guard + RPC re-assert.
--
-- 1) Paper BUY settles now RAISE when the wallet lacks the cash, so paper
--    balances can never go negative and every "how did it buy with no money?"
--    becomes a visible settle error instead of silent equity corruption.
-- 2) Re-asserts the CURRENT full fill_trade_and_settle body — if the deployed
--    database was still running an older version (pnl tracking drifted across
--    7 historical versions), this replaces it.
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(_order_id uuid, _external_trade_id text, _side order_side, _price numeric, _size numeric, _fee_usdc numeric, _token_id text, _new_filled numeric, _new_status order_status)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _strategy   text;
  _bal        numeric;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF _side IS DISTINCT FROM _o.side THEN
    RAISE EXCEPTION 'settlement side mismatch for order %', _order_id;
  END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  _strategy := COALESCE(_o.strategy, 'delta_neutral');
  _cost := _price * _size + _fee_usdc;

  -- ── No-negative-cash guard (paper): a BUY must be fully funded ──
  IF _side = 'BUY' AND COALESCE(_o.paper, false) THEN
    SELECT balance_usdc INTO _bal FROM public.wallets WHERE id = _o.wallet_id FOR UPDATE;
    IF COALESCE(_bal, 0) < _cost THEN
      RAISE EXCEPTION 'insufficient paper balance: have %, need %', COALESCE(_bal, 0), _cost;
    END IF;
  END IF;

  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
     AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;

  IF _side = 'SELL' THEN
    IF NOT FOUND OR COALESCE(_existing.quantity, 0) <= 0 THEN
      RAISE EXCEPTION 'sell rejected: no open position for token %', _token_id;
    END IF;
    IF _size > COALESCE(_existing.quantity, 0) + 1e-6 THEN
      RAISE EXCEPTION 'sell rejected: size exceeds position quantity';
    END IF;
    IF _strategy = 'delta_neutral' AND _price < COALESCE(_existing.avg_price, 0) THEN
      RAISE EXCEPTION 'delta-neutral sell rejected: price below average cost';
    END IF;
  END IF;

  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  ) VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;
  IF _trade_id IS NULL THEN RETURN NULL; END IF;

  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
    UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
    UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, _size, _price,
        _token_id, _o.outcome, now(), 'open', _strategy
      );
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity  = GREATEST(quantity - _size, 0),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;

-- ========== 20260704140000_remove_dn_sell_limit.sql ==========

-- Create migration to update public.fill_trade_and_settle function
-- Removes the check that prevents selling below average cost for 'delta_neutral' strategy,
-- allowing buy and sell strategy records to match and work identically.

CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(_order_id uuid, _external_trade_id text, _side order_side, _price numeric, _size numeric, _fee_usdc numeric, _token_id text, _new_filled numeric, _new_status order_status)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 AS $function$
 DECLARE
   _o          public.orders%ROWTYPE;
   _trade_id   uuid;
   _cost       numeric;
   _pnl        numeric := 0;
   _existing   public.positions%ROWTYPE;
   _position_side public.order_side := 'BUY';
   _strategy   text;
   _bal        numeric;
 BEGIN
   SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;
 
   IF _side IS DISTINCT FROM _o.side THEN
     RAISE EXCEPTION 'settlement side mismatch for order %', _order_id;
   END IF;
 
   IF COALESCE(auth.role(), '') <> 'service_role' THEN
     IF auth.uid() IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.wallets w
       WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
     ) THEN RAISE EXCEPTION 'forbidden'; END IF;
   END IF;
 
   _strategy := COALESCE(_o.strategy, 'delta_neutral');
   _cost := _price * _size + _fee_usdc;
 
   -- ── No-negative-cash guard (paper): a BUY must be fully funded ──
   IF _side = 'BUY' AND COALESCE(_o.paper, false) THEN
     SELECT balance_usdc INTO _bal FROM public.wallets WHERE id = _o.wallet_id FOR UPDATE;
     IF COALESCE(_bal, 0) < _cost THEN
       RAISE EXCEPTION 'insufficient paper balance: have %, need %', COALESCE(_bal, 0), _cost;
     END IF;
   END IF;
 
   SELECT * INTO _existing FROM public.positions
    WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
      AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
    FOR UPDATE;
 
   IF _side = 'SELL' THEN
     IF NOT FOUND OR COALESCE(_existing.quantity, 0) <= 0 THEN
       RAISE EXCEPTION 'sell rejected: no open position for token %', _token_id;
     END IF;
     IF _size > COALESCE(_existing.quantity, 0) + 1e-6 THEN
       RAISE EXCEPTION 'sell rejected: size exceeds position quantity';
     END IF;
     -- (Removed delta-neutral sell below average cost check so strategy = delta_neutral sell works like buy)
   END IF;
 
   INSERT INTO public.trades(
     order_id, wallet_id, market_id, side, price, size,
     pnl, paper, external_id, token_id, fee_usdc
   ) VALUES (
     _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
     0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
   )
   ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
   RETURNING id INTO _trade_id;
   IF _trade_id IS NULL THEN RETURN NULL; END IF;
 
   IF _side = 'BUY' THEN
     UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
      WHERE id = _o.wallet_id;
   ELSE
     UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc, updated_at = now()
      WHERE id = _o.wallet_id;
   END IF;
 
   IF _side = 'SELL' AND FOUND AND _existing.avg_price > 0 THEN
     _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
     UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
     UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
      WHERE id = _o.wallet_id;
   END IF;
 
   IF _side = 'BUY' THEN
     IF FOUND THEN
       UPDATE public.positions
          SET quantity  = quantity + _size,
              avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
              outcome   = COALESCE(outcome, _o.outcome),
              status    = 'open',
              closed_at = NULL,
              updated_at = now()
        WHERE id = _existing.id;
     ELSE
       INSERT INTO public.positions(
         wallet_id, market_id, side, quantity, avg_price,
         token_id, outcome, entry_time, status, strategy
       ) VALUES (
         _o.wallet_id, _o.market_id, _position_side, _size, _price,
         _token_id, _o.outcome, now(), 'open', _strategy
       );
     END IF;
   ELSE
     IF FOUND THEN
       UPDATE public.positions
          SET quantity  = GREATEST(quantity - _size, 0),
              outcome   = COALESCE(outcome, _o.outcome),
              status    = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
              closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
              updated_at = now()
        WHERE id = _existing.id;
     END IF;
   END IF;
 
   UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
    WHERE id = _o.id;
   RETURN _trade_id;
 END $function$;

-- ========== 20260704150000_wallet_position_summary_view.sql ==========

-- Create wallet_position_summary view in public schema
-- Calculates the count of distinct topics (markets), total YES shares,
-- total NO shares, and open position counts for YES and NO outcomes per wallet.

CREATE OR REPLACE VIEW public.wallet_position_summary AS
SELECT 
    wallet_id,
    COUNT(DISTINCT market_id) AS open_topics_count,
    COALESCE(SUM(CASE WHEN (UPPER(outcome) = 'YES' OR outcome IS NULL) THEN quantity ELSE 0 END), 0) AS total_yes_shares,
    COALESCE(SUM(CASE WHEN UPPER(outcome) = 'NO' THEN quantity ELSE 0 END), 0) AS total_no_shares,
    COUNT(CASE WHEN (UPPER(outcome) = 'YES' OR outcome IS NULL) THEN 1 END) AS open_yes_positions,
    COUNT(CASE WHEN UPPER(outcome) = 'NO' THEN 1 END) AS open_no_positions
FROM public.positions
WHERE status = 'open' AND quantity > 0
GROUP BY wallet_id;

-- Grant permissions for reading the view
GRANT SELECT ON public.wallet_position_summary TO authenticated;
GRANT SELECT ON public.wallet_position_summary TO service_role;

-- ========== 20260705000000_fix_settle_fn_final.sql ==========

-- FINAL corrected fill_trade_and_settle.
--
-- The 20260704140000 migration (remove DN sell-below-cost limit) accidentally
-- REINTRODUCED the "vanishing position" bug: PL/pgSQL `FOUND` is reset by every
-- SQL statement, so its BUY branch checked a stale FOUND (always true after the
-- wallets UPDATE) and the position-INSERT branch was dead code — first-time buys
-- debited cash but created NO position (this is what previously evaporated
-- ~$27k of inventory).
--
-- This version keeps BOTH intents:
--   • DN sell-below-cost restriction stays REMOVED (per 20260704140000).
--   • `_pos_found` captured immediately after the SELECT (position bug fix) and
--     the paper insufficient-balance guard stay IN (per 20260704130000).
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(_order_id uuid, _external_trade_id text, _side order_side, _price numeric, _size numeric, _fee_usdc numeric, _token_id text, _new_filled numeric, _new_status order_status)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _o          public.orders%ROWTYPE;
  _trade_id   uuid;
  _cost       numeric;
  _pnl        numeric := 0;
  _existing   public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _strategy   text;
  _bal        numeric;
  _pos_found  boolean := false;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found: %', _order_id; END IF;

  IF _side IS DISTINCT FROM _o.side THEN
    RAISE EXCEPTION 'settlement side mismatch for order %', _order_id;
  END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.wallets w
      WHERE w.id = _o.wallet_id AND w.user_id = auth.uid()
    ) THEN RAISE EXCEPTION 'forbidden'; END IF;
  END IF;

  _strategy := COALESCE(_o.strategy, 'delta_neutral');
  _cost := _price * _size + _fee_usdc;

  -- No-negative-cash guard (paper): a BUY must be fully funded.
  IF _side = 'BUY' AND COALESCE(_o.paper, false) THEN
    SELECT balance_usdc INTO _bal FROM public.wallets WHERE id = _o.wallet_id FOR UPDATE;
    IF COALESCE(_bal, 0) < _cost THEN
      RAISE EXCEPTION 'insufficient paper balance: have %, need %', COALESCE(_bal, 0), _cost;
    END IF;
  END IF;

  SELECT * INTO _existing FROM public.positions
   WHERE wallet_id = _o.wallet_id AND market_id = _o.market_id
     AND side = _position_side AND token_id IS NOT DISTINCT FROM _token_id
   FOR UPDATE;
  -- Capture NOW: every later SQL statement resets FOUND (this was the bug).
  _pos_found := FOUND;

  IF _side = 'SELL' THEN
    IF NOT _pos_found OR COALESCE(_existing.quantity, 0) <= 0 THEN
      RAISE EXCEPTION 'sell rejected: no open position for token %', _token_id;
    END IF;
    IF _size > COALESCE(_existing.quantity, 0) + 1e-6 THEN
      RAISE EXCEPTION 'sell rejected: size exceeds position quantity';
    END IF;
    -- (DN sell-below-average-cost restriction intentionally removed —
    --  20260704140000 — so sells work identically to buys.)
  END IF;

  INSERT INTO public.trades(
    order_id, wallet_id, market_id, side, price, size,
    pnl, paper, external_id, token_id, fee_usdc
  ) VALUES (
    _o.id, _o.wallet_id, _o.market_id, _side, _price, _size,
    0, COALESCE(_o.paper, false), _external_trade_id, _token_id, _fee_usdc
  )
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;
  IF _trade_id IS NULL THEN RETURN NULL; END IF;

  IF _side = 'BUY' THEN
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) - _cost, updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'SELL' AND _pos_found AND _existing.avg_price > 0 THEN
    _pnl := ROUND((_price - _existing.avg_price) * _size, 6);
    UPDATE public.trades SET pnl = _pnl WHERE id = _trade_id;
    UPDATE public.wallets SET pnl_24h = COALESCE(pnl_24h, 0) + _pnl, updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF _pos_found THEN
      UPDATE public.positions
         SET quantity  = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(
        wallet_id, market_id, side, quantity, avg_price,
        token_id, outcome, entry_time, status, strategy
      ) VALUES (
        _o.wallet_id, _o.market_id, _position_side, _size, _price,
        _token_id, _o.outcome, now(), 'open', _strategy
      );
    END IF;
  ELSE
    IF _pos_found THEN
      UPDATE public.positions
         SET quantity  = GREATEST(quantity - _size, 0),
             outcome   = COALESCE(outcome, _o.outcome),
             status    = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN GREATEST(quantity - _size, 0) <= 1e-6 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    END IF;
  END IF;

  UPDATE public.orders SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;
  RETURN _trade_id;
END $function$;

-- Also harden the externally-added summary view: run with the CALLER's rights so
-- row-level security on `positions` applies (otherwise any authenticated user
-- could read every wallet's aggregates).
ALTER VIEW public.wallet_position_summary SET (security_invoker = true);

-- ========== 20260709000000_add_reward_rate_columns.sql ==========

-- Reward-market targeting: persist the per-market daily liquidity-reward rate
-- (the `rate_per_day` the Polymarket rewards page sorts by) and an eligibility
-- flag, sourced from the CLOB `sampling-markets` endpoint. The delta-neutral
-- paper engine selects candidates by rewards_daily_rate DESC among enabled rows.
--   rewards_daily_rate = USDC/day pool for the market (max of rewards.rates[])
--   rewards_enabled    = market is currently in the CLOB rewards program

ALTER TABLE public.markets
  ADD COLUMN IF NOT EXISTS rewards_daily_rate numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rewards_enabled    boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS markets_rewards_rate_idx
  ON public.markets (rewards_enabled, rewards_daily_rate DESC);

-- ========== 20260709110711_cec0a7d3-d62f-42a4-b90d-c5ae27775ee6.sql ==========

ALTER TABLE public.markets
  ADD COLUMN IF NOT EXISTS rewards_daily_rate numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rewards_enabled    boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS markets_rewards_rate_idx
  ON public.markets (rewards_enabled, rewards_daily_rate DESC);

-- ========== 20260709180000_fix_deposit_credit_balance.sql ==========

-- Restore ledger credit on deposit + harden token normalization.
-- A later migration dropped the balance_usdc UPDATE from credit_onchain_deposit,
-- so deposits only wrote wallet_transactions rows and never funded the app ledger.
-- refreshOnchainBalances was also overwriting balance_usdc from chain, which could
-- undo optimistic withdraw debits before the on-chain tx confirmed.

CREATE OR REPLACE FUNCTION public.credit_onchain_deposit(
  _wallet_id uuid,
  _amount numeric,
  _token text,
  _chain text,
  _tx_hash text,
  _log_index integer,
  _from_address text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _user_id uuid;
  _wallet_address text;
  _tx_id uuid;
  _token_norm text;
  _credit boolean := false;
BEGIN
  SELECT user_id, address INTO _user_id, _wallet_address
  FROM public.wallets WHERE id = _wallet_id;
  IF _user_id IS NULL THEN RAISE EXCEPTION 'wallet not found'; END IF;

  IF _amount IS NULL OR _amount <= 0 THEN
    RETURN NULL;
  END IF;

  -- Normalize stablecoin labels used by the deposit poller / UI.
  _token_norm := upper(trim(COALESCE(_token, '')));
  IF _token_norm IN ('USDC.E', 'USDC_E', 'BRIDGED USDC', 'POLYMARKET USD', 'PUSD', 'P.USD') THEN
    _token_norm := 'PUSD';
  ELSIF _token_norm = 'USDC' THEN
    _token_norm := 'PUSD'; -- unified app ledger unit
  END IF;

  -- Only credit USDC-family stables into the trading ledger (not USDT).
  -- Polymarket live trading settles in USDC/pUSD on Polygon.
  IF _token_norm = 'PUSD' THEN
    _credit := true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.wallet_transactions
    WHERE wallet_id = _wallet_id
      AND type = 'deposit'
      AND chain = _chain
      AND tx_hash = _tx_hash
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.wallet_transactions
    (wallet_id, user_id, type, token, amount, status, tx_hash, chain, log_index, to_address, from_address)
  VALUES
    (_wallet_id, _user_id, 'deposit', _token_norm, _amount, 'confirmed', _tx_hash, _chain, _log_index, _wallet_address, _from_address)
  ON CONFLICT DO NOTHING
  RETURNING id INTO _tx_id;

  IF _tx_id IS NULL THEN RETURN NULL; END IF;

  IF _credit THEN
    UPDATE public.wallets
      SET balance_usdc = COALESCE(balance_usdc, 0) + _amount,
          balance = COALESCE(balance, 0) + _amount,
          updated_at = now()
      WHERE id = _wallet_id;
  END IF;

  INSERT INTO public.wallet_activity(wallet_id, user_id, actor_id, action, details)
  VALUES (
    _wallet_id, _user_id, NULL, 'deposit.confirmed',
    jsonb_build_object(
      'amount', _amount,
      'token', _token_norm,
      'status', 'confirmed',
      'chain', _chain,
      'tx_hash', _tx_hash,
      'txid', _tx_hash,
      'log_index', _log_index,
      'from_address', _from_address,
      'wallet_address', _wallet_address,
      'credited_ledger', _credit
    )
  );

  RETURN _tx_id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_onchain_deposit(uuid, numeric, text, text, text, integer, text) TO service_role;

-- Fail path: refund pUSD as well as legacy USDC labels.
CREATE OR REPLACE FUNCTION public.fail_wallet_tx(_tx_id uuid, _reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  _tx public.wallet_transactions%ROWTYPE;
BEGIN
  SELECT * INTO _tx
  FROM public.wallet_transactions
  WHERE id = _tx_id AND status = 'pending'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  UPDATE public.wallet_transactions
     SET status = 'failed'
   WHERE id = _tx_id;

  IF _tx.type = 'withdraw' AND upper(COALESCE(_tx.token, '')) IN ('USDC', 'PUSD', 'USDC.E') THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + _tx.amount,
           updated_at = now()
     WHERE id = _tx.wallet_id;
  END IF;
END;
$fn$;

REVOKE EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_wallet_tx(uuid, text) TO service_role;

-- ========== 20260710120000_fill_trade_paper_flag.sql ==========

-- Tag trades.paper from the parent order so paper fills show in paper activity.
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid,
  _external_trade_id text,
  _side order_side,
  _price numeric,
  _size numeric,
  _fee_usdc numeric,
  _token_id text,
  _new_filled numeric,
  _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _is_paper boolean := false;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  _is_paper := COALESCE(_o.paper, false);

  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, 0, _is_paper, _external_trade_id, _token_id, _fee_usdc)
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  IF _trade_id IS NULL THEN
    RETURN NULL;
  END IF;

  _cost := _price * _size + _fee_usdc;

  IF _side = 'BUY' THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) - _cost,
           updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id = _o.wallet_id
     AND market_id = _o.market_id
     AND side = _position_side
     AND (token_id = _token_id OR (token_id IS NULL AND _token_id IS NULL))
   FOR UPDATE;

  IF _side = 'BUY' THEN
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             status = COALESCE(status, 'open'),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome, 'open');
    END IF;
  ELSE
    IF FOUND THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome, 'open');
    END IF;
  END IF;

  UPDATE public.orders
     SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $$;

REVOKE ALL ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) TO service_role;

-- ========== 20260710120000_grant_rewards_usdc_select.sql ==========

-- Fix Paper dashboard $0: grant rewards_usdc (and reassert safe columns) to authenticated.
-- rewards_usdc was added after column-level lockdown and was never granted.

GRANT SELECT (
  id, user_id, label, address, balance, pnl_24h, role, api_status, country,
  created_at, updated_at, paper_mode, network, status,
  balance_usdc, balance_yes, balance_no, source, rewards_usdc
) ON public.wallets TO authenticated;

GRANT UPDATE (
  label, role, status, api_status, country, network, balance_usdc,
  balance_yes, balance_no, pnl_24h, rewards_usdc, updated_at, balance
) ON public.wallets TO authenticated;

REVOKE SELECT (encrypted_private_key) ON public.wallets FROM authenticated, anon;

DO $$
BEGIN
  EXECUTE 'REVOKE SELECT (rpc, vps, proxy, prng_seed) ON public.wallets FROM authenticated, anon';
EXCEPTION WHEN undefined_column THEN NULL;
WHEN OTHERS THEN NULL;
END $$;

GRANT EXECUTE ON FUNCTION public.ensure_my_paper_wallets() TO authenticated;

UPDATE public.wallets
SET
  balance = CASE
    WHEN COALESCE(balance_usdc, 0) >= 9000 THEN 10000
    WHEN COALESCE(balance_usdc, 0) >= 4000 THEN 5000
    ELSE COALESCE(NULLIF(balance_usdc, 0), 10000)
  END
WHERE paper_mode = true
  AND COALESCE(balance, 0) = 0
  AND COALESCE(balance_usdc, 0) > 0;

-- ========== 20260710130000_live_clob_funder_columns.sql ==========

-- Live CLOB V2: deposit funder + signature type on wallets
-- Required for POLY_1271 (signature_type=3) posts — funder must ≠ signing EOA.
-- Safe to re-run.

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS funder_address text;

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS signature_type smallint;

COMMENT ON COLUMN public.wallets.funder_address IS
  'Polymarket deposit/funder address for CLOB V2 (must differ from signing EOA)';
COMMENT ON COLUMN public.wallets.signature_type IS
  '0=EOA 1=POLY_PROXY 2=GNOSIS_SAFE 3=POLY_1271 deposit';

-- Client can read/write own funder config (RLS still scopes rows)
GRANT SELECT (funder_address, signature_type) ON public.wallets TO authenticated;
GRANT UPDATE (funder_address, signature_type) ON public.wallets TO authenticated;

SELECT 'live_clob_funder_columns applied' AS status;

-- ========== 20260712000000_paper_dn_seed_defaults.sql ==========

-- Paper phase (client V2): all starter paper wallets identical Delta-Neutral,
-- engines OFF until the operator presses Start. No auto-run multi-strategy chaos.

-- 1) Default new strategy_settings rows to engine_running = false
ALTER TABLE public.strategy_settings
  ALTER COLUMN engine_running SET DEFAULT false;

-- 2) Force existing paper wallets → delta_neutral + engine off (shared clean baseline)
UPDATE public.strategy_settings ss
   SET mode = 'delta_neutral'::public.engine_mode,
       engine_running = false,
       extreme_odds_override = true,
       updated_at = now()
  FROM public.wallets w
 WHERE ss.wallet_id = w.id
   AND w.paper_mode = true;

-- 3) Seeder: three identical DN makers (no Directional Alpha on paper seed)
CREATE OR REPLACE FUNCTION public.seed_paper_wallets(_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  w_count int;
  w_id uuid;
  starter jsonb[] := array[
    '{"label":"Prime Maker","address":"0x7Aa10000000000000000000000000000000091Bd","role":"Maker","balance":10000}'::jsonb,
    '{"label":"Edge Liquidity","address":"0x12F00000000000000000000000000000000044Ac","role":"Maker","balance":10000}'::jsonb,
    '{"label":"Hedge Maker","address":"0x9Cd000000000000000000000000000000002Ef0","role":"Maker","balance":10000}'::jsonb
  ];
  spec jsonb;
begin
  select count(*) into w_count from public.wallets where user_id = _user_id and paper_mode = true;
  if w_count >= 3 then return; end if;

  foreach spec in array starter loop
    insert into public.wallets (user_id, label, address, role, balance, balance_usdc, paper_mode, api_status)
    values (_user_id, spec->>'label',
            spec->>'address' || substr(replace(_user_id::text,'-',''),1,6),
            (spec->>'role')::wallet_role,
            (spec->>'balance')::numeric,
            (spec->>'balance')::numeric,
            true, 'Healthy')
    on conflict (user_id, label) where paper_mode = true do nothing
    returning id into w_id;

    if w_id is not null then
      insert into public.strategy_settings (
        wallet_id, mode, engine_running, extreme_odds_override,
        exposure_limit, daily_loss_limit, order_cap
      )
      values (
        w_id,
        'delta_neutral'::engine_mode,
        false,
        true,
        5000,
        500,
        200
      )
      on conflict (wallet_id) do update
        set mode = 'delta_neutral'::engine_mode,
            engine_running = false,
            extreme_odds_override = true,
            updated_at = now();
    end if;
  end loop;
end
$function$;

-- ========== 20260713000000_fix_position_reopen_leak.sql ==========

-- Fix the paper-ledger "INVENTORY LEAK" audit finding. Two real defects:
--
-- 1. POSITION REOPEN: fill_trade_and_settle matched position rows without a
--    status filter, and the BUY branch kept status via COALESCE(status,'open').
--    After a market settled (row closed), the next BUY on the same token added
--    quantity to the CLOSED row — cash left, ledger recorded the buy, but open
--    inventory never showed it.
--
-- 2. ZERO-PNL SELLS: the RPC inserted every trade with pnl = 0, so realized
--    PnL was never recorded on exits. The audit reconstructs cost-of-sold as
--    (proceeds − pnl); with pnl always 0 every closed round-trip's loss shows
--    up as "inventory missing" instead of "trading loss".
--
-- Changes:
--   a. Lock the position row BEFORE inserting the trade and prefer the OPEN row.
--   b. SELL computes pnl = (price − avg_price) × size − fee, records it on the
--      trade AND accumulates wallets.pnl_24h (same as the settlement path).
--   c. BUY always reopens: status='open', closed_at=NULL.
--   d. SELL closes the row when quantity reaches 0.
CREATE OR REPLACE FUNCTION public.fill_trade_and_settle(
  _order_id uuid,
  _external_trade_id text,
  _side order_side,
  _price numeric,
  _size numeric,
  _fee_usdc numeric,
  _token_id text,
  _new_filled numeric,
  _new_status order_status
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _o public.orders%ROWTYPE;
  _trade_id uuid;
  _cost numeric;
  _existing public.positions%ROWTYPE;
  _position_side public.order_side := 'BUY';
  _is_paper boolean := false;
  _pnl numeric := 0;
BEGIN
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  _is_paper := COALESCE(_o.paper, false);

  -- Lock the OPEN row for this token if one exists; fall back to the most
  -- recently touched closed row (reopened by the BUY branch below).
  SELECT * INTO _existing
    FROM public.positions
   WHERE wallet_id = _o.wallet_id
     AND market_id = _o.market_id
     AND side = _position_side
     AND (token_id = _token_id OR (token_id IS NULL AND _token_id IS NULL))
   ORDER BY (COALESCE(status, 'open') = 'open') DESC, updated_at DESC NULLS LAST
   LIMIT 1
   FOR UPDATE;

  -- Realized PnL on exits: sell vs the held average entry price.
  IF _side <> 'BUY' AND FOUND THEN
    _pnl := ROUND(((_price - COALESCE(_existing.avg_price, _price)) * _size - _fee_usdc)::numeric, 6);
  END IF;

  INSERT INTO public.trades(order_id, wallet_id, market_id, side, price, size, pnl, paper, external_id, token_id, fee_usdc)
  VALUES (_o.id, _o.wallet_id, _o.market_id, _side, _price, _size, _pnl, _is_paper, _external_trade_id, _token_id, _fee_usdc)
  ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING
  RETURNING id INTO _trade_id;

  IF _trade_id IS NULL THEN
    RETURN NULL;
  END IF;

  _cost := _price * _size + _fee_usdc;

  IF _side = 'BUY' THEN
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) - _cost,
           updated_at = now()
     WHERE id = _o.wallet_id;
  ELSE
    UPDATE public.wallets
       SET balance_usdc = COALESCE(balance_usdc, 0) + (_price * _size) - _fee_usdc,
           pnl_24h = COALESCE(pnl_24h, 0) + _pnl,
           updated_at = now()
     WHERE id = _o.wallet_id;
  END IF;

  IF _side = 'BUY' THEN
    IF _existing.id IS NOT NULL THEN
      UPDATE public.positions
         SET quantity = quantity + _size,
             avg_price = ROUND(((quantity * avg_price + _size * _price) / GREATEST(quantity + _size, 1e-9))::numeric, 4),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             status = 'open',
             closed_at = NULL,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, _size, _price, _token_id, _o.outcome, 'open');
    END IF;
  ELSE
    IF _existing.id IS NOT NULL THEN
      UPDATE public.positions
         SET quantity = GREATEST(quantity - _size, 0),
             token_id = COALESCE(token_id, _token_id),
             outcome = COALESCE(outcome, _o.outcome),
             status = CASE WHEN quantity - _size <= 1e-9 THEN 'closed' ELSE status END,
             closed_at = CASE WHEN quantity - _size <= 1e-9 THEN now() ELSE closed_at END,
             updated_at = now()
       WHERE id = _existing.id;
    ELSE
      INSERT INTO public.positions(wallet_id, market_id, side, quantity, avg_price, token_id, outcome, status)
      VALUES (_o.wallet_id, _o.market_id, _position_side, 0, 0, _token_id, _o.outcome, 'open');
    END IF;
  END IF;

  UPDATE public.orders
     SET filled = _new_filled, status = _new_status, updated_at = now()
   WHERE id = _o.id;

  RETURN _trade_id;
END $$;

REVOKE ALL ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fill_trade_and_settle(uuid,text,order_side,numeric,numeric,numeric,text,numeric,order_status) TO service_role;

-- Backfill: repair historical zero-pnl SELLs so the audit stops mislabeling
-- closed round-trips as inventory leaks. For each fully-flat (wallet, market,
-- token) group, spread the group's true realized pnl
-- (sell proceeds − buy cost − fees) across its SELL rows pro-rata by notional.
WITH grp AS (
  SELECT wallet_id, market_id, token_id,
         SUM(CASE WHEN side = 'BUY' THEN size ELSE -size END) AS net_qty,
         SUM(CASE WHEN side = 'BUY' THEN -(price * size + COALESCE(fee_usdc, 0))
                  ELSE (price * size - COALESCE(fee_usdc, 0)) END) AS true_pnl,
         SUM(CASE WHEN side <> 'BUY' THEN price * size ELSE 0 END) AS sell_notional,
         SUM(CASE WHEN side <> 'BUY' THEN COALESCE(pnl, 0) ELSE 0 END) AS recorded_pnl
    FROM public.trades
   WHERE paper = true AND token_id IS NOT NULL
   GROUP BY wallet_id, market_id, token_id
  HAVING ABS(SUM(CASE WHEN side = 'BUY' THEN size ELSE -size END)) < 0.01
     AND SUM(CASE WHEN side <> 'BUY' THEN price * size ELSE 0 END) > 0
)
UPDATE public.trades t
   SET pnl = ROUND(((g.true_pnl - g.recorded_pnl) * (t.price * t.size) / g.sell_notional)::numeric, 6)
           + COALESCE(t.pnl, 0)
  FROM grp g
 WHERE t.wallet_id = g.wallet_id AND t.market_id = g.market_id
   AND t.token_id = g.token_id AND t.side <> 'BUY' AND t.paper = true
   AND ABS(g.true_pnl - g.recorded_pnl) > 0.005;
