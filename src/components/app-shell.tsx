import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useBotStatus } from "@/hooks/use-bot-status";
import { Sheet, SheetContent, SheetTrigger, SheetTitle } from "@/components/ui/sheet";
import { CustomWalletIconImg } from "@/components/icons/wallet-icon";
import {
  Circle,
  Gauge,
  LogOut,
  Menu,
  Octagon,
  ShieldCheck,
  User,
} from "lucide-react";
import { Copy as IcCopy } from "lucide-react";
import {
  IcAnalytics, IcApps, IcBigData, IcBlockchain, IcChartArea, IcChartPie,
  IcFloorLayer, IcGift, IcRoadmap, IcShield, IcWallet,
} from "@/components/icons/nav-icons";
import { checkAmAdmin } from "@/lib/admin.functions";
import { emergencyStop } from "@/lib/api.functions";
import { toast } from "sonner";

import type { ComponentType, SVGProps } from "react";
import { cn } from "@/lib/utils";
import { useWithdrawalNotifications } from "@/hooks/use-withdrawal-notifications";
import { useDepositNotifications } from "@/hooks/use-deposit-notifications";
import { useTradingRealtime } from "@/hooks/use-trading-realtime";
import {
  LiveModeRibbon,
  MobileModeSwitch,
  ModeToggle,
  useTradingMode,
} from "@/hooks/use-trading-mode";
import { usePortfolio, fmtUsd } from "@/hooks/use-portfolio";
import { ensureMyProfile } from "@/lib/profile.functions";


type NavIcon = ComponentType<SVGProps<SVGSVGElement> & { className?: string }>;

type NavItem = { to: string; label: string; icon: NavIcon };
type NavGroup = { title: string; items: ReadonlyArray<NavItem> };

const navGroups: ReadonlyArray<NavGroup> = [
  {
    title: "Cockpit",
    items: [
      { to: "/", label: "Bot Dashboard", icon: IcApps },
      { to: "/engine", label: "Live Engine", icon: IcBigData },
      { to: "/markets", label: "Markets", icon: IcChartPie },
      { to: "/market-intelligence", label: "Market Intelligence", icon: IcAnalytics },
    ],
  },
  {
    title: "Autopilot",
    items: [
      { to: "/strategy", label: "Bot Rules", icon: IcChartArea },
      { to: "/risk", label: "Risk Controls", icon: IcShield },
      { to: "/copy-trading", label: "Copy Trading", icon: IcCopy as unknown as NavIcon },
      { to: "/reward-engine", label: "Reward Engine", icon: IcGift },
    ],
  },
  {
    title: "Account",
    items: [
      { to: "/profile", label: "Profile", icon: User as unknown as NavIcon },
      { to: "/wallets", label: "Wallets", icon: IcWallet },
      { to: "/withdrawals", label: "Withdrawals", icon: IcWallet },
      { to: "/rewards", label: "Rewards Audit", icon: IcGift },
      { to: "/analytics", label: "Analytics", icon: IcAnalytics },
    ],
  },
  {
    title: "System",
    items: [
      { to: "/diagnostics", label: "Diagnostics", icon: IcAnalytics },
      { to: "/architecture", label: "Architecture", icon: IcBlockchain },
      { to: "/modules", label: "Module Map", icon: IcFloorLayer },
      { to: "/roadmap", label: "Roadmap", icon: IcRoadmap },
    ],
  },
];

