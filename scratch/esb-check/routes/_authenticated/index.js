// src/routes/_authenticated/index.tsx
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useRef, useState } from "react";
import { ensureMyPaperWallets } from "@/lib/paper-trading.functions";
import { listMyWallets } from "@/lib/portfolio.functions";
import { Activity, Gift, LayoutGrid, Octagon, Pause, Play, Square, TrendingDown, TrendingUp, Zap } from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { toast } from "sonner";
import { PanelCard, StatCard } from "@/components/stat-card";
import { PageHeader, ChartTip } from "@/components/page-chrome";
import { BalanceStatement } from "@/components/balance-statement";
import { BotActivityFeed } from "@/components/bot-activity-feed";
import { BotPreflightCard } from "@/components/bot-preflight-card";
import { LiveReadinessCard } from "@/components/live-readiness-card";
import { MoneyControlPanel } from "@/components/money-control-panel";
import { PortfolioSummary } from "@/components/portfolio-summary";
import { WalletReconciliation } from "@/components/wallet-reconciliation";
import { PositionsByMarket } from "@/components/positions-by-market";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { usePaperAutopilot } from "@/hooks/use-paper-autopilot";
import { useLiveAutopilot } from "@/hooks/use-live-autopilot";
import { getPolymarketMarkets } from "@/lib/polymarket.functions";
import { listRewardsAudit } from "@/lib/reward-engine.functions";
import { cancelAllOrders, emergencyStop } from "@/lib/api.functions";
import { startLiveTradingEngines, stopLiveTradingEngines } from "@/lib/live-trading.functions";
import { cn } from "@/lib/utils";
import { useTradingMode } from "@/hooks/use-trading-mode";
import { usePortfolio, fmtUsd } from "@/hooks/use-portfolio";
import { jsx, jsxs } from "react/jsx-runtime";
var Route = createFileRoute("/_authenticated/")({
  head: () => ({
    meta: [
      { title: "Live Trading Dashboard \u2014 Polymarket Liquidity Suite" },
      { name: "description", content: "Live trading bot status, real pUSD balances, CLOB orders and kill switch." }
    ]
  }),
  // Mode is owned by the authenticated layout TradingModeProvider (app shell + top bar).
  // Do NOT nest another provider here — it desynced ModeToggle from the header balance.
  component: Overview
});
function Overview() {
  const { mode, isPaper } = useTradingMode();
  const fetchWallets = useServerFn(listMyWallets);
  const wallets = useQuery({
    queryKey: ["wallets"],
    queryFn: async () => {
      const rows = await fetchWallets({ data: void 0 });
      return Array.isArray(rows) ? rows : [];
    }
  });
  const fetchMarkets = useServerFn(getPolymarketMarkets);
  const markets = useQuery({
    queryKey: ["polymarket-markets-overview"],
    queryFn: () => fetchMarkets({ data: { limit: 100 } }),
    refetchInterval: 3e4
  });
  const fills = useQuery({
    queryKey: ["dashboard-fills-24h", mode],
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 36e5).toISOString();
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [];
      const { data: ws } = await supabase.from("wallets").select("id").eq("user_id", auth.user.id).eq("paper_mode", isPaper);
      const ids = (ws ?? []).map((w) => w.id);
      if (!ids.length) return [];
      if (isPaper) {
        const { data: data2 } = await supabase.from("trades").select("price, size, fee_usdc, side, executed_at, pnl").in("wallet_id", ids).gte("executed_at", since).order("executed_at");
        return (data2 ?? []).map((t) => ({
          price: t.price,
          size: t.size,
          fee: t.fee_usdc,
          side: t.side,
          filled_at: t.executed_at,
          pnl: t.pnl
        }));
      }
      const { data } = await supabase.from("external_fills").select("price, size, fee, side, outcome, filled_at").in("wallet_id", ids).gte("filled_at", since).order("filled_at");
      return data ?? [];
    }
  });
  useRealtimeInvalidate("wallets", ["wallets"]);
  useRealtimeInvalidate(isPaper ? "trades" : "external_fills", ["dashboard-fills-24h", mode]);
  const portfolio = usePortfolio(mode, { realtime: false });
  const liveWallets = (wallets.data ?? []).filter((w) => !w.paper_mode);
  const paperWallets = (wallets.data ?? []).filter((w) => w.paper_mode);
  const modeWallets = isPaper ? paperWallets : liveWallets;
  const fillsList = fills.data ?? [];
  const pnl24h = fillsList.reduce((a, f) => a + Number(f.pnl ?? 0), 0);
  const fees24h = fillsList.reduce((a, f) => a + Number(f.fee ?? 0), 0);
  const activeMarkets = markets.data?.markets.length ?? 0;
  const totalVol = (markets.data?.markets ?? []).reduce((a, m) => a + m.volume, 0);
  const series = bucketize(fillsList);
  let _cum = 0;
  const cumSeries = series.map((s) => ({ t: s.t, cumPnl: _cum = Math.round((_cum + s.pnl) * 1e4) / 1e4 }));
  const [selectedWalletId, setSelectedWalletId] = useState(null);
  useEffect(() => {
    setSelectedWalletId(null);
  }, [mode]);
  const firstWalletId = modeWallets[0]?.id ?? null;
  const activeWalletId = selectedWalletId ?? firstWalletId;
  const seedPaper = useServerFn(ensureMyPaperWallets);
  const seededRef = useRef(false);
  const qc = useQueryClient();
  useEffect(() => {
    if (!wallets.data || seededRef.current) return;
    const hasPaper = wallets.data.some((w) => w.paper_mode);
    if (hasPaper) return;
    seededRef.current = true;
    seedPaper({}).then(() => qc.invalidateQueries({ queryKey: ["wallets"] })).catch((e) => toast.error(`Could not create paper wallets: ${e?.message ?? e}`));
  }, [wallets.data, seedPaper, qc]);
  const paperAutopilot = usePaperAutopilot({ intervalSec: 12 });
  const liveAutopilot = useLiveAutopilot({ intervalSec: 30, enabled: !isPaper });
  return /* @__PURE__ */ jsxs("div", { className: "space-y-6", children: [
    /* @__PURE__ */ jsx("div", { className: "flex flex-wrap items-center justify-between gap-3", children: /* @__PURE__ */ jsxs("div", { className: "flex flex-col gap-1 min-w-0", children: [
      /* @__PURE__ */ jsx("h2", { className: "text-lg font-semibold text-foreground", children: isPaper ? "Paper Trading Dashboard" : "Live Trading Dashboard" }),
      /* @__PURE__ */ jsx("span", { className: "text-xs text-muted-foreground", children: isPaper ? "Paper balances (simulated pUSD) \xB7 use the top Paper / Live switch to change mode." : "Live balances (real on-chain pUSD) \xB7 use the top Paper / Live switch to change mode." })
    ] }) }),
    /* @__PURE__ */ jsx(
      TradingStatusBanner,
      {
        mode,
        paperAutopilot,
        liveAutopilot
      }
    ),
    /* @__PURE__ */ jsx(
      BotStatusStrip,
      {
        wallets: modeWallets,
        walletId: activeWalletId,
        onWalletChange: setSelectedWalletId,
        paperAutopilot,
        mode,
        equity: portfolio.equity
      }
    ),
    /* @__PURE__ */ jsx(BotPreflightCard, { walletId: activeWalletId, mode }),
    !isPaper && /* @__PURE__ */ jsx(LiveReadinessCard, {}),
    /* @__PURE__ */ jsx(PortfolioSummary, { mode }),
    /* @__PURE__ */ jsxs("div", { className: "grid gap-4 lg:grid-cols-3", children: [
      /* @__PURE__ */ jsx(MoneyControlPanel, {}),
      /* @__PURE__ */ jsxs("div", { className: "grid gap-4 grid-cols-2 lg:col-span-2 content-start", children: [
        /* @__PURE__ */ jsx(
          StatCard,
          {
            label: "Active Markets",
            value: `${activeMarkets}`,
            icon: LayoutGrid,
            hint: `$${(totalVol / 1e6).toFixed(2)}M total volume`
          }
        ),
        /* @__PURE__ */ jsx(
          StatCard,
          {
            label: "Fees Paid 24h",
            value: fmtUsd(fees24h),
            icon: Gift,
            hint: isPaper ? "Simulated \u2014 deducted from fills" : "Real fees from worker fills"
          }
        ),
        /* @__PURE__ */ jsx(
          MiniCard,
          {
            label: "Best Trade (24h)",
            value: portfolio.bestTrade > 0 ? `+${fmtUsd(portfolio.bestTrade)}` : "\u2014",
            sub: "Max realized profit",
            tone: portfolio.bestTrade > 0 ? "success" : void 0
          }
        ),
        /* @__PURE__ */ jsx(
          MiniCard,
          {
            label: "Worst Trade (24h)",
            value: portfolio.worstTrade < 0 ? fmtUsd(portfolio.worstTrade) : "\u2014",
            sub: "Max realized loss",
            tone: portfolio.worstTrade < 0 ? "warning" : void 0
          }
        )
      ] })
    ] }),
    /* @__PURE__ */ jsx(BotLiveGrid, { mode }),
    /* @__PURE__ */ jsx(BotActivityFeed, { mode }),
    /* @__PURE__ */ jsx(WalletReconciliation, { mode }),
    /* @__PURE__ */ jsx(BalanceStatement, { mode }),
    /* @__PURE__ */ jsx(PositionsByMarket, { mode }),
    /* @__PURE__ */ jsx("div", { className: "grid gap-4 md:grid-cols-2 xl:grid-cols-3", children: /* @__PURE__ */ jsx(
      PanelCard,
      {
        className: "xl:col-span-2",
        title: `Trading Volume 24h (${isPaper ? "Paper" : "Live"})`,
        subtitle: isPaper ? "Blue area = trade volume/hr \xB7 Green line = realized PnL/hr" : "Hourly fill volume from your live worker",
        right: /* @__PURE__ */ jsx(ModeBadge, { mode }),
        children: /* @__PURE__ */ jsx("div", { className: "h-72", children: /* @__PURE__ */ jsx(ResponsiveContainer, { children: /* @__PURE__ */ jsxs(AreaChart, { data: series, margin: { left: -10, right: 10, top: 10 }, children: [
          /* @__PURE__ */ jsx("defs", { children: /* @__PURE__ */ jsxs("linearGradient", { id: "vol-grad", x1: "0", x2: "0", y1: "0", y2: "1", children: [
            /* @__PURE__ */ jsx("stop", { offset: "0%", stopColor: "var(--chart-1)", stopOpacity: 0.4 }),
            /* @__PURE__ */ jsx("stop", { offset: "100%", stopColor: "var(--chart-1)", stopOpacity: 0 })
          ] }) }),
          /* @__PURE__ */ jsx(CartesianGrid, { stroke: "oklch(1 0 0 / 0.05)", vertical: false }),
          /* @__PURE__ */ jsx(XAxis, { dataKey: "t", tick: { fill: "oklch(0.7 0.02 260)", fontSize: 11 }, axisLine: false, tickLine: false }),
          /* @__PURE__ */ jsx(YAxis, { tick: { fill: "oklch(0.7 0.02 260)", fontSize: 11 }, axisLine: false, tickLine: false }),
          /* @__PURE__ */ jsx(Tooltip, { content: /* @__PURE__ */ jsx(ChartTip, {}) }),
          /* @__PURE__ */ jsx(Area, { type: "monotone", dataKey: "notional", name: "Volume ($)", stroke: "var(--chart-1)", strokeWidth: 2, fill: "url(#vol-grad)" }),
          isPaper && /* @__PURE__ */ jsx(Area, { type: "monotone", dataKey: "pnl", name: "PnL ($)", stroke: "var(--chart-2)", strokeWidth: 2, fill: "none", strokeDasharray: "5 3" })
        ] }) }) })
      }
    ) }),
    isPaper && cumSeries.some((s) => s.cumPnl !== 0) && /* @__PURE__ */ jsx(CumulativePnLChart, { series: cumSeries, pnl: pnl24h }),
    /* @__PURE__ */ jsx(RewardsSection, {}),
    /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap items-center gap-2", children: [
      /* @__PURE__ */ jsxs(
        Link,
        {
          to: "/strategy",
          className: "inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-sm transition hover:opacity-90",
          children: [
            /* @__PURE__ */ jsx(Activity, { className: "h-4 w-4" }),
            " Tune bot rules"
          ]
        }
      ),
      /* @__PURE__ */ jsxs(
        Link,
        {
          to: "/engine",
          className: "inline-flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition hover:bg-accent",
          children: [
            /* @__PURE__ */ jsx(LayoutGrid, { className: "h-4 w-4" }),
            " Live engine monitor"
          ]
        }
      ),
      /* @__PURE__ */ jsxs(
        Link,
        {
          to: "/rewards",
          className: "inline-flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition hover:bg-accent",
          children: [
            /* @__PURE__ */ jsx(Gift, { className: "h-4 w-4" }),
            " Rewards audit"
          ]
        }
      )
    ] })
  ] });
}
function RewardsSection() {
  const fetchAudit = useServerFn(listRewardsAudit);
  const [walletId, setWalletId] = useState("all");
  const [hours, setHours] = useState("24");
  const since = useMemo(
    () => new Date(Date.now() - Number(hours) * 36e5).toISOString(),
    [hours]
  );
  const audit = useQuery({
    queryKey: ["rewards-dashboard", walletId, hours],
    queryFn: () => fetchAudit({
      data: {
        wallet_id: walletId === "all" ? void 0 : walletId,
        from: since,
        limit: 1e3
      }
    }),
    refetchInterval: 3e4
  });
  useRealtimeInvalidate("rewards", ["rewards-dashboard", walletId, hours]);
  const ticks = audit.data?.ticks ?? [];
  const wallets = audit.data?.wallets ?? [];
  const series = useMemo(() => {
    const buckets = /* @__PURE__ */ new Map();
    for (const r of [...ticks].reverse()) {
      const d = new Date(r.computed_at);
      const key = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:00`;
      const prev = buckets.get(key) ?? { t: key, reward: 0, objective: 0 };
      prev.reward += Number(r.total);
      prev.objective += Number(r.objective);
      buckets.set(key, prev);
    }
    return Array.from(buckets.values());
  }, [ticks]);
  const totalReward = ticks.reduce((s, r) => s + Number(r.total), 0);
  return /* @__PURE__ */ jsx(
    PanelCard,
    {
      title: "Rewards",
      subtitle: `${ticks.length} ticks \xB7 \u03A3 reward ${totalReward.toFixed(4)} (last ${hours}h)`,
      right: /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2", children: [
        /* @__PURE__ */ jsxs(Select, { value: walletId, onValueChange: setWalletId, children: [
          /* @__PURE__ */ jsx(SelectTrigger, { className: "h-8 w-[160px] text-xs", children: /* @__PURE__ */ jsx(SelectValue, { placeholder: "Wallet" }) }),
          /* @__PURE__ */ jsxs(SelectContent, { children: [
            /* @__PURE__ */ jsx(SelectItem, { value: "all", children: "All wallets" }),
            wallets.map((w) => /* @__PURE__ */ jsx(SelectItem, { value: w.id, children: w.label }, w.id))
          ] })
        ] }),
        /* @__PURE__ */ jsxs(Select, { value: hours, onValueChange: setHours, children: [
          /* @__PURE__ */ jsx(SelectTrigger, { className: "h-8 w-[110px] text-xs", children: /* @__PURE__ */ jsx(SelectValue, {}) }),
          /* @__PURE__ */ jsxs(SelectContent, { children: [
            /* @__PURE__ */ jsx(SelectItem, { value: "1", children: "Last 1h" }),
            /* @__PURE__ */ jsx(SelectItem, { value: "6", children: "Last 6h" }),
            /* @__PURE__ */ jsx(SelectItem, { value: "24", children: "Last 24h" }),
            /* @__PURE__ */ jsx(SelectItem, { value: "168", children: "Last 7d" })
          ] })
        ] })
      ] }),
      children: /* @__PURE__ */ jsx("div", { className: "h-60", children: /* @__PURE__ */ jsx(ResponsiveContainer, { children: /* @__PURE__ */ jsxs(AreaChart, { data: series, margin: { left: -10, right: 10, top: 10 }, children: [
        /* @__PURE__ */ jsx("defs", { children: /* @__PURE__ */ jsxs("linearGradient", { id: "rw-dash", x1: "0", x2: "0", y1: "0", y2: "1", children: [
          /* @__PURE__ */ jsx("stop", { offset: "0%", stopColor: "var(--chart-1)", stopOpacity: 0.55 }),
          /* @__PURE__ */ jsx("stop", { offset: "100%", stopColor: "var(--chart-1)", stopOpacity: 0 })
        ] }) }),
        /* @__PURE__ */ jsx(CartesianGrid, { stroke: "oklch(1 0 0 / 0.05)", vertical: false }),
        /* @__PURE__ */ jsx(XAxis, { dataKey: "t", tick: { fill: "oklch(0.7 0.02 260)", fontSize: 11 }, axisLine: false, tickLine: false }),
        /* @__PURE__ */ jsx(YAxis, { tick: { fill: "oklch(0.7 0.02 260)", fontSize: 11 }, axisLine: false, tickLine: false }),
        /* @__PURE__ */ jsx(Tooltip, { content: /* @__PURE__ */ jsx(ChartTip, {}) }),
        /* @__PURE__ */ jsx(Area, { type: "monotone", dataKey: "reward", stroke: "var(--chart-1)", strokeWidth: 2, fill: "url(#rw-dash)" }),
        /* @__PURE__ */ jsx(Area, { type: "monotone", dataKey: "objective", stroke: "var(--chart-2)", strokeWidth: 2, fill: "none" })
      ] }) }) })
    }
  );
}
function MiniCard({ label, value, sub, tone }) {
  return /* @__PURE__ */ jsxs("div", { className: "rounded-lg border border-border/60 bg-card px-4 py-3", children: [
    /* @__PURE__ */ jsx("div", { className: "text-[11px] uppercase tracking-wider text-muted-foreground", children: label }),
    /* @__PURE__ */ jsx("div", { className: cn(
      "mt-1 text-xl font-semibold tabular-nums",
      tone === "success" && "text-success",
      tone === "warning" && "text-destructive"
    ), children: value }),
    sub && /* @__PURE__ */ jsx("div", { className: "mt-0.5 text-[11px] text-muted-foreground", children: sub })
  ] });
}
function CumulativePnLChart({ series, pnl }) {
  return /* @__PURE__ */ jsx(
    PanelCard,
    {
      title: "Cumulative Realized PnL (Paper \xB7 last 24h)",
      subtitle: `Running realized profit/loss over the last 24h \u2014 net: ${pnl >= 0 ? "+" : ""}${fmtUsd(pnl)}`,
      children: /* @__PURE__ */ jsx("div", { className: "h-52", children: /* @__PURE__ */ jsx(ResponsiveContainer, { children: /* @__PURE__ */ jsxs(AreaChart, { data: series, margin: { left: -10, right: 10, top: 10 }, children: [
        /* @__PURE__ */ jsx("defs", { children: /* @__PURE__ */ jsxs("linearGradient", { id: "cum-pnl", x1: "0", x2: "0", y1: "0", y2: "1", children: [
          /* @__PURE__ */ jsx("stop", { offset: "0%", stopColor: "var(--chart-2)", stopOpacity: 0.4 }),
          /* @__PURE__ */ jsx("stop", { offset: "100%", stopColor: "var(--chart-2)", stopOpacity: 0 })
        ] }) }),
        /* @__PURE__ */ jsx(CartesianGrid, { stroke: "oklch(1 0 0 / 0.05)", vertical: false }),
        /* @__PURE__ */ jsx(XAxis, { dataKey: "t", tick: { fill: "oklch(0.7 0.02 260)", fontSize: 11 }, axisLine: false, tickLine: false }),
        /* @__PURE__ */ jsx(YAxis, { tick: { fill: "oklch(0.7 0.02 260)", fontSize: 11 }, axisLine: false, tickLine: false }),
        /* @__PURE__ */ jsx(ReferenceLine, { y: 0, stroke: "oklch(0.55 0.02 260)", strokeDasharray: "4 3" }),
        /* @__PURE__ */ jsx(Tooltip, { content: /* @__PURE__ */ jsx(ChartTip, {}) }),
        /* @__PURE__ */ jsx(Area, { type: "monotone", dataKey: "cumPnl", name: "Cum. PnL ($)", stroke: "var(--chart-2)", strokeWidth: 2, fill: "url(#cum-pnl)" })
      ] }) }) })
    }
  );
}
function bucketize(fills) {
  const buckets = /* @__PURE__ */ new Map();
  const now = Date.now();
  for (let i = 23; i >= 0; i--) {
    const h = new Date(now - i * 36e5).getUTCHours();
    buckets.set(`${String(h).padStart(2, "0")}:00`, { notional: 0, count: 0, pnl: 0 });
  }
  for (const f of fills) {
    const h = new Date(f.filled_at).getUTCHours();
    const k = `${String(h).padStart(2, "0")}:00`;
    const b = buckets.get(k);
    if (!b) continue;
    b.notional += Number(f.price) * Number(f.size);
    b.pnl += Number(f.pnl ?? 0);
    b.count += 1;
  }
  return Array.from(buckets.entries()).map(([t, v]) => ({
    t,
    notional: Math.round(v.notional * 100) / 100,
    pnl: Math.round(v.pnl * 1e4) / 1e4,
    count: v.count
  }));
}
function BotStatusStrip({
  wallets,
  walletId,
  onWalletChange,
  paperAutopilot,
  mode,
  equity
}) {
  const qc = useQueryClient();
  const stop = useServerFn(emergencyStop);
  const cancelAll = useServerFn(cancelAllOrders);
  const startLive = useServerFn(startLiveTradingEngines);
  const stopLive = useServerFn(stopLiveTradingEngines);
  const status = useQuery({
    queryKey: ["bot-status", mode],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) throw new Error("Not signed in");
      const { data: w } = await supabase.from("wallets").select("id").eq("user_id", auth.user.id).eq("paper_mode", mode === "paper");
      const ids = (w ?? []).map((x) => x.id);
      if (ids.length === 0) return { running: 0, total: 0, lastTick: null, perWallet: {} };
      const { data: settings } = await supabase.from("strategy_settings").select("wallet_id,engine_running,updated_at").in("wallet_id", ids);
      const running2 = (settings ?? []).filter((s2) => s2.engine_running).length;
      const [{ data: lastTrade }, { data: lastOrder }] = await Promise.all([
        supabase.from("trades").select("executed_at").in("wallet_id", ids).order("executed_at", { ascending: false }).limit(1),
        supabase.from("orders").select("updated_at").in("wallet_id", ids).order("updated_at", { ascending: false }).limit(1)
      ]);
      const candidates = [
        lastTrade?.[0]?.executed_at,
        lastOrder?.[0]?.updated_at,
        ...(settings ?? []).map((s2) => s2.updated_at)
      ].filter(Boolean);
      const lastTick = candidates.sort().slice(-1)[0] ?? null;
      const perWallet = Object.fromEntries((settings ?? []).map((s2) => [s2.wallet_id, !!s2.engine_running]));
      return { running: running2, total: ids.length, lastTick, perWallet };
    },
    refetchInterval: 5e3
  });
  useRealtimeInvalidate("strategy_settings", ["bot-status", mode], { pollMs: 5e3 });
  useRealtimeInvalidate("wallets", ["bot-status", mode], { pollMs: 5e3 });
  const toggleEngine = useMutation({
    mutationFn: async (next) => {
      if (mode === "live") {
        if (next) {
          const r = await startLive({ data: {} });
          return { next: true, started: r.started };
        }
        await stopLive({ data: {} });
        return { next: false, started: 0 };
      }
      const ids = wallets.map((w) => w.id);
      if (ids.length === 0) throw new Error("No paper wallets");
      const defaults = { mode: "delta_neutral", exposure_limit: 5e3, daily_loss_limit: 500, order_cap: 200 };
      const rows = ids.map((id) => ({
        wallet_id: id,
        engine_running: next,
        ...defaults
      }));
      const { error } = await supabase.from("strategy_settings").upsert(rows, { onConflict: "wallet_id" });
      if (error) throw new Error(error.message);
      return { next, started: ids.length };
    },
    onSuccess: (res) => {
      toast.success(
        res.next ? mode === "paper" ? "Paper bot started \u2014 auto-ticks every ~12s" : `Live bot started on ${res.started} wallet(s)` : "Bot paused"
      );
      qc.invalidateQueries({ queryKey: ["bot-status", mode] });
      qc.invalidateQueries({ queryKey: ["paper-autopilot-status"] });
      qc.invalidateQueries({ queryKey: ["live-autopilot-status"] });
      qc.invalidateQueries({ queryKey: ["live-trading-readiness"] });
      qc.invalidateQueries({ queryKey: ["bot-preflight"] });
      qc.invalidateQueries({ queryKey: ["wallets"] });
    },
    onError: (e) => toast.error(e.message)
  });
  const stopMut = useMutation({
    mutationFn: () => stop(),
    onSuccess: (r) => {
      toast.success(`Kill switch engaged \u2014 ${r?.cancelled ?? 0} orders cancelled`);
      qc.invalidateQueries();
    },
    onError: (e) => toast.error(e.message)
  });
  const cancelMut = useMutation({
    mutationFn: () => cancelAll({ data: {} }),
    onSuccess: (r) => {
      toast.success(`Cancelled ${r?.cancelled ?? 0} open orders`);
      qc.invalidateQueries({ queryKey: ["orders-active"] });
    },
    onError: (e) => toast.error(e.message)
  });
  const s = status.data;
  const running = (s?.running ?? 0) > 0;
  const selectedRunning = walletId ? !!s?.perWallet?.[walletId] : false;
  return /* @__PURE__ */ jsx(
    PageHeader,
    {
      title: mode === "paper" ? "Paper Bot Control" : "Live Bot Control",
      subtitle: mode === "paper" ? "Paper wallets \xB7 simulated pUSD \xB7 autopilot ticks the paper engine" : "Live wallets \xB7 real on-chain pUSD \xB7 autopilot submits CLOB orders",
      actions: /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap items-center gap-2", children: [
        wallets.length > 1 && /* @__PURE__ */ jsxs(Select, { value: walletId ?? void 0, onValueChange: onWalletChange, children: [
          /* @__PURE__ */ jsx(SelectTrigger, { className: "h-8 w-[180px] text-xs", children: /* @__PURE__ */ jsx(SelectValue, { placeholder: "Wallet" }) }),
          /* @__PURE__ */ jsx(SelectContent, { children: wallets.map((w) => /* @__PURE__ */ jsx(SelectItem, { value: w.id, children: w.label }, w.id)) })
        ] }),
        /* @__PURE__ */ jsxs(
          "button",
          {
            onClick: () => toggleEngine.mutate(!selectedRunning),
            disabled: !walletId || toggleEngine.isPending,
            className: cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider ring-1 transition-colors disabled:opacity-60",
              selectedRunning ? "bg-warning/15 text-warning ring-warning/40 hover:bg-warning/25" : "bg-primary/15 text-primary ring-primary/40 hover:bg-primary/25 shadow-[0_0_18px_-6px_var(--primary)]"
            ),
            title: selectedRunning ? "Pause this wallet's bot" : "Start this wallet's bot",
            children: [
              selectedRunning ? /* @__PURE__ */ jsx(Pause, { className: "h-3 w-3" }) : /* @__PURE__ */ jsx(Play, { className: "h-3 w-3" }),
              selectedRunning ? "Pause" : "Start"
            ]
          }
        ),
        /* @__PURE__ */ jsxs("span", { className: cn(
          "inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[11px] font-medium ring-1",
          running ? "bg-success/15 text-success ring-success/40 shadow-[0_0_18px_-4px_var(--success)]" : "bg-muted/40 text-muted-foreground ring-border"
        ), children: [
          /* @__PURE__ */ jsx("span", { className: cn("h-2 w-2 rounded-full", running ? "bg-success animate-pulse" : "bg-muted-foreground/60") }),
          s?.running ?? 0,
          "/",
          s?.total ?? 0,
          " ",
          mode,
          " wallets ",
          running ? "RUNNING" : "IDLE"
        ] }),
        /* @__PURE__ */ jsxs("span", { className: "inline-flex items-center gap-1.5 rounded-full bg-primary/10 text-primary ring-1 ring-primary/30 px-3 py-1.5 text-[11px] font-mono", title: "Total account value \u2014 matches the Portfolio Summary", children: [
          /* @__PURE__ */ jsx(Zap, { className: "h-3 w-3" }),
          " ",
          fmtUsd(equity),
          " equity"
        ] }),
        /* @__PURE__ */ jsxs("span", { className: "inline-flex items-center gap-1.5 rounded-full bg-muted/40 text-muted-foreground ring-1 ring-border px-3 py-1.5 text-[11px]", children: [
          "Last tick ",
          s?.lastTick ? new Date(s.lastTick).toLocaleTimeString() : "\u2014"
        ] }),
        paperAutopilot.paperWallets > 0 && /* @__PURE__ */ jsxs(
          "span",
          {
            className: cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium ring-1",
              paperAutopilot.active ? "bg-primary/10 text-primary ring-primary/30" : "bg-muted/40 text-muted-foreground ring-border"
            ),
            title: paperAutopilot.error ? `Paper tick error: ${paperAutopilot.error}` : paperAutopilot.active ? `Auto-ticking every ${paperAutopilot.intervalSec}s` : "Start a paper wallet to begin auto-ticking",
            children: [
              /* @__PURE__ */ jsx(
                "span",
                {
                  className: cn(
                    "h-1.5 w-1.5 rounded-full",
                    paperAutopilot.active ? "bg-primary animate-pulse" : "bg-muted-foreground/60"
                  )
                }
              ),
              "Paper bot ",
              paperAutopilot.active ? "ON" : "OFF",
              paperAutopilot.lastRun && /* @__PURE__ */ jsxs("span", { className: "font-mono opacity-70", children: [
                "\xB7 ",
                paperAutopilot.lastRun.fills,
                "f @ ",
                new Date(paperAutopilot.lastRun.at).toLocaleTimeString()
              ] })
            ]
          }
        ),
        /* @__PURE__ */ jsxs(
          "button",
          {
            onClick: () => cancelMut.mutate(),
            disabled: cancelMut.isPending,
            className: "inline-flex items-center gap-1.5 rounded-full bg-warning/15 text-warning ring-1 ring-warning/40 px-3 py-1.5 text-[11px] font-medium hover:bg-warning/25 disabled:opacity-60",
            children: [
              /* @__PURE__ */ jsx(Square, { className: "h-3 w-3" }),
              " Cancel All"
            ]
          }
        ),
        /* @__PURE__ */ jsxs(
          "button",
          {
            onClick: () => {
              if (confirm("Engage KILL SWITCH? This pauses every bot and cancels all open orders.")) stopMut.mutate();
            },
            disabled: stopMut.isPending,
            className: "inline-flex items-center gap-1.5 rounded-full bg-destructive/20 text-destructive ring-1 ring-destructive/50 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider hover:bg-destructive/30 disabled:opacity-60 shadow-[0_0_20px_-6px_var(--destructive)]",
            children: [
              /* @__PURE__ */ jsx(Octagon, { className: "h-3 w-3" }),
              " Kill Switch"
            ]
          }
        )
      ] })
    }
  );
}
function BotLiveGrid({ mode }) {
  return /* @__PURE__ */ jsxs("div", { className: "grid gap-4 lg:grid-cols-3", children: [
    /* @__PURE__ */ jsx(PositionsPanel, { mode }),
    /* @__PURE__ */ jsx(OrdersPanel, { mode }),
    /* @__PURE__ */ jsx(FillsFeedPanel, { mode })
  ] });
}
async function fetchModeWalletIds(isPaper) {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return [];
  const { data } = await supabase.from("wallets").select("id").eq("user_id", auth.user.id).eq("paper_mode", isPaper);
  return (data ?? []).map((w) => w.id);
}
function heldLabel(heldMs) {
  if (!heldMs) return "\u2014";
  if (heldMs < 6e4) return `${Math.floor(heldMs / 1e3)}s`;
  if (heldMs < 36e5) return `${Math.floor(heldMs / 6e4)}m`;
  if (heldMs < 864e5) return `${Math.floor(heldMs / 36e5)}h ${Math.floor(heldMs % 36e5 / 6e4)}m`;
  return `${Math.floor(heldMs / 864e5)}d ${Math.floor(heldMs % 864e5 / 36e5)}h`;
}
function PositionsPanel({ mode }) {
  const isPaper = mode === "paper";
  const portfolio = usePortfolio(mode, { realtime: false });
  const rows = portfolio.positions;
  return /* @__PURE__ */ jsx(
    PanelCard,
    {
      title: isPaper ? "Paper Open Positions" : "Live Open Positions",
      subtitle: `${rows.length} ${isPaper ? "paper" : "live"} \xB7 ${fmtUsd(portfolio.marketValue)} market value`,
      right: /* @__PURE__ */ jsx(ModeBadge, { mode }),
      children: rows.length === 0 ? /* @__PURE__ */ jsx(EmptyRow, { label: `No open ${isPaper ? "paper" : "live"} positions` }) : /* @__PURE__ */ jsx("div", { className: "max-h-72 space-y-2 overflow-auto", children: rows.map((p) => /* @__PURE__ */ jsxs("div", { className: "rounded-md border border-border/50 px-2.5 py-2 text-xs hover:bg-accent/20", children: [
        /* @__PURE__ */ jsxs("div", { className: "flex items-center justify-between gap-2", children: [
          /* @__PURE__ */ jsx("div", { className: "min-w-0 flex-1 truncate text-foreground", children: p.marketName }),
          /* @__PURE__ */ jsxs("span", { className: "shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground", children: [
            p.outcome || p.side,
            " \xB7 ",
            heldLabel(p.heldMs)
          ] })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "mt-1.5 grid grid-cols-3 gap-x-2 gap-y-1 font-mono text-[10px]", children: [
          /* @__PURE__ */ jsx(Metric, { k: "Qty", v: p.quantity.toFixed(2) }),
          /* @__PURE__ */ jsx(Metric, { k: "Entry", v: `$${p.entryPrice.toFixed(3)}` }),
          /* @__PURE__ */ jsx(Metric, { k: "Current", v: `$${p.currentPrice.toFixed(3)}` }),
          /* @__PURE__ */ jsx(Metric, { k: "Invested", v: fmtUsd(p.invested) }),
          /* @__PURE__ */ jsx(Metric, { k: "Mkt Value", v: fmtUsd(p.marketValue) }),
          /* @__PURE__ */ jsx(
            Metric,
            {
              k: "Unreal.",
              v: `${p.unrealized >= 0 ? "+" : ""}${fmtUsd(p.unrealized)}`,
              cls: p.unrealized >= 0 ? "text-success" : "text-destructive"
            }
          )
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "mt-1 flex items-center justify-between text-[10px]", children: [
          /* @__PURE__ */ jsx("span", { className: "text-muted-foreground", children: "ROI" }),
          /* @__PURE__ */ jsxs("span", { className: cn("font-mono font-semibold", p.roi >= 0 ? "text-success" : "text-destructive"), children: [
            p.roi >= 0 ? "+" : "",
            p.roi.toFixed(1),
            "%"
          ] })
        ] })
      ] }, p.id)) })
    }
  );
}
function Metric({ k, v, cls }) {
  return /* @__PURE__ */ jsxs("div", { className: "flex flex-col", children: [
    /* @__PURE__ */ jsx("span", { className: "text-[9px] uppercase tracking-wider text-muted-foreground/70", children: k }),
    /* @__PURE__ */ jsx("span", { className: cn("text-foreground", cls), children: v })
  ] });
}
function OrdersPanel({ mode }) {
  const isPaper = mode === "paper";
  const orders = useQuery({
    queryKey: ["orders-active", mode],
    queryFn: async () => {
      const ids = await fetchModeWalletIds(isPaper);
      if (!ids.length) return [];
      const { data } = await supabase.from("orders").select("id, side, price, size, filled, status, outcome, created_at, paper, markets(name)").in("wallet_id", ids).in("status", ["Pending", "Open", "PartiallyFilled"]).order("created_at", { ascending: false }).limit(20);
      return data ?? [];
    },
    refetchInterval: 5e3
  });
  useRealtimeInvalidate("orders", ["orders-active", mode]);
  const rows = orders.data ?? [];
  return /* @__PURE__ */ jsx(
    PanelCard,
    {
      title: isPaper ? "Paper Active Orders" : "Live Active Orders",
      subtitle: `${rows.length} resting ${isPaper ? "paper" : "live"}`,
      right: /* @__PURE__ */ jsx(ModeBadge, { mode }),
      children: rows.length === 0 ? /* @__PURE__ */ jsx(EmptyRow, { label: `No active ${isPaper ? "paper" : "live"} orders` }) : /* @__PURE__ */ jsx("div", { className: "space-y-1 max-h-72 overflow-auto", children: rows.map((o) => /* @__PURE__ */ jsxs("div", { className: "flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent/30", children: [
        /* @__PURE__ */ jsxs("div", { className: "min-w-0 flex-1", children: [
          /* @__PURE__ */ jsx("div", { className: "truncate text-foreground", children: o.markets?.name ?? "\u2014" }),
          /* @__PURE__ */ jsxs("div", { className: "text-[10px] text-muted-foreground font-mono", children: [
            /* @__PURE__ */ jsx("span", { className: o.side === "BUY" ? "text-success" : "text-destructive", children: o.side }),
            " ",
            o.outcome ?? "",
            " \xB7 ",
            Number(o.filled ?? 0).toFixed(2),
            "/",
            Number(o.size).toFixed(2),
            " @ $",
            Number(o.price).toFixed(3)
          ] })
        ] }),
        /* @__PURE__ */ jsx("span", { className: "font-mono text-[10px] text-muted-foreground", children: o.status })
      ] }, o.id)) })
    }
  );
}
function FillsFeedPanel({ mode }) {
  const isPaper = mode === "paper";
  const fills = useQuery({
    queryKey: ["bot-fills-feed", mode],
    queryFn: async () => {
      const ids = await fetchModeWalletIds(isPaper);
      if (!ids.length) return [];
      if (!isPaper) {
        const { data: data2 } = await supabase.from("external_fills").select("id, price, size, side, outcome, filled_at, market_question").in("wallet_id", ids).order("filled_at", { ascending: false }).limit(25);
        return (data2 ?? []).map((f) => ({
          id: f.id,
          price: f.price,
          size: f.size,
          side: f.side,
          executed_at: f.filled_at,
          market_name: f.market_question ?? f.outcome ?? "Live fill"
        }));
      }
      const { data } = await supabase.from("trades").select("id, price, size, side, pnl, executed_at, orders(outcome), markets(name)").in("wallet_id", ids).order("executed_at", { ascending: false }).limit(25);
      return (data ?? []).map((f) => ({
        id: f.id,
        price: f.price,
        size: f.size,
        side: f.side,
        outcome: f.orders?.outcome ?? null,
        pnl: f.pnl,
        executed_at: f.executed_at,
        market_name: f.markets?.name ?? "Paper fill"
      }));
    },
    refetchInterval: 5e3
  });
  useRealtimeInvalidate(isPaper ? "trades" : "external_fills", ["bot-fills-feed", mode], { pollMs: 5e3 });
  const rows = fills.data ?? [];
  return /* @__PURE__ */ jsx(
    PanelCard,
    {
      title: isPaper ? "Paper Recent Fills" : "Live Recent Fills",
      subtitle: `${rows.length} recent ${isPaper ? "paper" : "live"}`,
      right: /* @__PURE__ */ jsx(ModeBadge, { mode }),
      children: rows.length === 0 ? /* @__PURE__ */ jsx(EmptyRow, { label: `Waiting for ${isPaper ? "paper" : "live"} fills\u2026` }) : /* @__PURE__ */ jsx("div", { className: "space-y-0.5 max-h-72 overflow-auto font-mono text-[11px]", children: rows.map((f) => {
        const outcome = f.outcome;
        const isBuyYes = f.side === "BUY" && (outcome ?? "YES").toUpperCase() === "YES";
        const isShortLeg = f.side === "SELL" || f.side === "BUY" && (outcome ?? "").toUpperCase() === "NO";
        const label = f.side === "SELL" ? `SELL ${outcome ?? ""}`.trim() : `BUY ${outcome ?? "YES"}`;
        const name = f.market_name ?? "\u2014";
        return /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2 px-2 py-1 rounded hover:bg-accent/30", children: [
          /* @__PURE__ */ jsx("span", { className: "text-muted-foreground tabular-nums w-16", children: new Date(f.executed_at).toLocaleTimeString() }),
          /* @__PURE__ */ jsxs("span", { className: cn("inline-flex items-center gap-0.5 w-20", isShortLeg ? "text-destructive" : "text-success"), children: [
            isBuyYes ? /* @__PURE__ */ jsx(TrendingUp, { className: "h-3 w-3" }) : /* @__PURE__ */ jsx(TrendingDown, { className: "h-3 w-3" }),
            label
          ] }),
          /* @__PURE__ */ jsx("span", { className: "truncate flex-1 text-muted-foreground", children: name }),
          /* @__PURE__ */ jsxs("span", { className: "text-foreground", children: [
            Number(f.size).toFixed(2),
            " @ $",
            Number(f.price).toFixed(3)
          ] }),
          f.side === "SELL" && f.pnl != null && Number(f.pnl) !== 0 && /* @__PURE__ */ jsxs("span", { className: cn("font-mono text-[10px] font-semibold", Number(f.pnl) > 0 ? "text-success" : "text-destructive"), children: [
            Number(f.pnl) > 0 ? "+" : "",
            "$",
            Number(f.pnl).toFixed(3)
          ] })
        ] }, f.id);
      }) })
    }
  );
}
function EmptyRow({ label }) {
  return /* @__PURE__ */ jsx("div", { className: "flex items-center justify-center h-24 text-xs text-muted-foreground border border-dashed border-border rounded-md", children: label });
}
function TradingStatusBanner({
  mode,
  paperAutopilot,
  liveAutopilot
}) {
  if (mode === "paper") {
    const on2 = paperAutopilot.active;
    return /* @__PURE__ */ jsxs("div", { className: cn(
      "rounded-lg border px-4 py-3 text-sm",
      on2 ? "border-primary/40 bg-primary/5 text-foreground" : "border-border bg-card text-muted-foreground"
    ), children: [
      /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2", children: [
        /* @__PURE__ */ jsx("span", { className: cn("h-2 w-2 rounded-full", on2 ? "bg-primary animate-pulse" : "bg-muted-foreground/50") }),
        /* @__PURE__ */ jsx("strong", { className: "text-foreground", children: on2 ? "Paper simulation running" : "Paper simulation idle" }),
        /* @__PURE__ */ jsx("span", { className: "text-xs", children: on2 ? `Auto-ticking every ${paperAutopilot.intervalSec}s \xB7 ${paperAutopilot.paperWallets} paper wallet(s) \xB7 simulated against the real Polymarket book.` : "Press Start on a paper wallet to begin simulated quoting." })
      ] }),
      paperAutopilot.error && /* @__PURE__ */ jsxs("div", { className: "mt-1 text-xs text-destructive", children: [
        "Last tick error: ",
        paperAutopilot.error
      ] }),
      paperAutopilot.lastRun && /* @__PURE__ */ jsxs("div", { className: "mt-1 text-xs font-mono opacity-70", children: [
        "Last tick @ ",
        new Date(paperAutopilot.lastRun.at).toLocaleTimeString(),
        " \xB7 ",
        paperAutopilot.lastRun.fills,
        " fills"
      ] })
    ] });
  }
  const on = liveAutopilot.active;
  return /* @__PURE__ */ jsxs("div", { className: cn(
    "rounded-lg border px-4 py-3 text-sm",
    on ? "border-warning/50 bg-warning/5" : "border-border bg-card"
  ), children: [
    /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2", children: [
      /* @__PURE__ */ jsx("span", { className: cn("h-2 w-2 rounded-full", on ? "bg-warning animate-pulse" : "bg-muted-foreground/50") }),
      /* @__PURE__ */ jsx("strong", { className: "text-foreground", children: on ? "LIVE trading running \u2014 real on-chain orders being submitted" : "LIVE trading idle \u2014 no orders are being placed automatically" }),
      /* @__PURE__ */ jsx("span", { className: "text-xs text-muted-foreground", children: on ? `Auto-ticking every ${liveAutopilot.intervalSec}s \xB7 ${liveAutopilot.eligible}/${liveAutopilot.totalLive} live wallet(s) eligible.` : `${liveAutopilot.totalLive} live wallet(s), 0 currently eligible.` })
    ] }),
    liveAutopilot.error && /* @__PURE__ */ jsxs("div", { className: "mt-2 text-xs text-destructive leading-relaxed", children: [
      "Live tick: ",
      liveAutopilot.error
    ] }),
    liveAutopilot.blockers.length > 0 && /* @__PURE__ */ jsx("ul", { className: "mt-2 space-y-0.5 text-xs text-muted-foreground", children: liveAutopilot.blockers.slice(0, 6).map((b) => /* @__PURE__ */ jsxs("li", { className: "font-mono", children: [
      "\xB7 ",
      /* @__PURE__ */ jsx("span", { className: "text-foreground", children: b.label }),
      " \u2014 ",
      b.reason
    ] }, b.wallet_id)) }),
    liveAutopilot.lastRun && /* @__PURE__ */ jsxs("div", { className: "mt-2 text-xs font-mono opacity-70", children: [
      "Last live tick @ ",
      new Date(liveAutopilot.lastRun.at).toLocaleTimeString(),
      " \xB7 placed ",
      liveAutopilot.lastRun.placed,
      liveAutopilot.lastRun.errors.length > 0 && /* @__PURE__ */ jsxs("span", { className: "text-destructive", children: [
        " \xB7 ",
        liveAutopilot.lastRun.errors[0]
      ] })
    ] }),
    liveAutopilot.error && /* @__PURE__ */ jsxs("div", { className: "mt-1 text-xs text-destructive", children: [
      "Live tick error: ",
      liveAutopilot.error
    ] })
  ] });
}
export {
  Route
};
