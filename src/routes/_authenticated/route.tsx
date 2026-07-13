import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { AppShell } from "@/components/app-shell";
import { TradingModeProvider } from "@/hooks/use-trading-mode";

function AuthenticatedLayout() {
  const navigate = useNavigate();
  // Auth-gate inside the component, after mount. A beforeLoad redirect fires
  // during initial hydration and swaps the tree to /auth while React is still
  // reconciling the server shell — guaranteed hydration mismatch. Rendering
  // null while checking matches the ssr:false server output exactly.
  const [authed, setAuthed] = useState(false);
  useEffect(() => {
    let mounted = true;
    void resolveAuthUser().then((user) => {
      if (!mounted) return;
      if (user) setAuthed(true);
      else void navigate({ to: "/auth", replace: true });
    });
    return () => {
      mounted = false;
    };
  }, [navigate]);

  if (!authed) return null;
  return (
    <TradingModeProvider>
      <AppShell />
    </TradingModeProvider>
  );
}

/**
 * Fast auth gate: prefer local session (no network) so page clicks don't
 * wait on Supabase getUser() round-trip. Revalidate in background occasionally.
 */
let sessionCache: { user: { id: string } | null; at: number } | null = null;
const SESSION_TTL_MS = 60_000;

async function resolveAuthUser() {
  const now = Date.now();
  if (sessionCache && now - sessionCache.at < SESSION_TTL_MS && sessionCache.user) {
    return sessionCache.user;
  }

  // getSession reads local storage — typically <1ms, no network
  const { data: sess } = await supabase.auth.getSession();
  const sessionUser = sess.session?.user ?? null;
  if (!sessionUser) {
    sessionCache = { user: null, at: now };
    return null;
  }

  sessionCache = { user: sessionUser, at: now };

  // Background soft revalidation (does not block navigation)
  void supabase.auth.getUser().then(({ data, error }) => {
    if (error || !data.user) {
      sessionCache = { user: null, at: Date.now() };
      return;
    }
    sessionCache = { user: data.user, at: Date.now() };
  });

  return sessionUser;
}

/** Call after sign-out so the next navigation re-checks auth. */
export function clearAuthSessionCache() {
  sessionCache = null;
}

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  component: AuthenticatedLayout,
});