export function AppShell() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [mobileOpen, setMobileOpen] = useState(false);
  const { isLive, isPaper } = useTradingMode();
  useWithdrawalNotifications();
  useDepositNotifications();
  useTradingRealtime();

  return (
    <div
      className={cn(
        "dark min-h-screen w-full text-foreground",
        // Soft live wash so every page feels “yellow live” like the dashboard
        isLive && "bg-[radial-gradient(ellipse_at_top,oklch(0.75_0.12_85/0.08),transparent_55%)]",
      )}
    >
      <div className="flex min-h-screen w-full">
        <aside
          className={cn(
            "hidden md:flex md:w-56 lg:w-64 shrink-0 flex-col border-r bg-sidebar/60 backdrop-blur-xl",
            isLive ? "border-warning/25" : "border-border/60",
          )}
        >
          <SidebarBrand />
          <NavList pathname={pathname} />
          <SidebarHealth />
        </aside>

        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent side="left" className="w-72 p-0 bg-sidebar/30 backdrop-blur-2xl backdrop-saturate-150 border-r border-white/10 shadow-2xl">
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            <div className="flex h-full flex-col">
              <SidebarBrand />
              <NavList pathname={pathname} onNavigate={() => setMobileOpen(false)} />
              <SidebarHealth />
            </div>
          </SheetContent>
        </Sheet>

        <div className="flex min-w-0 flex-1 flex-col max-w-full overflow-x-clip">
          <div>
            <Topbar onMenuClick={() => setMobileOpen(true)} />
            <MobileModeSwitch />
            <LiveModeRibbon />
          </div>
          <main className="flex-1 min-w-0 max-w-full px-2.5 sm:px-4 md:px-8 py-2.5 sm:py-5 md:py-8 overflow-x-clip pb-[max(1rem,env(safe-area-inset-bottom))]">
            <div className="min-w-0 max-w-full space-y-0">
              <Outlet />
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}

function SidebarBrand() {
  const { isLive, isPaper } = useTradingMode();
  return (
    <div
      className={cn(
        "flex items-center gap-2 px-5 py-5 border-b",
        isLive ? "border-warning/30" : "border-border/60",
      )}
    >
      <div
        className={cn(
          "grid h-9 w-9 shrink-0 place-items-center rounded-lg ring-1",
          isLive
            ? "bg-warning/20 text-warning ring-warning/40"
            : "bg-primary/20 text-primary ring-primary/40",
        )}
      >
        <Gauge className="h-5 w-5" />
      </div>
      <div className="leading-tight min-w-0 font-display flex-1">
        <div className="text-sm font-semibold tracking-tight truncate">Polymarket</div>
        <div className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground truncate font-display">
          Liquidity Suite
        </div>
      </div>
      <span
        className={cn(
          "shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ring-1",
          isPaper
            ? "bg-primary/12 text-primary ring-primary/25"
            : "bg-warning/15 text-warning ring-warning/40",
        )}
      >
        {isPaper ? "P" : "L"}
      </span>
    </div>
  );
}

function SidebarHealth() {
  return (
    <div className="m-3 rounded-lg glass p-3">
      <div className="flex items-center gap-2 text-xs">
        <Circle className="h-2 w-2 fill-success text-success" />
        <span className="text-muted-foreground">System Health</span>
        <span className="ml-auto font-medium text-success">Nominal</span>
      </div>
      <div className="mt-2 text-[10px] text-muted-foreground">Engine v4.2.1 • us-east-1 • 12 markets live</div>
    </div>
  );
}

