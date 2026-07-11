-- Fix: protect_wallet_status blocked ALL status updates when auth.uid() is null
-- (service_role / server functions), so soft-delete, freeze, and restore never stuck.
-- Also allow wallet owners to archive/restore/freeze their own wallets.
--
-- Run in Supabase SQL Editor if auto-apply fails.

CREATE OR REPLACE FUNCTION public.protect_wallet_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- Backend / service_role (no end-user JWT): allow
    IF auth.uid() IS NULL THEN
      RETURN NEW;
    END IF;
    -- Admins: allow any status change
    IF public.has_role(auth.uid(), 'admin') THEN
      RETURN NEW;
    END IF;
    -- Owners: may toggle active / frozen / disabled on their own wallet
    IF auth.uid() = OLD.user_id
       AND NEW.user_id = OLD.user_id
       AND NEW.status IN ('active', 'frozen', 'disabled')
       AND OLD.status IN ('active', 'frozen', 'disabled') THEN
      RETURN NEW;
    END IF;
    -- Everyone else: keep old status
    NEW.status := OLD.status;
  END IF;
  RETURN NEW;
END;
$$;

-- Ensure trigger exists (idempotent)
DROP TRIGGER IF EXISTS _protect_status ON public.wallets;
CREATE TRIGGER _protect_status
  BEFORE UPDATE ON public.wallets
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_wallet_status();

REVOKE EXECUTE ON FUNCTION public.protect_wallet_status() FROM PUBLIC, anon, authenticated;
