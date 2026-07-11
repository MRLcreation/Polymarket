import { createFileRoute, Outlet, useNavigate, useRouterState, Link } from "@tanstack/react-router";
import { useEffect, useState, type ComponentType, type SVGProps } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  LayoutDashboard,
  Users,
  Activity,
  Settings,
  ShieldCheck,
  ArrowLeft,
  LogOut,
  Menu,
  ShieldAlert,
} from "lucide-react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { checkAmAdmin } from "@/lib/admin.functions";

export const Route = createFileRoute("/_authenticated/admin")({
  component: AdminGate,
});

function AdminGate() {
  const fn = useServerFn(checkAmAdmin);
  const q = useQuery({
    queryKey: ["me", "is-admin"],
    queryFn: () => fn(),
    staleTime: 5 * 60_000,
    retry: false,
  });

  if (q.isLoading) {
    return (
      <div className="p-6 sm:p-8 space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (!q.data?.isAdmin) {
    return (
      <div className="grid place-items-center px-4 py-16 sm:py-20">
        <Card className="max-w-md w-full">
          <CardContent className="flex flex-col items-center text-center gap-3 py-12">
            <ShieldAlert className="h-10 w-10 text-destructive" />
            <h1 className="text-xl font-semibold">Admin access required</h1>
            <p className="text-sm text-muted-foreground">
              You don't have permission to view the admin console.
            </p>
            <Link to="/" className="text-sm text-primary hover:underline mt-2">
              Go home
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }
  return <AdminShell />;
}

type Icon = ComponentType<SVGProps<SVGSVGElement> & { className?: string }>;
const nav: ReadonlyArray<{ to: string; label: string; short: string; icon: Icon }> = [
  { to: "/admin", label: "Dashboard", short: "Home", icon: LayoutDashboard },
  { to: "/admin/users", label: "Users", short: "Users", icon: Users },
  { to: "/admin/activity", label: "Activity", short: "Activity", icon: Activity },
  { to: "/admin/settings", label: "Settings", short: "Settings", icon: Settings },
];

function isActive(pathname: string, to: string) {
  return to === "/admin" ? pathname === "/admin" : pathname.startsWith(to);
}

function AdminShell() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [open, setOpen] = useState(false);

  return (
    <div className="fixed inset-0 z-40 dark bg-background text-foreground flex">
      {/* Desktop sidebar */}
      <aside className="hidden md:flex md:w-60 lg:w-64 shrink-0 flex-col border-r border-destructive/20 bg-[hsl(0_40%_4%/0.6)] backdrop-blur-xl">
        <Brand />
        <NavList pathname={pathname} />
        <BackToApp />
      </aside>

      {/* Mobile drawer */}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="left"
          className="w-[82vw] max-w-[320px] p-0 bg-[hsl(0_40%_4%/0.92)] border-r border-destructive/30"
        >
          <SheetTitle className="sr-only">Admin navigation</SheetTitle>
          <div className="flex h-full flex-col">
            <Brand />
            <NavList pathname={pathname} onNavigate={() => setOpen(false)} />
            <BackToApp />
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <AdminTopbar onMenuClick={() => setOpen(true)} pathname={pathname} />
        <main
          className="flex-1 min-w-0 overflow-y-auto overscroll-contain px-3 sm:px-6 md:px-8 py-4 sm:py-6 md:py-8 pb-[calc(env(safe-area-inset-bottom)+88px)] md:pb-8"
        >
          <Outlet />
        </main>
        <MobileTabBar pathname={pathname} />
      </div>
    </div>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-2 px-5 py-5 border-b border-destructive/20">
      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-destructive/20 ring-1 ring-destructive/40">
        <ShieldCheck className="h-5 w-5 text-destructive" />
      </div>
      <div className="leading-tight min-w-0">
        <div className="text-sm font-semibold tracking-tight truncate">Admin Console</div>
        <div className="text-[11px] uppercase tracking-[0.18em] text-destructive/80 truncate">
          Restricted
        </div>
      </div>
    </div>
  );
}

function NavList({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  return (
    <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-1.5">
      {nav.map((item) => {
        const active = isActive(pathname, item.to);
        const Icon = item.icon;
        return (
          <Link
            key={item.to}
            to={item.to}
            onClick={onNavigate}
            className={cn(
              "group flex items-center gap-3 rounded-lg px-3 py-2.5 text-[13px] font-medium border transition-colors",
              active
                ? "border-destructive/40 bg-destructive/10 text-foreground"
                : "border-transparent text-muted-foreground hover:border-white/10 hover:bg-white/5 hover:text-foreground",
            )}
          >
            <span
              className={cn(
                "grid h-7 w-7 place-items-center rounded-md",
                active ? "bg-destructive/20" : "bg-white/[0.04]",
              )}
            >
              <Icon className={cn("h-4 w-4", active && "text-destructive")} />
            </span>
            <span className="truncate">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

function BackToApp() {
  return (
    <div className="m-3">
      <Link
        to="/"
        className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-muted-foreground hover:text-foreground hover:bg-white/[0.06]"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to App
      </Link>
    </div>
  );
}

function currentTitle(pathname: string) {
  return nav.find((n) => isActive(pathname, n.to))?.label ?? "Admin";
}

function AdminTopbar({
  onMenuClick,
  pathname,
}: {
  onMenuClick: () => void;
  pathname: string;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null));
  }, []);

  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  return (
    <header
      className="sticky top-0 z-30 flex items-center gap-2 border-b border-destructive/20 bg-background/80 backdrop-blur-xl px-3 sm:px-6 md:px-8 py-2.5 sm:py-3"
      style={{ paddingTop: "max(0.625rem, env(safe-area-inset-top))" }}
    >
      <button
        onClick={onMenuClick}
        className="md:hidden grid h-9 w-9 shrink-0 place-items-center rounded-md hover:bg-accent/40 active:bg-accent/60"
        aria-label="Open menu"
      >
        <Menu className="h-5 w-5" />
      </button>

      {/* Mobile: page title */}
      <div className="md:hidden min-w-0 flex-1">
        <div className="text-[10px] uppercase tracking-[0.18em] text-destructive font-semibold">
          Admin
        </div>
        <div className="text-sm font-semibold truncate">{currentTitle(pathname)}</div>
      </div>

      {/* Desktop: badge + audit note */}
      <div className="hidden md:flex items-center gap-2 text-xs min-w-0">
        <span className="rounded-full bg-destructive/15 text-destructive border border-destructive/30 px-2.5 py-1 font-semibold tracking-wider uppercase text-[10px]">
          Admin Mode
        </span>
        <span className="hidden lg:inline text-muted-foreground">
          Privileged actions are audited
        </span>
      </div>

      <div className="ml-auto flex items-center gap-2 sm:gap-3">
        <span className="hidden sm:inline text-xs text-muted-foreground truncate max-w-[140px] lg:max-w-[220px]">
          {email ?? ""}
        </span>
        <button
          onClick={signOut}
          className="grid h-9 w-9 place-items-center rounded-md hover:bg-accent/40 active:bg-accent/60 text-muted-foreground hover:text-foreground"
          title="Sign out"
          aria-label="Sign out"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}

function MobileTabBar({ pathname }: { pathname: string }) {
  return (
    <nav
      className="md:hidden fixed inset-x-0 bottom-0 z-30 border-t border-destructive/20 bg-background/90 backdrop-blur-xl"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      aria-label="Admin sections"
    >
      <ul className="grid grid-cols-4">
        {nav.map((item) => {
          const active = isActive(pathname, item.to);
          const Icon = item.icon;
          return (
            <li key={item.to}>
              <Link
                to={item.to}
                className={cn(
                  "flex flex-col items-center justify-center gap-1 px-1 pt-2 pb-2 text-[10px] font-medium transition-colors",
                  active
                    ? "text-destructive"
                    : "text-muted-foreground hover:text-foreground active:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "grid h-7 w-12 place-items-center rounded-full transition-colors",
                    active && "bg-destructive/15",
                  )}
                >
                  <Icon className="h-[18px] w-[18px]" />
                </span>
                <span className="truncate max-w-full">{item.short}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
