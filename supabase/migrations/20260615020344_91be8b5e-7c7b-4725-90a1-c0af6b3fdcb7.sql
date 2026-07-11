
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
