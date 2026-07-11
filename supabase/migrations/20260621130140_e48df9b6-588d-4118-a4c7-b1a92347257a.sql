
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
