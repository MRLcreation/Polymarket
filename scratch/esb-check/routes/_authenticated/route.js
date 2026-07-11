// src/routes/_authenticated/route.tsx
import { createFileRoute, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { AppShell } from "@/components/app-shell";
import { TradingModeProvider } from "@/hooks/use-trading-mode";
import { jsx } from "react/jsx-runtime";
function AuthenticatedLayout() {
  return /* @__PURE__ */ jsx(TradingModeProvider, { children: /* @__PURE__ */ jsx(AppShell, {}) });
}
var Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/auth" });
    return { user: data.user };
  },
  component: AuthenticatedLayout
});
export {
  Route
};
