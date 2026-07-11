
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
