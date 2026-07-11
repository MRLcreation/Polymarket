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

-- Remove all demo / paper-mode wallets and their child rows (cascades)
DELETE FROM public.wallets WHERE paper_mode = true;

-- New wallets default to live (not paper)
ALTER TABLE public.wallets ALTER COLUMN paper_mode SET DEFAULT false;

-- Track how the wallet was added (generated in-app, imported via key, or watch-only)
DO $$ BEGIN
  CREATE TYPE public.wallet_source AS ENUM ('generated','imported','watch_only');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE public.wallets
  ADD COLUMN IF NOT EXISTS source public.wallet_source NOT NULL DEFAULT 'watch_only';