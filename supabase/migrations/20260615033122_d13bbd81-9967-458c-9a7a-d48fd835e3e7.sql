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