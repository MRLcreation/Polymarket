-- Wallets are balance containers only: no Maker/Taker role, and the paper
-- starter set is three identically-configured wallets named wallet-1..3.

-- 1) Rename existing paper wallets to wallet-1..N (per user, oldest first).
--    Two-phase so the unique (user_id, label) index can't trip mid-update when
--    a wallet already holds a target name out of order.
with ranked as (
  select id,
         row_number() over (partition by user_id order by created_at, id) as rn
    from public.wallets
   where paper_mode = true
)
update public.wallets w
   set label = 'tmp-wallet-' || r.rn || '-' || w.id::text,
       updated_at = now()
  from ranked r
 where w.id = r.id;

with ranked as (
  select id,
         row_number() over (partition by user_id order by created_at, id) as rn
    from public.wallets
   where paper_mode = true
)
update public.wallets w
   set label = 'wallet-' || r.rn,
       updated_at = now()
  from ranked r
 where w.id = r.id;

-- 2) Seeder: three identical DN wallets, balance only, no role.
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
    '{"label":"wallet-1","address":"0x7Aa10000000000000000000000000000000091Bd","balance":10000}'::jsonb,
    '{"label":"wallet-2","address":"0x12F00000000000000000000000000000000044Ac","balance":10000}'::jsonb,
    '{"label":"wallet-3","address":"0x9Cd000000000000000000000000000000002Ef0","balance":10000}'::jsonb
  ];
  spec jsonb;
begin
  select count(*) into w_count from public.wallets where user_id = _user_id and paper_mode = true;
  if w_count >= 3 then return; end if;

  foreach spec in array starter loop
    insert into public.wallets (user_id, label, address, balance, balance_usdc, paper_mode, api_status)
    values (_user_id, spec->>'label',
            spec->>'address' || substr(replace(_user_id::text,'-',''),1,6),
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

-- 3) Drop the role concept. Nothing in the app reads or writes it any more.
ALTER TABLE public.wallets DROP COLUMN IF EXISTS role;
DROP TYPE IF EXISTS public.wallet_role;
