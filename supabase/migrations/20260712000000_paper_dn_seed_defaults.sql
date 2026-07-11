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
