import { createFileRoute, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { AppShell } from "@/components/app-shell";
import { TradingModeProvider } from "@/hooks/use-trading-mode";

function AuthenticatedLayout() {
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
  // Don't re-run beforeLoad on every child click for 60s
  staleTime: 60_000,
  beforeLoad: async () => {
    const user = await resolveAuthUser();
    if (!user) throw redirect({ to: "/auth" });
    return { user };
  },
  component: AuthenticatedLayout,
});