function NavList({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  return (
    <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-4 font-display">
      {navGroups.map((group) => (
        <div key={group.title} className="space-y-1.5">
          <div className="px-3 pt-1 pb-1 text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground/70 font-display">
            {group.title}
          </div>
          {group.items.map((item) => {
            const active = item.to === "/" ? pathname === "/" : pathname.startsWith(item.to);
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                preload="intent"
                preloadDelay={30}
                onClick={onNavigate}
                className={cn(
                  "group relative flex items-center gap-3 overflow-hidden rounded-xl px-3 py-2.5 text-[13px] font-medium transition-colors duration-150 border backdrop-blur-xl",
                  "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-white/40 before:to-transparent",
                  "after:pointer-events-none after:absolute after:inset-0 after:rounded-xl after:bg-gradient-to-b after:from-white/10 after:via-transparent after:to-transparent after:opacity-60",
                  active
                    ? "border-primary/40 bg-gradient-to-br from-primary/30 via-primary/15 to-primary/10 text-foreground shadow-[0_4px_20px_-4px_oklch(0.5_0.1_165/0.25),inset_0_1px_0_0_oklch(1_0_0/0.08)]"
                    : "border-white/5 bg-gradient-to-br from-white/[0.04] via-white/[0.02] to-transparent text-muted-foreground hover:border-white/10 hover:from-white/[0.08] hover:via-white/[0.04] hover:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "relative z-10 grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors",
                    active
                      ? "bg-primary/20 ring-1 ring-primary/30"
                      : "bg-white/[0.04] group-hover:bg-white/[0.08]",
                  )}
                >
                  <Icon className={cn("h-4 w-4", active && "text-primary")} />
                </span>
                <span className="relative z-10 truncate">{item.label}</span>
                {active && (
                  <span className="relative z-10 ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                )}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function Topbar({ onMenuClick }: { onMenuClick: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isLive } = useTradingMode();

  async function signOut() {
    // Don't block the click on in-flight queries or a server round-trip: the
    // old flow awaited cancelQueries + a GLOBAL token revoke before navigating,
    // so with polling queries active the button could hang for many seconds.
    void queryClient.cancelQueries();
    queryClient.clear();
    try {
      const { clearAuthSessionCache } = await import("@/routes/_authenticated/route");
      clearAuthSessionCache();
    } catch {
      /* ignore */
    }
    // scope:"local" clears this browser's session synchronously (no network
    // dependency); cap it at 3s in case the SDK still stalls, then navigate.
    try {
      await Promise.race([
        supabase.auth.signOut({ scope: "local" }),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    } catch {
      /* proceed to /auth regardless — the local session is gone */
    }
    navigate({ to: "/auth", replace: true });
  }

  return (
    <div className="px-2 sm:px-4 md:px-6 pt-2 sm:pt-3 pb-0.5 sm:pb-1 overflow-x-clip">
      <header className="relative max-w-full overflow-x-clip">
        <div
          className={cn(
            "relative flex items-center gap-1 sm:gap-3 rounded-xl sm:rounded-2xl border bg-card/90 backdrop-blur-xl px-1.5 sm:px-4 py-1.5 sm:py-2.5 shadow-md min-w-0 max-w-full overflow-hidden",
            isLive
              ? "border-warning/40 shadow-warning/10 ring-1 ring-warning/20"
              : "border-border/50",
          )}
        >
          {/* Yellow live edge (dashboard style) */}
          {isLive && (
            <div className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-warning/80 to-transparent" />
          )}
          <button
            onClick={onMenuClick}
            className="md:hidden grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-border/40 bg-background/40 hover:bg-muted/50 text-foreground transition-colors"
            aria-label="Open menu"
          >
            <Menu className="h-4 w-4" />
          </button>

          <AutopilotCluster />

          <div className="ml-auto flex items-center gap-1 sm:gap-2.5 shrink-0 min-w-0 max-w-[70%] sm:max-w-none justify-end overflow-hidden">
            {/* Compact toggle: tablet+ only — phones use MobileModeSwitch under the bar */}
            <div className="hidden sm:block shrink-0">
              <ModeToggle compact />
            </div>
            <WalletBalancePill />
            <AdminLink />
            <HeaderProfile />
            <button
              onClick={signOut}
              className="hidden sm:grid h-10 w-10 place-items-center rounded-xl border border-border/40 bg-background/30 text-muted-foreground hover:text-destructive hover:bg-destructive/10 hover:border-destructive/30 transition-colors"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>
    </div>
  );
}

/** Header profile — round avatar only (no email / name) */
function HeaderProfile() {
  const qc = useQueryClient();
  const ensureProfile = useServerFn(ensureMyProfile);

  const profileQ = useQuery({
    queryKey: ["header-profile"],
    staleTime: 30_000,
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      const user = auth.user;
      if (!user) {
        return { avatarUrl: null as string | null, initials: "P" };
      }

      let { data: profile } = await supabase
        .from("profiles")
        .select("display_name, avatar_url")
        .eq("id", user.id)
        .maybeSingle();

      if (!profile) {
        try {
          await ensureProfile({});
        } catch {
          /* soft-fail */
        }
        const again = await supabase
          .from("profiles")
          .select("display_name, avatar_url")
          .eq("id", user.id)
          .maybeSingle();
        profile = again.data;
      }

      let avatarUrl: string | null = null;
      if (profile?.avatar_url) {
        const path = profile.avatar_url;
        if (/^https?:\/\//i.test(path)) {
          avatarUrl = path;
        } else {
          const { data: signed } = await supabase.storage
            .from("avatars")
            .createSignedUrl(path, 3600);
          avatarUrl = signed?.signedUrl ?? null;
        }
      }

      const name = profile?.display_name?.trim() || user.email?.split("@")[0] || "P";
      const initials =
        name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "P";

      return { avatarUrl, initials };
    },
  });

  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange(() => {
      void qc.invalidateQueries({ queryKey: ["header-profile"] });
    });
    return () => sub.subscription.unsubscribe();
  }, [qc]);

  const avatarUrl = profileQ.data?.avatarUrl ?? null;
  const initials = profileQ.data?.initials ?? "P";

  return (
    <Link
      to="/profile"
      className={cn(
        "grid h-9 w-9 sm:h-10 sm:w-10 shrink-0 place-items-center overflow-hidden rounded-full",
        "border border-border/50 bg-gradient-to-br from-primary/80 to-primary/50",
        "text-[11px] font-bold text-primary-foreground",
        "ring-2 ring-background hover:ring-primary/30 transition-all",
      )}
      title="Profile"
      aria-label="Open profile"
    >
      {avatarUrl ? (
        <img
          src={avatarUrl}
          alt=""
          className="h-full w-full object-cover"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.display = "none";
            const sib = e.currentTarget.nextElementSibling as HTMLElement | null;
            if (sib) sib.classList.remove("hidden");
          }}
        />
      ) : null}
      <span
        className={cn(
          "grid h-full w-full place-items-center text-[11px] font-bold text-primary-foreground",
          avatarUrl ? "hidden absolute" : "",
        )}
      >
        {initials}
      </span>
    </Link>
  );
}

function AdminLink() {
  const fn = useServerFn(checkAmAdmin);
  const q = useQuery({
    queryKey: ["me", "is-admin"],
    queryFn: () => fn(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  if (!q.data?.isAdmin) return null;
  return (
    <Link
      to="/admin"
      className="hidden sm:inline-flex h-10 items-center gap-1.5 rounded-xl border border-destructive/40 bg-destructive/10 px-3 text-xs font-medium text-destructive hover:bg-destructive/20"
      title="Admin console"
    >
      <ShieldCheck className="h-3.5 w-3.5" /> Admin
    </Link>
  );
}

function WalletBalancePill() {
  const { mode, isPaper } = useTradingMode();
  const p = usePortfolio(mode, { realtime: false });
  // Card like before: icon + two important balances only (Equity primary, Cash secondary).
  // Live = yellow (dashboard style) so users always see real-money mode.
  return (
    <Link
      to="/wallets"
      key={mode}
      className={cn(
        "inline-flex h-10 items-stretch shrink-0 overflow-hidden rounded-xl border shadow-sm transition-all",
        isPaper
          ? "border-primary/25 bg-primary/[0.06] hover:border-primary/40 hover:bg-primary/10"
          : "border-warning/40 bg-warning/[0.10] shadow-warning/10 hover:border-warning/55 hover:bg-warning/15 ring-1 ring-warning/20",
      )}
      title={`${isPaper ? "Paper" : "Live"} · Equity ${fmtUsd(p.equity)} · Cash ${fmtUsd(p.cash)}`}
      aria-label={`${isPaper ? "Paper" : "Live"} wallet balance`}
    >
      {/* Wallet icon only */}
      <span
        className={cn(
          "grid h-full w-10 place-items-center border-r shrink-0",
          isPaper ? "border-primary/20 bg-primary" : "border-warning/30 bg-warning",
        )}
      >
        <CustomWalletIconImg className="h-4 w-4" />
      </span>

      {/* Important balances only — cash column hides on very small phones */}
      <span className="flex items-stretch min-w-0 max-w-[9.5rem] sm:max-w-none">
        <span className="flex flex-col justify-center px-2 sm:px-3 min-w-0 sm:min-w-[5.25rem] border-r border-border/35">
          <span
            className={cn(
              "text-[8px] font-semibold uppercase tracking-wider leading-none",
              isPaper ? "text-muted-foreground" : "text-warning/90",
            )}
          >
            {isPaper ? "Equity" : "Live"}
          </span>
          <span className="mt-1 text-[11px] sm:text-sm font-num font-bold tabular-nums text-foreground leading-none tracking-tight truncate">
            {fmtUsd(p.equity)}
          </span>
        </span>
        <span className="hidden sm:flex flex-col justify-center px-2 sm:px-3 min-w-0 sm:min-w-[4.75rem]">
          <span className="text-[8px] font-semibold uppercase tracking-wider text-muted-foreground/80 leading-none">
            Cash
          </span>
          <span className="mt-1 text-[11px] sm:text-xs font-num font-medium tabular-nums text-muted-foreground leading-none tracking-tight truncate">
            {fmtUsd(p.cash)}
          </span>
        </span>
      </span>
    </Link>
  );
}

function AutopilotCluster() {
  const qc = useQueryClient();
  const stop = useServerFn(emergencyStop);
  const status = useBotStatus();
  const stopMut = useMutation({
    mutationFn: () => stop(),
    onSuccess: (r: { cancelled?: number }) => {
      toast.success(`Kill switch — ${r?.cancelled ?? 0} orders cancelled`);
      qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const s = status.data;
  const state = s?.state ?? "idle";
  const isOn = state === "running" || state === "partial";
  const tone =
    state === "running"
      ? {
          dot: "bg-success",
          text: "text-success",
          border: "border-success/55",
          bg: "bg-success/20",
          ring: "ring-success/40",
          shadow: "shadow-md shadow-success/40",
          label: "RUNNING",
          glow: true,
        }
      : state === "partial"
        ? {
            dot: "bg-warning",
            text: "text-warning",
            border: "border-warning/50",
            bg: "bg-warning/15",
            ring: "ring-warning/35",
            shadow: "shadow-sm shadow-warning/25",
            label: "PARTIAL",
            glow: true,
          }
        : {
            /* stopped / idle / paused — red so easy to find */
            dot: "bg-destructive",
            text: "text-destructive",
            border: "border-destructive/50",
            bg: "bg-destructive/15",
            ring: "ring-destructive/35",
            shadow: "shadow-sm shadow-destructive/25",
            label: state === "paused" ? "STOPPED" : "STOPPED",
            glow: false,
          };

  return (
    <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 pl-0.5 sm:pr-4 sm:mr-1 sm:border-r sm:border-border/50 shrink-0">
      <div
        className={cn(
          "relative grid h-8 w-8 sm:h-9 sm:w-9 shrink-0 place-items-center rounded-lg sm:rounded-xl border ring-1 transition-all duration-300",
          tone.bg,
          tone.border,
          tone.ring,
          tone.shadow,
        )}
        title={`Bot ${tone.label} · ${s?.running ?? 0}/${s?.total ?? 0} engines`}
      >
        {tone.glow && (
          <span className="pointer-events-none absolute inset-0 rounded-lg sm:rounded-xl bg-success/30 animate-ping opacity-40" />
        )}
        <ShieldCheck className={cn("relative h-3.5 w-3.5 sm:h-4 sm:w-4", tone.text)} />
        {isOn ? (
          <span className="absolute -top-0.5 -right-0.5 flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-success shadow-[0_0_8px_2px] shadow-success/80 ring-2 ring-card" />
          </span>
        ) : (
          <span className="absolute -top-0.5 -right-0.5 flex h-2.5 w-2.5">
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-destructive shadow-[0_0_6px_1px] shadow-destructive/70 ring-2 ring-card" />
          </span>
        )}
      </div>
      <div className="hidden lg:flex flex-col leading-none">
        <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground mb-1">
          Bot
        </span>
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "text-sm font-semibold leading-none",
              tone.text,
              tone.glow && "drop-shadow-[0_0_8px_oklch(0.7_0.17_145/0.55)]",
            )}
          >
            {tone.label}
          </span>
          <span
            className={cn(
              "px-1.5 py-0.5 rounded-md text-[10px] font-bold tracking-widest border leading-none tabular-nums",
              isOn
                ? "text-success bg-success/10 border-success/30"
                : "text-destructive bg-destructive/10 border-destructive/30",
            )}
          >
            {s?.running ?? 0}/{s?.total ?? 0}
          </span>
        </div>
      </div>
      <button
        onClick={() => {
          if (confirm("Engage KILL SWITCH? Pauses every bot and cancels all open orders.")) stopMut.mutate();
        }}
        disabled={stopMut.isPending || !isOn}
        title="Kill switch — pause all bots & cancel orders"
        className="hidden md:inline-flex items-center gap-1 ml-1 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-destructive hover:bg-destructive/20 disabled:opacity-50"
      >
        <Octagon className="h-3 w-3" /> Kill
      </button>
    </div>
  );
}

