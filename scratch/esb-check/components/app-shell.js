// src/components/app-shell.tsx
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useBotStatus } from "@/hooks/use-bot-status";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import walletIconUrl from "@/assets/wallet-icon.svg";
import {
  Circle,
  Gauge,
  LogOut,
  Menu,
  Octagon,
  ShieldCheck
} from "lucide-react";
import { Copy as IcCopy } from "lucide-react";
import {
  IcAnalytics,
  IcApps,
  IcBigData,
  IcBlockchain,
  IcChartArea,
  IcChartPie,
  IcFloorLayer,
  IcGift,
  IcRoadmap,
  IcShield,
  IcWallet
} from "@/components/icons/nav-icons";
import { checkAmAdmin } from "@/lib/admin.functions";
import { emergencyStop } from "@/lib/api.functions";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useWithdrawalNotifications } from "@/hooks/use-withdrawal-notifications";
import { useDepositNotifications } from "@/hooks/use-deposit-notifications";
import { useTradingRealtime } from "@/hooks/use-trading-realtime";
import { ModeToggle, useTradingMode } from "@/hooks/use-trading-mode";
import { usePortfolio, fmtUsd } from "@/hooks/use-portfolio";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var navGroups = [
  {
    title: "Cockpit",
    items: [
      { to: "/", label: "Bot Dashboard", icon: IcApps },
      { to: "/engine", label: "Live Engine", icon: IcBigData },
      { to: "/markets", label: "Markets", icon: IcChartPie }
    ]
  },
  {
    title: "Autopilot",
    items: [
      { to: "/strategy", label: "Bot Rules", icon: IcChartArea },
      { to: "/risk", label: "Risk Controls", icon: IcShield },
      { to: "/copy-trading", label: "Copy Trading", icon: IcCopy },
      { to: "/reward-engine", label: "Reward Engine", icon: IcGift }
    ]
  },
  {
    title: "Account",
    items: [
      { to: "/wallets", label: "Wallets", icon: IcWallet },
      { to: "/withdrawals", label: "Withdrawals", icon: IcWallet },
      { to: "/rewards", label: "Rewards Audit", icon: IcGift },
      { to: "/analytics", label: "Analytics", icon: IcAnalytics }
    ]
  },
  {
    title: "System",
    items: [
      { to: "/diagnostics", label: "Diagnostics", icon: IcAnalytics },
      { to: "/architecture", label: "Architecture", icon: IcBlockchain },
      { to: "/modules", label: "Module Map", icon: IcFloorLayer },
      { to: "/roadmap", label: "Roadmap", icon: IcRoadmap }
    ]
  }
];
function AppShell() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [mobileOpen, setMobileOpen] = useState(false);
  useWithdrawalNotifications();
  useDepositNotifications();
  useTradingRealtime();
  return /* @__PURE__ */ jsx("div", { className: "dark min-h-screen w-full text-foreground", children: /* @__PURE__ */ jsxs("div", { className: "flex min-h-screen w-full", children: [
    /* @__PURE__ */ jsxs("aside", { className: "hidden md:flex md:w-56 lg:w-64 shrink-0 flex-col border-r border-border/60 bg-sidebar/60 backdrop-blur-xl", children: [
      /* @__PURE__ */ jsx(SidebarBrand, {}),
      /* @__PURE__ */ jsx(NavList, { pathname }),
      /* @__PURE__ */ jsx(SidebarHealth, {})
    ] }),
    /* @__PURE__ */ jsx(Sheet, { open: mobileOpen, onOpenChange: setMobileOpen, children: /* @__PURE__ */ jsxs(SheetContent, { side: "left", className: "w-72 p-0 bg-sidebar/30 backdrop-blur-2xl backdrop-saturate-150 border-r border-white/10 shadow-2xl", children: [
      /* @__PURE__ */ jsx(SheetTitle, { className: "sr-only", children: "Navigation" }),
      /* @__PURE__ */ jsxs("div", { className: "flex h-full flex-col", children: [
        /* @__PURE__ */ jsx(SidebarBrand, {}),
        /* @__PURE__ */ jsx(NavList, { pathname, onNavigate: () => setMobileOpen(false) }),
        /* @__PURE__ */ jsx(SidebarHealth, {})
      ] })
    ] }) }),
    /* @__PURE__ */ jsxs("div", { className: "flex min-w-0 flex-1 flex-col", children: [
      /* @__PURE__ */ jsx(Topbar, { onMenuClick: () => setMobileOpen(true) }),
      /* @__PURE__ */ jsx("main", { className: "flex-1 min-w-0 px-3 sm:px-4 md:px-8 py-4 sm:py-6 md:py-8", children: /* @__PURE__ */ jsx(Outlet, {}) })
    ] })
  ] }) });
}
function SidebarBrand() {
  return /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2 px-5 py-5 border-b border-border/60", children: [
    /* @__PURE__ */ jsx("div", { className: "grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/20 ring-1 ring-primary/40", children: /* @__PURE__ */ jsx(Gauge, { className: "h-5 w-5 text-primary" }) }),
    /* @__PURE__ */ jsxs("div", { className: "leading-tight min-w-0", children: [
      /* @__PURE__ */ jsx("div", { className: "text-sm font-semibold tracking-tight truncate", children: "Polymarket" }),
      /* @__PURE__ */ jsx("div", { className: "text-[11px] uppercase tracking-[0.18em] text-muted-foreground truncate", children: "Liquidity Suite" })
    ] })
  ] });
}
function SidebarHealth() {
  return /* @__PURE__ */ jsxs("div", { className: "m-3 rounded-lg glass p-3", children: [
    /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2 text-xs", children: [
      /* @__PURE__ */ jsx(Circle, { className: "h-2 w-2 fill-success text-success" }),
      /* @__PURE__ */ jsx("span", { className: "text-muted-foreground", children: "System Health" }),
      /* @__PURE__ */ jsx("span", { className: "ml-auto font-medium text-success", children: "Nominal" })
    ] }),
    /* @__PURE__ */ jsx("div", { className: "mt-2 text-[10px] text-muted-foreground", children: "Engine v4.2.1 \u2022 us-east-1 \u2022 12 markets live" })
  ] });
}
function NavList({ pathname, onNavigate }) {
  return /* @__PURE__ */ jsx("nav", { className: "flex-1 overflow-y-auto px-3 py-4 space-y-4", children: navGroups.map((group) => /* @__PURE__ */ jsxs("div", { className: "space-y-1.5", children: [
    /* @__PURE__ */ jsx("div", { className: "px-3 pt-1 pb-1 text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground/70", children: group.title }),
    group.items.map((item) => {
      const active = item.to === "/" ? pathname === "/" : pathname.startsWith(item.to);
      const Icon = item.icon;
      return /* @__PURE__ */ jsxs(
        Link,
        {
          to: item.to,
          onClick: onNavigate,
          className: cn(
            "group relative flex items-center gap-3 overflow-hidden rounded-xl px-3 py-2.5 text-[13px] font-medium transition-all duration-300 border backdrop-blur-xl",
            "before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-white/40 before:to-transparent",
            "after:pointer-events-none after:absolute after:inset-0 after:rounded-xl after:bg-gradient-to-b after:from-white/10 after:via-transparent after:to-transparent after:opacity-60",
            active ? "border-primary/40 bg-gradient-to-br from-primary/30 via-primary/15 to-chart-2/20 text-foreground shadow-[0_4px_20px_-4px_hsl(var(--primary)/0.4),inset_0_1px_0_0_hsl(var(--primary)/0.3)]" : "border-white/5 bg-gradient-to-br from-white/[0.04] via-white/[0.02] to-transparent text-muted-foreground hover:border-white/10 hover:from-white/[0.08] hover:via-white/[0.04] hover:text-foreground"
          ),
          children: [
            /* @__PURE__ */ jsx("span", { className: cn(
              "relative z-10 grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors",
              active ? "bg-primary/20 ring-1 ring-primary/30" : "bg-white/[0.04] group-hover:bg-white/[0.08]"
            ), children: /* @__PURE__ */ jsx(Icon, { className: cn("h-4 w-4", active && "text-primary drop-shadow-[0_0_6px_hsl(var(--primary)/0.6)]") }) }),
            /* @__PURE__ */ jsx("span", { className: "relative z-10 truncate", children: item.label }),
            active && /* @__PURE__ */ jsx("span", { className: "relative z-10 ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-primary shadow-[0_0_8px_hsl(var(--primary))]" })
          ]
        },
        item.to
      );
    })
  ] }, group.title)) });
}
function Topbar({ onMenuClick }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState(null);
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null));
  }, []);
  async function signOut() {
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }
  const initials = (email ?? "MM").slice(0, 2).toUpperCase();
  return /* @__PURE__ */ jsx("div", { className: "px-3 sm:px-4 md:px-6 pt-3 pb-2", children: /* @__PURE__ */ jsxs("header", { className: "relative group", children: [
    /* @__PURE__ */ jsx("div", { className: "pointer-events-none absolute -inset-0.5 rounded-2xl bg-gradient-to-r from-success/20 via-primary/10 to-primary/20 opacity-30 blur transition duration-1000 group-hover:opacity-50" }),
    /* @__PURE__ */ jsxs("div", { className: "relative flex items-center gap-2 sm:gap-3 rounded-2xl border border-border/60 bg-card/70 backdrop-blur-xl px-2.5 sm:px-3 py-2 shadow-2xl", children: [
      /* @__PURE__ */ jsx(
        "button",
        {
          onClick: onMenuClick,
          className: "md:hidden grid h-9 w-9 shrink-0 place-items-center rounded-lg hover:bg-accent/40 text-foreground",
          "aria-label": "Open menu",
          children: /* @__PURE__ */ jsx(Menu, { className: "h-5 w-5" })
        }
      ),
      /* @__PURE__ */ jsx(AutopilotCluster, {}),
      /* @__PURE__ */ jsx("div", { className: "hidden xl:flex items-center gap-2 text-xs text-tabular min-w-0 overflow-hidden ml-1", children: /* @__PURE__ */ jsx(MarketTicker, {}) }),
      /* @__PURE__ */ jsxs("div", { className: "ml-auto flex items-center gap-2 shrink-0", children: [
        /* @__PURE__ */ jsx(ModeToggle, { compact: true }),
        /* @__PURE__ */ jsx(WalletBalancePill, {}),
        /* @__PURE__ */ jsx(AdminLink, {}),
        /* @__PURE__ */ jsx(
          Link,
          {
            to: "/profile",
            className: "rounded-full ring-2 ring-border hover:ring-primary/60 transition-all",
            title: "Profile",
            children: /* @__PURE__ */ jsx("div", { className: "grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-primary/60 to-chart-2/60 text-[11px] font-semibold text-primary-foreground", children: initials })
          }
        ),
        /* @__PURE__ */ jsx(
          "button",
          {
            onClick: signOut,
            className: "grid h-9 w-9 place-items-center rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors",
            title: "Sign out",
            children: /* @__PURE__ */ jsx(LogOut, { className: "h-4 w-4" })
          }
        )
      ] })
    ] })
  ] }) });
}
async function fetchTicker() {
  const out = {};
  try {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true");
    if (r.ok) {
      const j = await r.json();
      out.btc = { price: j.bitcoin?.usd, change: j.bitcoin?.usd_24h_change };
      out.eth = { price: j.ethereum?.usd, change: j.ethereum?.usd_24h_change };
    }
  } catch {
  }
  try {
    const r = await fetch("https://cloudflare-eth.com", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_gasPrice", params: [] })
    });
    if (r.ok) {
      const j = await r.json();
      const wei = parseInt(j.result, 16);
      out.gas = Math.round(wei / 1e9);
    }
  } catch {
  }
  return out;
}
function MarketTicker() {
  const q = useQuery({ queryKey: ["market-ticker"], queryFn: fetchTicker, refetchInterval: 3e4, staleTime: 25e3 });
  const t = q.data ?? {};
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx(TickerPill, { label: "BTC", price: t.btc?.price, change: t.btc?.change, loading: q.isLoading }),
    /* @__PURE__ */ jsx(TickerPill, { label: "ETH", price: t.eth?.price, change: t.eth?.change, loading: q.isLoading }),
    /* @__PURE__ */ jsx(GasPill, { gas: t.gas, loading: q.isLoading })
  ] });
}
function TickerPill({ label, price, change, loading }) {
  const up = (change ?? 0) >= 0;
  return /* @__PURE__ */ jsxs("div", { className: "glass flex items-center gap-2 rounded-full px-3 py-1.5", children: [
    /* @__PURE__ */ jsx("span", { className: "text-[10px] font-semibold tracking-wider text-muted-foreground", children: label }),
    /* @__PURE__ */ jsx("span", { className: "font-medium text-foreground", children: loading || price == null ? "\u2014" : `$${price.toLocaleString(void 0, { maximumFractionDigits: price > 100 ? 0 : 2 })}` }),
    change != null && /* @__PURE__ */ jsxs("span", { className: cn("text-[11px] font-medium", up ? "text-success" : "text-destructive"), children: [
      up ? "+" : "",
      change.toFixed(2),
      "%"
    ] })
  ] });
}
function GasPill({ gas, loading }) {
  return /* @__PURE__ */ jsxs("div", { className: "glass flex items-center gap-2 rounded-full px-3 py-1.5", children: [
    /* @__PURE__ */ jsx("span", { className: "text-[10px] font-semibold tracking-wider text-muted-foreground", children: "GAS" }),
    /* @__PURE__ */ jsx("span", { className: "font-medium text-foreground", children: loading || gas == null ? "\u2014" : `${gas} gwei` })
  ] });
}
function AdminLink() {
  const fn = useServerFn(checkAmAdmin);
  const q = useQuery({
    queryKey: ["me", "is-admin"],
    queryFn: () => fn(),
    staleTime: 5 * 6e4,
    retry: false
  });
  if (!q.data?.isAdmin) return null;
  return /* @__PURE__ */ jsxs(
    Link,
    {
      to: "/admin",
      className: "hidden sm:inline-flex items-center gap-1.5 rounded-full border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/20",
      title: "Admin console",
      children: [
        /* @__PURE__ */ jsx(ShieldCheck, { className: "h-3.5 w-3.5" }),
        " Admin"
      ]
    }
  );
}
function WalletBalancePill() {
  const { mode, isPaper } = useTradingMode();
  const p = usePortfolio(mode, { realtime: false });
  return /* @__PURE__ */ jsxs(
    Link,
    {
      to: "/wallets",
      className: cn(
        "group/wallet inline-flex items-center rounded-xl border backdrop-blur-sm pl-3 sm:pl-4 pr-1.5 py-1.5 transition-all",
        isPaper ? "border-primary/30 bg-primary/5 hover:border-primary/50 hover:shadow-[0_0_24px_-6px_hsl(var(--primary)/0.45)]" : "border-warning/40 bg-warning/5 hover:border-warning/60 hover:shadow-[0_0_24px_-6px_hsl(var(--warning)/0.4)]"
      ),
      title: isPaper ? "Paper total value \u2014 simulated pUSD + positions" : "Live total value \u2014 real on-chain pUSD + positions",
      children: [
        /* @__PURE__ */ jsxs("div", { className: "flex flex-col leading-none mr-2 sm:mr-3", children: [
          /* @__PURE__ */ jsx(
            "span",
            {
              className: cn(
                "hidden sm:block text-[10px] font-bold uppercase tracking-widest mb-1.5",
                isPaper ? "text-primary" : "text-warning"
              ),
              children: isPaper ? "Paper pUSD" : "Live pUSD"
            }
          ),
          /* @__PURE__ */ jsxs("div", { className: "flex items-baseline gap-1", children: [
            /* @__PURE__ */ jsx("span", { className: "text-sm sm:text-base font-bold text-foreground tabular-nums leading-none", children: fmtUsd(p.equity) }),
            /* @__PURE__ */ jsxs("span", { className: "hidden sm:inline text-muted-foreground text-[10px] font-medium", children: [
              "\xB7 ",
              fmtUsd(p.cash),
              " ",
              isPaper ? "paper" : "on-chain"
            ] })
          ] })
        ] }),
        /* @__PURE__ */ jsx(
          "span",
          {
            className: cn(
              "grid h-8 w-8 place-items-center rounded-lg shadow-lg transition-all group-hover/wallet:scale-105",
              isPaper ? "bg-primary shadow-primary/30 group-hover/wallet:bg-primary/90" : "bg-warning shadow-warning/30 group-hover/wallet:bg-warning/90"
            ),
            children: /* @__PURE__ */ jsx("img", { src: walletIconUrl, alt: "", className: "h-4 w-4", style: { filter: "brightness(0) invert(1)" } })
          }
        )
      ]
    },
    mode
  );
}
function AutopilotCluster() {
  const qc = useQueryClient();
  const stop = useServerFn(emergencyStop);
  const status = useBotStatus();
  const stopMut = useMutation({
    mutationFn: () => stop(),
    onSuccess: (r) => {
      toast.success(`Kill switch \u2014 ${r?.cancelled ?? 0} orders cancelled`);
      qc.invalidateQueries();
    },
    onError: (e) => toast.error(e.message)
  });
  const s = status.data;
  const state = s?.state ?? "idle";
  const tone = state === "running" ? { dot: "bg-success", text: "text-success", ring: "ring-success/40", bg: "bg-success/10", label: "AUTOPILOT" } : state === "partial" ? { dot: "bg-warning", text: "text-warning", ring: "ring-warning/40", bg: "bg-warning/10", label: "PARTIAL" } : state === "paused" ? { dot: "bg-warning", text: "text-warning", ring: "ring-warning/40", bg: "bg-warning/10", label: "PAUSED" } : { dot: "bg-muted-foreground/60", text: "text-muted-foreground", ring: "ring-border", bg: "bg-muted/40", label: "IDLE" };
  return /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2 min-w-0 pl-1 sm:pr-3 sm:border-r sm:border-border/60", children: [
    /* @__PURE__ */ jsxs("div", { className: cn("relative grid h-9 w-9 shrink-0 place-items-center rounded-xl border", tone.bg, tone.ring.replace("ring-", "border-")), children: [
      /* @__PURE__ */ jsx(ShieldCheck, { className: cn("h-4 w-4", tone.text) }),
      state === "running" && /* @__PURE__ */ jsxs("span", { className: "absolute -top-1 -right-1 flex h-3 w-3", children: [
        /* @__PURE__ */ jsx("span", { className: "absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-75" }),
        /* @__PURE__ */ jsx("span", { className: "relative inline-flex h-3 w-3 rounded-full bg-success ring-2 ring-card" })
      ] })
    ] }),
    /* @__PURE__ */ jsxs("div", { className: "hidden sm:flex flex-col leading-none", children: [
      /* @__PURE__ */ jsx("span", { className: "text-[10px] font-bold uppercase tracking-widest text-muted-foreground mb-1.5", children: "Autopilot" }),
      /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2", children: [
        /* @__PURE__ */ jsx("span", { className: cn("text-sm font-semibold leading-none", tone.text), children: tone.label }),
        /* @__PURE__ */ jsxs("span", { className: "px-1.5 py-0.5 rounded-md text-[10px] font-bold tracking-widest text-muted-foreground bg-muted/40 border border-border leading-none tabular-nums", children: [
          s?.running ?? 0,
          "/",
          s?.total ?? 0
        ] })
      ] })
    ] }),
    /* @__PURE__ */ jsxs(
      "button",
      {
        onClick: () => {
          if (confirm("Engage KILL SWITCH? Pauses every bot and cancels all open orders.")) stopMut.mutate();
        },
        disabled: stopMut.isPending || state === "idle",
        title: "Kill switch \u2014 pause all bots & cancel orders",
        className: "hidden md:inline-flex items-center gap-1 ml-1 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-destructive hover:bg-destructive/20 disabled:opacity-50",
        children: [
          /* @__PURE__ */ jsx(Octagon, { className: "h-3 w-3" }),
          " Kill"
        ]
      }
    )
  ] });
}
export {
  AppShell
};
