import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useRef, useState } from "react";
import { ensureMyPaperWallets } from "@/lib/paper-trading.functions";
import { listMyWallets } from "@/lib/portfolio.functions";
import {
  Activity,
  BarChart3,
  Bot,
  Gift,
  History,
  Layers,
  LayoutGrid,
  ListOrdered,
  Octagon,
  Pause,
  Play,
  Radio,
  Square,
  TrendingDown,
  TrendingUp,
  Zap,
} from "lucide-react";
import {
  Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { toast } from "sonner";
import { ChartTip } from "@/components/page-chrome";
import { BotActivityFeed } from "@/components/bot-activity-feed";
import { AlwaysOnWorkerCard } from "@/components/always-on-worker-card";
import { LiveReadinessCard } from "@/components/live-readiness-card";
import { MoneyControlPanel } from "@/components/money-control-panel";
import { RewardsFarmingCard } from "@/components/rewards-farming-card";
import { PortfolioSummary } from "@/components/portfolio-summary";
import { WalletReconciliation } from "@/components/wallet-reconciliation";
import { PositionsByMarket } from "@/components/positions-by-market";
import { OpenOrdersPanel } from "@/components/open-orders-panel";
import { getMarketIntelligence } from "@/lib/market-intelligence.functions";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { usePaperAutopilot } from "@/hooks/use-paper-autopilot";
import { useLiveAutopilot } from "@/hooks/use-live-autopilot";
import { getPolymarketMarkets } from "@/lib/polymarket.functions";
import { listRewardsAudit } from "@/lib/reward-engine.functions";
import { cancelAllOrders, emergencyStop } from "@/lib/api.functions";
import {
  startLiveTradingEngines,
  stopLiveTradingEngines,
  startPaperTradingEngines,
  stopPaperTradingEngines,
} from "@/lib/live-trading.functions";
import { cn } from "@/lib/utils";
import { PAPER_TICK_INTERVAL_SEC } from "@/lib/tick-config";
import { ModeBadge, useTradingMode } from "@/hooks/use-trading-mode";
import { usePortfolio, fmtUsd } from "@/hooks/use-portfolio";

export const Route = createFileRoute("/_authenticated/")({
  head: () => ({
    meta: [
      { title: "Live Trading Dashboard — Polymarket Liquidity Suite" },
      { name: "description", content: "Live trading bot status, real pUSD balances, CLOB orders and kill switch." },
    ],
  }),
  // Mode is owned by the authenticated layout TradingModeProvider (app shell + top bar).
  // Do NOT nest another provider here — it desynced ModeToggle from the header balance.
  component: Overview,
});

function Overview() {
  const { mode, isPaper } = useTradingMode();
  const fetchWallets = useServerFn(listMyWallets);
  const wallets = useQuery({
    queryKey: ["wallets"],
    queryFn: async () => {
      const rows = await fetchWallets({ data: undefined });
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 8_000,
    placeholderData: (prev) => prev,
  });

  const fetchMarkets = useServerFn(getPolymarketMarkets);
  const markets = useQuery({
    queryKey: ["polymarket-markets-overview"],
    queryFn: () => fetchMarkets({ data: { limit: 48 } }),
    refetchInterval: 45_000,
    staleTime: 20_000,
    placeholderData: (prev) => prev,
  });

  // 24h fills source — paper mode reads trades; live mode reads external_fills
  const fills = useQuery({
    queryKey: ["dashboard-fills-24h", mode],
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 3600_000).toISOString();
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [];
      const { data: ws } = await supabase.from("wallets")
        .select("id").eq("user_id", auth.user.id).eq("paper_mode", isPaper);
      const ids = (ws ?? []).map((w) => w.id);
      if (!ids.length) return [];
      if (isPaper) {
        const { data } = await supabase
          .from("trades")
          .select("price, size, fee_usdc, side, executed_at, pnl")
          .in("wallet_id", ids)
          .gte("executed_at", since)
          .order("executed_at");
        return (data ?? []).map((t) => ({
          price: t.price, size: t.size, fee: t.fee_usdc, side: t.side, filled_at: t.executed_at, pnl: t.pnl,
        }));
      }
      const { data } = await supabase
        .from("external_fills")
        .select("price, size, fee, side, outcome, filled_at")
        .in("wallet_id", ids)
        .gte("filled_at", since)
        .order("filled_at");
      return data ?? [];
    },
    staleTime: 8_000,
    placeholderData: (prev) => prev,
  });

  useRealtimeInvalidate("wallets", ["wallets"]);
  useRealtimeInvalidate(isPaper ? "trades" : "external_fills", ["dashboard-fills-24h", mode]);

  // Portfolio is the single source of truth for every balance/PnL/equity number.
  const portfolio = usePortfolio(mode, { realtime: false });

  const modeWallets = useMemo(() => {
    const rows = wallets.data ?? [];
    return rows.filter((w) => (isPaper ? w.paper_mode : !w.paper_mode));
  }, [wallets.data, isPaper]);

  const fillsList = fills.data ?? [];

  // Pulse metrics — memoized so chart/grid re-renders stay cheap
  const pulse = useMemo(() => {
    let pnl24h = 0;
    let fees24h = 0;
    let vol24h = 0;
    let fillCount = 0;
    for (const f of fillsList) {
      const fee = Number((f as { fee?: number | null }).fee ?? 0);
      const pnl = Number((f as { pnl?: number | null }).pnl ?? 0);
      const notional = Number(f.price) * Number(f.size);
      fees24h += fee;
      pnl24h += pnl;
      vol24h += notional;
      fillCount += 1;
    }
    const marketRows = markets.data?.markets ?? [];
    const activeMarkets = marketRows.length;
    const totalVol = marketRows.reduce((a, m) => a + (Number(m.volume) || 0), 0);
    return {
      pnl24h,
      fees24h,
      vol24h,
      fillCount,
      activeMarkets,
      totalVol,
      bestTrade: portfolio.bestTrade,
      worstTrade: portfolio.worstTrade,
      winRate: portfolio.winRate,
      sellCount: portfolio.sellCount,
      volumeH24: portfolio.volume?.h24 ?? vol24h,
      volumeD7: portfolio.volume?.d7 ?? 0,
    };
  }, [fillsList, markets.data, portfolio.bestTrade, portfolio.worstTrade, portfolio.winRate, portfolio.sellCount, portfolio.volume]);

  const series = useMemo(() => bucketize(fillsList), [fillsList]);
  const cumSeries = useMemo(() => {
    let cum = 0;
    return series.map((s) => {
      cum = Math.round((cum + s.pnl) * 10000) / 10000;
      return { t: s.t, cumPnl: cum };
    });
  }, [series]);

  const pnl24h = pulse.pnl24h;
  const fees24h = pulse.fees24h;

  const [selectedWalletId, setSelectedWalletId] = useState<string | null>(null);
  // Reset wallet selection when switching modes so the picker doesn't keep a wallet of the other mode
  useEffect(() => { setSelectedWalletId(null); }, [mode]);
  const firstWalletId = modeWallets[0]?.id ?? null;
  const activeWalletId = selectedWalletId ?? firstWalletId;

  // Auto-seed starter paper wallets the first time a user lands here
  // without any paper wallets. Runs at most once per session.
  const seedPaper = useServerFn(ensureMyPaperWallets);
  const seededRef = useRef(false);
  const qc = useQueryClient();
  useEffect(() => {
    if (!wallets.data || seededRef.current) return;
    const hasPaper = wallets.data.some((w) => w.paper_mode);
    if (hasPaper) return;
    seededRef.current = true;
    seedPaper({})
      .then(() => qc.invalidateQueries({ queryKey: ["wallets"] }))
      .catch((e) => toast.error(`Could not create paper wallets: ${e?.message ?? e}`));
  }, [wallets.data, seedPaper, qc]);

  // Paper autopilot: when a paper wallet has engine_running=true, this hook
  // automatically ticks the paper trading engine so the Start Bot toggle
  // produces fills/PnL without any cron.
  const paperAutopilot = usePaperAutopilot({ intervalSec: 12 });
  // Live autopilot: only runs when at least one LIVE wallet has a private
  // key, balance >= $5, and engine_running=true. Submits REAL CLOB orders.
  const liveAutopilot = useLiveAutopilot({ intervalSec: 30, enabled: !isPaper });

  // Single command card: Dashboard + Bot merged
  return (
    <div className="space-y-2.5 sm:space-y-4 min-w-0 pb-6 overflow-x-hidden max-w-full">
      <BotCommandCard
        wallets={modeWallets}
        walletId={activeWalletId}
        onWalletChange={setSelectedWalletId}
        paperAutopilot={paperAutopilot}
        liveAutopilot={liveAutopilot}
        mode={mode}
        equity={portfolio.equity}
        cash={portfolio.cash}
        todayPnl={pnl24h}
      />

      {/* Backend keeps trading when the browser is closed */}
      <AlwaysOnWorkerCard />

      {/* Farming visibility — same KPIs for Paper and Live */}
      <RewardsFarmingCard />

      {!isPaper && <LiveReadinessCard compact />}

      <div className="grid gap-2.5 sm:gap-3 lg:grid-cols-2 items-start">
        <PortfolioSummary mode={mode} />
        <MoneyControlPanel />
      </div>

      <BotLiveGrid mode={mode} />

      {/* By market + Activity — taller pro desk panels */}
      <div className="grid gap-2.5 sm:gap-3 lg:grid-cols-2 items-stretch h-auto lg:h-[28rem]">
        <div className="min-w-0 h-[22rem] sm:h-[24rem] lg:h-full max-h-full flex overflow-hidden">
          <PositionsByMarket mode={mode} className="w-full h-full min-h-0 max-h-full" />
        </div>
        <div className="min-w-0 h-[22rem] sm:h-[24rem] lg:h-full max-h-full flex overflow-hidden">
          <BotActivityFeed mode={mode} className="w-full h-full min-h-0 max-h-full" />
        </div>
      </div>

      {/* Limit orders + hedges + traded volume — the operator's order desk */}
      <OpenOrdersPanel mode={mode} />

      <WalletReconciliation mode={mode} />
    </div>
  );
}

function SectionRail({ label, hint }: { label: string; hint?: string }) {
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground shrink-0 font-display">
        {label}
      </span>
      <div className="h-px flex-1 bg-gradient-to-r from-border to-transparent min-w-[1rem]" />
      {hint && (
        <span className="text-[10px] text-muted-foreground/80 shrink-0 hidden sm:inline font-body">
          {hint}
        </span>
      )}
    </div>
  );
}

function PulseCard({
  label,
  value,
  sub,
  icon: Icon,
  tone = "default",
}: {
  label: string;
  value: string;
  sub?: string;
  icon?: typeof Activity;
  tone?: "default" | "success" | "danger";
}) {
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-xl border bg-card/60 backdrop-blur-sm px-3 py-3 sm:px-3.5 sm:py-3.5",
        "border-border/50 transition-colors hover:border-border hover:bg-card/80",
        "min-h-[5.25rem] flex flex-col justify-between",
      )}
    >
      <div
        className={cn(
          "pointer-events-none absolute -right-4 -top-4 h-14 w-14 rounded-full blur-2xl opacity-50",
          tone === "success" && "bg-success/25",
          tone === "danger" && "bg-destructive/25",
          tone === "default" && "bg-primary/15",
        )}
      />
      <div className="relative flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
        {Icon && <Icon className="h-3 w-3 shrink-0 opacity-80" />}
        <span className="truncate">{label}</span>
      </div>
      <div
        className={cn(
          "relative mt-1.5 text-lg sm:text-xl font-num leading-none tracking-tight",
          tone === "success" && "text-success",
          tone === "danger" && "text-destructive",
          tone === "default" && "text-foreground",
        )}
      >
        {value}
      </div>
      {sub && (
        <div className="relative mt-1.5 text-[10px] text-muted-foreground leading-snug line-clamp-2">
          {sub}
        </div>
      )}
    </div>
  );
}

function RewardsSection({
  mode,
  ledgerRewards,
  paperAutopilot,
}: {
  mode: "paper" | "live";
  ledgerRewards: number;
  paperAutopilot: ReturnType<typeof usePaperAutopilot>;
}) {
  const isPaper = mode === "paper";
  const qc = useQueryClient();
  const fetchAudit = useServerFn(listRewardsAudit);
  const [walletId, setWalletId] = useState<string>("all");
  const [hours, setHours] = useState<string>("24");
  const [syncing, setSyncing] = useState(false);

  // Reset wallet filter when mode flips so we never keep a paper wallet on live
  useEffect(() => {
    setWalletId("all");
  }, [mode]);

  const since = useMemo(
    () => new Date(Date.now() - Number(hours) * 3600_000).toISOString(),
    [hours],
  );

  const audit = useQuery({
    queryKey: ["rewards-dashboard", mode, walletId, hours],
    queryFn: () =>
      fetchAudit({
        data: {
          wallet_id: walletId === "all" ? undefined : walletId,
          from: since,
          limit: 1000,
          paper_mode: isPaper,
        },
      }),
    refetchInterval: 30_000,
    staleTime: 10_000,
    placeholderData: (prev) => prev,
  });

  useRealtimeInvalidate("rewards", ["rewards-dashboard", mode, walletId, hours]);

  const ticks = audit.data?.ticks ?? [];
  const wallets = audit.data?.wallets ?? [];

  const series = useMemo(() => {
    const buckets = new Map<string, { t: string; reward: number; objective: number }>();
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
  const totalObjective = ticks.reduce((s, r) => s + Number(r.objective), 0);
  const lastTickAt = ticks[0]?.computed_at ?? null;
  const lastTickReward = ticks[0] ? Number(ticks[0].total) : null;

  const syncMarkets = async () => {
    setSyncing(true);
    try {
      const res = await fetch("/api/public/sync-rewards", { method: "GET" });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string | null;
        top?: Array<{ name?: string; rewards_daily_rate?: number }>;
      };
      if (!res.ok || body.ok === false) {
        throw new Error(body.error || `Sync failed (${res.status})`);
      }
      const topN = body.top?.length ?? 0;
      const topRate = body.top?.[0]?.rewards_daily_rate;
      toast.success(
        topN > 0
          ? `Reward markets synced · top rate ${Number(topRate ?? 0).toFixed(2)}/day · ${topN} listed`
          : "Reward markets synced",
      );
      void qc.invalidateQueries({ queryKey: ["rewards-dashboard"] });
      void qc.invalidateQueries({ queryKey: ["polymarket-markets-overview"] });
      void qc.invalidateQueries({ queryKey: ["portfolio", mode] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Sync failed");
    } finally {
      setSyncing(false);
    }
  };

  const refresh = () => {
    void audit.refetch();
    void qc.invalidateQueries({ queryKey: ["portfolio", mode] });
    toast.success(isPaper ? "Paper rewards refreshed" : "Live rewards refreshed");
  };

  return (
    <div className="space-y-3">
      <section
        className={cn(
          "relative isolate overflow-hidden rounded-2xl border shadow-xl",
          isPaper
            ? "border-primary/25 bg-gradient-to-br from-primary/[0.08] via-card/85 to-card/50"
            : "border-warning/30 bg-gradient-to-br from-warning/[0.08] via-card/85 to-card/50",
        )}
      >
        <div
          className={cn(
            "pointer-events-none absolute -top-16 -right-12 h-40 w-40 rounded-full blur-3xl opacity-40",
            isPaper ? "bg-primary/25" : "bg-warning/20",
          )}
        />

        <div className="relative p-3.5 sm:p-4 space-y-3">
          {/* Header */}
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2.5 min-w-0">
              <span
                className={cn(
                  "grid h-9 w-9 shrink-0 place-items-center rounded-xl ring-1",
                  isPaper
                    ? "bg-primary/15 text-primary ring-primary/30"
                    : "bg-warning/15 text-warning ring-warning/30",
                )}
              >
                <Gift className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="text-sm sm:text-base font-semibold tracking-tight">
                    Rewards
                  </h2>
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                  {isPaper
                    ? "Model LP score from paper maker quotes · real Polymarket books"
                    : "Reward ticks on live wallets · CLOB sampling markets"}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Select value={walletId} onValueChange={setWalletId}>
                <SelectTrigger className="h-8 w-[130px] sm:w-[150px] text-xs bg-background/40">
                  <SelectValue placeholder="Wallet" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    All {isPaper ? "paper" : "live"} wallets
                  </SelectItem>
                  {wallets.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={hours} onValueChange={setHours}>
                <SelectTrigger className="h-8 w-[96px] text-xs bg-background/40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">Last 1h</SelectItem>
                  <SelectItem value="6">Last 6h</SelectItem>
                  <SelectItem value="24">Last 24h</SelectItem>
                  <SelectItem value="168">Last 7d</SelectItem>
                </SelectContent>
              </Select>
              <button
                type="button"
                onClick={refresh}
                disabled={audit.isFetching}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border/60 bg-background/40 px-2.5 text-[11px] font-medium hover:bg-accent/40 disabled:opacity-50"
              >
                <Zap className={cn("h-3 w-3", audit.isFetching && "animate-spin")} />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => void syncMarkets()}
                disabled={syncing}
                className={cn(
                  "inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold disabled:opacity-50",
                  isPaper
                    ? "bg-primary/15 text-primary ring-1 ring-primary/30 hover:bg-primary/25"
                    : "bg-warning/15 text-warning ring-1 ring-warning/30 hover:bg-warning/25",
                )}
              >
                <Activity className={cn("h-3 w-3", syncing && "animate-spin")} />
                {syncing ? "Syncing…" : "Sync markets"}
              </button>
            </div>
          </div>

          {/* Real KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <RewardKpi
              label="Ledger rewards"
              value={fmtUsd(ledgerRewards)}
              sub={isPaper ? "wallets.rewards_usdc" : "live rewards bucket"}
              accent={isPaper ? "primary" : "warning"}
            />
            <RewardKpi
              label={`Σ score ${hours}h`}
              value={totalReward.toFixed(4)}
              sub={`${ticks.length} ticks`}
              accent="success"
            />
            <RewardKpi
              label="Σ objective"
              value={totalObjective.toFixed(4)}
              sub="engine objective"
            />
            <RewardKpi
              label="Last tick"
              value={
                lastTickReward != null
                  ? lastTickReward.toFixed(4)
                  : "—"
              }
              sub={
                lastTickAt
                  ? new Date(lastTickAt).toLocaleTimeString()
                  : isPaper
                    ? paperAutopilot.active
                      ? "bot running · waiting"
                      : "start paper bot"
                    : "start live bot"
              }
            />
          </div>

          {isPaper && paperAutopilot.lastRun && (
            <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-[11px] text-muted-foreground">
              Last paper tick{" "}
              <span className="font-num text-foreground">
                {new Date(paperAutopilot.lastRun.at).toLocaleTimeString()}
              </span>
              {" · "}
              <span className="font-num text-foreground">{paperAutopilot.lastRun.fills}</span> fills
              {" · "}
              <span className="font-num text-success">
                {paperAutopilot.lastRun.rewards}
              </span>{" "}
              reward events
            </div>
          )}

          {/* Chart */}
          <div className="h-44 sm:h-52 w-full min-w-0 overflow-hidden rounded-xl border border-border/40 bg-background/25 p-1">
            {series.length === 0 ? (
              <div className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
                {audit.isLoading
                  ? "Loading reward ticks…"
                  : isPaper
                    ? "No paper reward ticks yet — run the paper bot on reward markets, then Refresh."
                    : "No live reward ticks yet — run live engines on reward-enabled markets, then Refresh."}
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%" debounce={50}>
                <AreaChart data={series} margin={{ left: -10, right: 10, top: 10, bottom: 0 }}>
                  <defs>
                    <linearGradient id={`rw-dash-${mode}`} x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.55} />
                      <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="oklch(1 0 0 / 0.05)" vertical={false} />
                  <XAxis
                    dataKey="t"
                    tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }}
                    axisLine={false}
                    tickLine={false}
                    width={40}
                  />
                  <Tooltip content={<ChartTip />} />
                  <Area
                    type="monotone"
                    dataKey="reward"
                    name="Reward"
                    stroke="var(--chart-1)"
                    strokeWidth={2}
                    fill={`url(#rw-dash-${mode})`}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="objective"
                    name="Objective"
                    stroke="var(--chart-2)"
                    strokeWidth={2}
                    fill="none"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>

          {/* Recent ticks tape */}
          {ticks.length > 0 && (
            <div className="max-h-36 space-y-0.5 overflow-auto rounded-xl border border-border/40 bg-background/20 p-1">
              {ticks.slice(0, 12).map((t) => (
                <div
                  key={t.id}
                  className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] font-num hover:bg-background/40"
                >
                  <span className="w-16 shrink-0 text-[10px] text-muted-foreground tabular-nums">
                    {new Date(t.computed_at).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                    })}
                  </span>
                  <span className="truncate flex-1 text-muted-foreground min-w-0">
                    {t.wallet_label}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground truncate max-w-[7rem]">
                    {t.external_market_id ?? "—"}
                  </span>
                  <span className="shrink-0 font-num text-success">
                    {Number(t.total).toFixed(4)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Real tool links — mode-aware */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        <ToolLink
          to="/strategy"
          icon={<Activity className="h-3.5 w-3.5" />}
          label="Bot rules"
          sub={isPaper ? "Paper strategy" : "Live strategy"}
          primary={isPaper}
        />
        <ToolLink
          to="/reward-engine"
          icon={<Gift className="h-3.5 w-3.5" />}
          label="Reward engine"
          sub="Live score model"
        />
        <ToolLink
          to="/rewards"
          icon={<BarChart3 className="h-3.5 w-3.5" />}
          label="Full audit"
          sub={`${ticks.length} ticks here`}
        />
        <ToolLink
          to="/engine"
          icon={<LayoutGrid className="h-3.5 w-3.5" />}
          label="Engine"
          sub="Monitor ticks"
        />
        <ToolLink
          to="/wallets"
          icon={<Zap className="h-3.5 w-3.5" />}
          label="Wallets"
          sub={isPaper ? "Paper balances" : "Live keys"}
        />
        <ToolLink
          to="/diagnostics"
          icon={<TrendingUp className="h-3.5 w-3.5" />}
          label="Diagnostics"
          sub="Health & logs"
        />
      </div>
    </div>
  );
}

function RewardKpi({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: "primary" | "warning" | "success";
}) {
  return (
    <div className="rounded-xl border border-border/45 bg-background/35 px-2.5 py-2">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div
        className={cn(
          "mt-0.5 text-sm sm:text-base font-num leading-tight truncate",
          accent === "primary" && "text-primary",
          accent === "warning" && "text-warning",
          accent === "success" && "text-success",
          !accent && "text-foreground",
        )}
      >
        {value}
      </div>
      {sub && (
        <div className="mt-0.5 text-[9px] text-muted-foreground truncate font-body">{sub}</div>
      )}
    </div>
  );
}

function ToolLink({
  to,
  icon,
  label,
  sub,
  primary,
}: {
  to: "/strategy" | "/reward-engine" | "/rewards" | "/engine" | "/wallets" | "/diagnostics";
  icon: React.ReactNode;
  label: string;
  sub: string;
  primary?: boolean;
}) {
  return (
    <Link
      to={to}
      className={cn(
        "flex flex-col gap-0.5 rounded-xl border px-3 py-2.5 transition-colors",
        primary
          ? "border-primary/40 bg-primary/10 text-foreground hover:bg-primary/15 shadow-sm shadow-primary/10"
          : "border-border/60 bg-card/70 text-foreground hover:bg-accent/40",
      )}
    >
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
        {icon}
        {label}
      </span>
      <span className="text-[10px] text-muted-foreground">{sub}</span>
    </Link>
  );
}

// ─── Book & flow shells / charts ───────────────────────────────────────────

type Mode = "paper" | "live";

/** Only 3 card chrome tones */
type BookAccent = "primary" | "warning" | "slate";

function BookShell({
  title,
  subtitle,
  icon,
  right,
  children,
  className,
  accent = "slate",
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  accent?: BookAccent | string;
}) {
  const a: BookAccent =
    accent === "warning" || accent === "amber" || accent === "coral"
      ? "warning"
      : accent === "primary" || accent === "cyan" || accent === "blue" || accent === "mint" || accent === "violet"
        ? "primary"
        : "slate";

  const shell: Record<BookAccent, string> = {
    primary: "border-primary/25 bg-card/90",
    warning: "border-warning/30 bg-card/90",
    slate: "border-border/55 bg-card/90",
  };
  const iconWrap: Record<BookAccent, string> = {
    primary: "bg-primary/12 text-primary ring-primary/25",
    warning: "bg-warning/12 text-warning ring-warning/30",
    slate: "bg-muted/50 text-muted-foreground ring-border/40",
  };

  return (
    <section
      className={cn(
        "relative isolate z-0 overflow-hidden rounded-2xl border shadow-sm flex flex-col",
        shell[a],
        className,
      )}
    >
      <header className="relative z-[1] flex items-start justify-between gap-2 px-3 sm:px-3.5 pt-3 sm:pt-3.5 pb-1.5">
        <div className="min-w-0 flex items-start gap-2">
          {icon && (
            <span className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-lg ring-1", iconWrap[a])}>
              {icon}
            </span>
          )}
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight text-foreground leading-tight font-display">{title}</h2>
            {subtitle && (
              <p className="text-[10px] text-muted-foreground mt-0.5 leading-snug truncate">
                {subtitle}
              </p>
            )}
          </div>
        </div>
        {right && <div className="shrink-0">{right}</div>}
      </header>
      <div className="relative z-[1] min-h-0 px-3 sm:px-3.5 pb-3 sm:pb-3.5">{children}</div>
    </section>
  );
}

function VolumeFlowChart({
  mode,
  series,
  isPaper,
}: {
  mode: Mode;
  series: { t: string; notional: number; pnl: number; count: number }[];
  isPaper: boolean;
}) {
  const totalVol = series.reduce((a, s) => a + s.notional, 0);
  const totalFills = series.reduce((a, s) => a + s.count, 0);
  return (
    <BookShell
      className="min-w-0"
      title="Volume 24h"
      icon={<BarChart3 className="h-4 w-4" />}
      accent="primary"
      right={
        <span className="hidden sm:inline text-[10px] font-num text-muted-foreground tabular-nums">
          {fmtUsd(totalVol, { compact: true })} · {totalFills}f
        </span>
      }
    >
      <div className="h-40 sm:h-48 w-full min-w-0 overflow-hidden">
        <ResponsiveContainer width="100%" height="100%" debounce={50}>
          <AreaChart data={series} margin={{ left: -8, right: 8, top: 6, bottom: 0 }}>
            <defs>
              <linearGradient id="vol-grad" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.45} />
                <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="oklch(1 0 0 / 0.05)" vertical={false} />
            <XAxis
              dataKey="t"
              tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }}
              axisLine={false}
              tickLine={false}
              width={36}
            />
            <Tooltip content={<ChartTip />} />
            <Area
              type="monotone"
              dataKey="notional"
              name="Volume ($)"
              stroke="var(--chart-1)"
              strokeWidth={2}
              fill="url(#vol-grad)"
              isAnimationActive={false}
            />
            {isPaper && (
              <Area
                type="monotone"
                dataKey="pnl"
                name="PnL ($)"
                stroke="var(--chart-2)"
                strokeWidth={2}
                fill="none"
                strokeDasharray="5 3"
                isAnimationActive={false}
              />
            )}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </BookShell>
  );
}

function CumulativePnLChart({ series, pnl }: { series: { t: string; cumPnl: number }[]; pnl: number }) {
  return (
    <BookShell
      className="min-w-0 w-full"
      title="Cumulative realized PnL"
      subtitle={`Paper 24h · net ${pnl >= 0 ? "+" : ""}${fmtUsd(pnl)}`}
      icon={<TrendingUp className="h-4 w-4" />}
      right={
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-[10px] font-num ring-1",
            pnl >= 0
              ? "bg-success/12 text-success ring-success/30"
              : "bg-destructive/12 text-destructive ring-destructive/30",
          )}
        >
          {pnl >= 0 ? "+" : ""}
          {fmtUsd(pnl)}
        </span>
      }
    >
      <div className="h-32 sm:h-36 w-full min-w-0 overflow-hidden relative">
        <ResponsiveContainer width="100%" height="100%" debounce={50}>
          <AreaChart data={series} margin={{ left: -8, right: 8, top: 6, bottom: 0 }}>
            <defs>
              <linearGradient id="cum-pnl" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.4} />
                <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="oklch(1 0 0 / 0.05)" vertical={false} />
            <XAxis dataKey="t" tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }} axisLine={false} tickLine={false} width={36} />
            <ReferenceLine y={0} stroke="oklch(0.55 0.02 260)" strokeDasharray="4 3" />
            <Tooltip content={<ChartTip />} />
            <Area
              type="monotone"
              dataKey="cumPnl"
              name="Cum. PnL ($)"
              stroke="var(--chart-2)"
              strokeWidth={2}
              fill="url(#cum-pnl)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </BookShell>
  );
}

function bucketize(fills: { price: number | string; size: number | string; filled_at: string; pnl?: number | string | null }[]) {
  const buckets = new Map<string, { notional: number; count: number; pnl: number }>();
  const now = Date.now();
  for (let i = 23; i >= 0; i--) {
    const h = new Date(now - i * 3600_000).getUTCHours();
    buckets.set(`${String(h).padStart(2, "0")}:00`, { notional: 0, count: 0, pnl: 0 });
  }
  for (const f of fills) {
    const h = new Date(f.filled_at).getUTCHours();
    const k = `${String(h).padStart(2, "0")}:00`;
    const b = buckets.get(k); if (!b) continue;
    b.notional += Number(f.price) * Number(f.size);
    b.pnl += Number(f.pnl ?? 0);
    b.count += 1;
  }
  return Array.from(buckets.entries()).map(([t, v]) => ({
    t,
    notional: Math.round(v.notional * 100) / 100,
    pnl: Math.round(v.pnl * 10000) / 10000,
    count: v.count,
  }));
}

// ------------- Bot widgets -------------

function BotCommandCard({
  wallets,
  walletId,
  onWalletChange,
  paperAutopilot,
  liveAutopilot,
  mode,
  equity,
  cash,
  todayPnl,
}: {
  wallets: { id: string; label: string }[];
  walletId: string | null;
  onWalletChange: (id: string) => void;
  paperAutopilot: ReturnType<typeof usePaperAutopilot>;
  liveAutopilot: ReturnType<typeof useLiveAutopilot>;
  mode: "paper" | "live";
  equity: number;
  cash: number;
  todayPnl: number;
}) {
  const qc = useQueryClient();
  const stop = useServerFn(emergencyStop);
  const cancelAll = useServerFn(cancelAllOrders);
  const startLive = useServerFn(startLiveTradingEngines);
  const stopLive = useServerFn(stopLiveTradingEngines);
  const startPaper = useServerFn(startPaperTradingEngines);
  const stopPaper = useServerFn(stopPaperTradingEngines);

  const status = useQuery({
    queryKey: ["bot-status", mode],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) throw new Error("Not signed in");
      const { data: w } = await supabase
        .from("wallets")
        .select("id")
        .eq("user_id", auth.user.id)
        .eq("paper_mode", mode === "paper");
      const ids = (w ?? []).map((x) => x.id);
      if (ids.length === 0) {
        return {
          running: 0,
          total: 0,
          lastTick: null as string | null,
          perWallet: {} as Record<string, boolean>,
        };
      }
      const { data: settings } = await supabase
        .from("strategy_settings")
        .select("wallet_id,engine_running,updated_at")
        .in("wallet_id", ids);
      const running = (settings ?? []).filter((s) => s.engine_running).length;
      const [{ data: lastTrade }, { data: lastOrder }] = await Promise.all([
        supabase
          .from("trades")
          .select("executed_at")
          .in("wallet_id", ids)
          .order("executed_at", { ascending: false })
          .limit(1),
        supabase
          .from("orders")
          .select("updated_at")
          .in("wallet_id", ids)
          .order("updated_at", { ascending: false })
          .limit(1),
      ]);
      const candidates = [
        lastTrade?.[0]?.executed_at,
        lastOrder?.[0]?.updated_at,
        ...(settings ?? []).map((s) => s.updated_at),
      ].filter(Boolean) as string[];
      const lastTick = candidates.sort().slice(-1)[0] ?? null;
      const perWallet = Object.fromEntries(
        (settings ?? []).map((s) => [s.wallet_id, !!s.engine_running]),
      );
      return { running, total: ids.length, lastTick, perWallet };
    },
    refetchInterval: 5000,
    staleTime: 3_000,
    placeholderData: (prev) => prev,
  });
  useRealtimeInvalidate("strategy_settings", ["bot-status", mode], { pollMs: 5000 });
  useRealtimeInvalidate("wallets", ["bot-status", mode], { pollMs: 5000 });

  const toggleEngine = useMutation({
    mutationFn: async (next: boolean) => {
      // Live: server start/stop (stop also cancels resting CLOB orders)
      if (mode === "live") {
        if (next) {
          const r = await startLive({ data: {} });
          return { next: true as const, started: r.started, cancelled: 0 };
        }
        const r = await stopLive({ data: {} });
        return {
          next: false as const,
          started: 0,
          cancelled: r.cancelled ?? 0,
        };
      }
      // Paper: server start/stop (stop cancels resting paper orders — no money left open)
      if (next) {
        const r = await startPaper({ data: {} });
        return { next: true as const, started: r.started, cancelled: 0 };
      }
      const r = await stopPaper({ data: {} });
      return {
        next: false as const,
        started: 0,
        cancelled: r.cancelled ?? 0,
      };
    },
    onMutate: async (next) => {
      // Optimistic: flip autopilot status so ticks stop/start immediately
      if (mode === "paper") {
        await qc.cancelQueries({ queryKey: ["paper-autopilot-status"] });
        qc.setQueryData(["paper-autopilot-status"], (old: { active?: boolean; walletCount?: number } | undefined) => ({
          active: next,
          walletCount: old?.walletCount ?? wallets.length,
        }));
      }
      if (mode === "live") {
        await qc.cancelQueries({ queryKey: ["live-autopilot-status"] });
        // Optimistic: stop ticks immediately; start lets preflight catch up
        if (!next) {
          qc.setQueryData(["live-autopilot-status"], (old: { eligible?: number; total?: number; blockers?: unknown[] } | undefined) => ({
            eligible: 0,
            total: old?.total ?? wallets.length,
            blockers: old?.blockers ?? [],
          }));
        }
      }
    },
    onSuccess: (res) => {
      if (res.next) {
        toast.success(
          mode === "paper"
            ? `Paper bot started (${res.started})`
            : `Live bot started (${res.started})`,
        );
      } else {
        toast.success(
          mode === "paper"
            ? `Paper bot stopped · ${res.cancelled} orders cancelled`
            : `Live bot stopped · ${res.cancelled} orders cancelled`,
        );
      }
      void qc.invalidateQueries({
        predicate: (q) => {
          const k = q.queryKey[0];
          return (
            k === "bot-status" ||
            k === "paper-autopilot-status" ||
            k === "live-autopilot-status" ||
            k === "live-trading-readiness" ||
            k === "bot-preflight" ||
            k === "orders-active" ||
            k === "wallets" ||
            k === "portfolio"
          );
        },
      });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const stopMut = useMutation({
    mutationFn: () => stop(),
    onSuccess: (r: { cancelled?: number; error?: string; partial?: boolean }) => {
      if (r?.partial && r.error) {
        toast.warning(`Kill switch · ${r.cancelled ?? 0} cancelled · ${r.error}`);
      } else {
        toast.success(`Kill switch · ${r?.cancelled ?? 0} cancelled · engines off`);
      }
      void qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const cancelMut = useMutation({
    mutationFn: () => cancelAll({ data: {} }),
    onSuccess: (r: { cancelled?: number }) => {
      toast.success(`Cancelled ${r?.cancelled ?? 0} open orders`);
      void qc.invalidateQueries({
        predicate: (q) => {
          const k = q.queryKey[0];
          return k === "orders-active" || k === "bot-status" || k === "portfolio";
        },
      });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const s = status.data;
  const running = (s?.running ?? 0) > 0;
  const selectedRunning = walletId ? !!s?.perWallet?.[walletId] : false;
  const isPaper = mode === "paper";
  const statusLabel = running ? "Running" : "Stopped";
  const walletCountLabel = `${s?.running ?? 0}/${s?.total ?? 0}`;
  const autoOn = isPaper ? paperAutopilot.active : liveAutopilot.active;
  const autoError = isPaper ? paperAutopilot.error : liveAutopilot.error;
  const lastRunLabel = isPaper
    ? paperAutopilot.lastRun
      ? `${new Date(paperAutopilot.lastRun.at).toLocaleTimeString()} · ${paperAutopilot.lastRun.fills}f · ${paperAutopilot.lastRun.rewards}r`
      : null
    : liveAutopilot.lastRun
      ? `${new Date(liveAutopilot.lastRun.at).toLocaleTimeString()} · ${liveAutopilot.lastRun.placed} placed`
      : null;

  const todayUp = todayPnl >= 0;

  return (
    <section
      className={cn(
        "relative overflow-hidden rounded-2xl border shadow-sm transition-all duration-500",
        running
          ? "border-success/50 bg-card/90 shadow-success/20 ring-1 ring-success/30 shadow-lg"
          : "border-destructive/45 bg-card/90 shadow-destructive/15 ring-1 ring-destructive/25",
      )}
    >
      {/* Status edge glow */}
      <div
        className={cn(
          "pointer-events-none absolute inset-x-6 sm:inset-x-8 top-0 h-px bg-gradient-to-r from-transparent to-transparent",
          running ? "via-success/90" : "via-destructive/80",
        )}
      />
      {running && (
        <div className="pointer-events-none absolute -right-10 -top-12 h-36 w-36 rounded-full bg-success/20 blur-3xl animate-pulse" />
      )}
      {!running && (
        <div className="pointer-events-none absolute -right-10 -top-12 h-36 w-36 rounded-full bg-destructive/15 blur-3xl" />
      )}
      <div className="relative p-3 sm:p-4 space-y-3">
        {/* Row 1: title + action menu */}
        <div className="flex flex-col gap-2.5 sm:gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <span
              className={cn(
                "relative grid h-10 w-10 sm:h-11 sm:w-11 shrink-0 place-items-center rounded-xl sm:rounded-2xl ring-1 transition-all duration-300",
                running
                  ? "bg-success/20 text-success ring-success/50 shadow-md shadow-success/40"
                  : "bg-destructive/15 text-destructive ring-destructive/40 shadow-sm shadow-destructive/20",
              )}
            >
              {running && (
                <span className="pointer-events-none absolute inset-0 rounded-xl sm:rounded-2xl bg-success/30 animate-ping opacity-40" />
              )}
              <Bot className="relative h-5 w-5" strokeWidth={2} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <h1 className="text-base sm:text-lg font-semibold tracking-tight font-display">
                  Dashboard
                </h1>
                <span className="text-muted-foreground/50 hidden sm:inline">·</span>
                <span className="text-sm font-semibold font-display text-muted-foreground hidden sm:inline">
                  Bot
                </span>
                <ModeBadge mode={mode} showHeader />
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ring-1 transition-all",
                    running
                      ? "bg-success/20 text-success ring-success/45 shadow-sm shadow-success/30"
                      : "bg-destructive/15 text-destructive ring-destructive/40 shadow-sm shadow-destructive/20",
                  )}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      running
                        ? "bg-success animate-pulse shadow-[0_0_8px_2px] shadow-success/80"
                        : "bg-destructive",
                    )}
                  />
                  {statusLabel}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground font-body truncate">
                {running
                  ? autoOn
                    ? isPaper
                      ? `Engine every ${PAPER_TICK_INTERVAL_SEC}s (server) · ${walletCountLabel} engines`
                      : `Autopilot ${liveAutopilot.intervalSec}s · ${liveAutopilot.eligible}/${liveAutopilot.totalLive} ready`
                    : `Engine on · ${walletCountLabel} wallets`
                  : "Bot stopped — press Start to run"}
                {lastRunLabel ? ` · last ${lastRunLabel}` : ""}
              </p>
            </div>
          </div>

          {wallets.length > 1 && (
            <Select value={walletId ?? undefined} onValueChange={onWalletChange}>
              <SelectTrigger
                className={cn(
                  "h-10 w-full sm:w-[200px] rounded-xl text-xs font-medium border bg-background/50 shadow-sm",
                  isPaper
                    ? "border-primary/25 focus:ring-primary/25"
                    : "border-warning/30 focus:ring-warning/30",
                )}
              >
                <SelectValue placeholder="Wallet" />
              </SelectTrigger>
              <SelectContent>
                {wallets.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {/* Bot control cards — Start/Pause · Cancel · Kill */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-2.5">
          <BotActionCard
            tone={selectedRunning ? "running" : "stopped"}
            icon={
              toggleEngine.isPending ? (
                <Radio className="h-4 w-4 animate-spin" />
              ) : selectedRunning ? (
                <Pause className="h-4 w-4" />
              ) : (
                <Play className="h-4 w-4" />
              )
            }
            title={selectedRunning ? "Bot running" : "Bot stopped"}
            subtitle={
              selectedRunning
                ? isPaper
                  ? "Tap to pause · paper engines on"
                  : "Tap to pause · live engines on"
                : isPaper
                  ? "Tap Start · paper autopilot"
                  : "Tap Start · live engines"
            }
            badge={selectedRunning ? "RUNNING" : "STOPPED"}
            disabled={!walletId || toggleEngine.isPending}
            busy={toggleEngine.isPending}
            onClick={() => toggleEngine.mutate(!selectedRunning)}
          />
          <BotActionCard
            tone="cancel"
            icon={<Square className="h-4 w-4" />}
            title="Cancel orders"
            subtitle="Pull open / resting orders only"
            badge="Safe"
            disabled={cancelMut.isPending}
            busy={cancelMut.isPending}
            onClick={() => cancelMut.mutate()}
          />
          <BotActionCard
            tone="kill"
            icon={<Octagon className="h-4 w-4" />}
            title="Kill switch"
            subtitle="Pause all bots + cancel everything"
            badge="EMERGENCY"
            disabled={stopMut.isPending}
            busy={stopMut.isPending}
            onClick={() => {
              if (confirm("Kill switch: pause all bots and cancel open orders?")) {
                stopMut.mutate();
              }
            }}
          />
        </div>

        {/* Row 2: KPI strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2">
          <CmdKpi
            label="Equity"
            value={fmtUsd(equity)}
            sub="cash + positions"
            hue={isPaper ? "primary" : "warning"}
          />
          <CmdKpi
            label="Free cash"
            value={fmtUsd(cash)}
            sub="spendable pUSD"
            hue="slate"
          />
          <CmdKpi
            label="Today"
            value={`${todayUp ? "+" : ""}${fmtUsd(todayPnl)}`}
            hue={todayUp ? "success" : "danger"}
          />
          <CmdKpi
            label="Auto"
            value={running || autoOn ? "ON" : "OFF"}
            sub={
              running || autoOn
                ? isPaper
                  ? `${paperAutopilot.intervalSec}s`
                  : `${liveAutopilot.eligible}/${liveAutopilot.totalLive}`
                : "stopped"
            }
            hue={running || autoOn ? "success" : "danger"}
          />
        </div>

        {autoError && (
          <div className="rounded-xl border border-destructive/25 bg-destructive/8 px-3 py-2 text-[11px] text-destructive leading-snug">
            {autoError}
          </div>
        )}
        {!isPaper && liveAutopilot.blockers.length > 0 && (
          <div className="rounded-xl border border-warning/25 bg-warning/8 px-3 py-2 space-y-0.5">
            {liveAutopilot.blockers.slice(0, 2).map((b) => (
              <p key={b.wallet_id} className="text-[10px] text-muted-foreground truncate">
                <span className="font-semibold text-warning">{b.label}</span> — {b.reason}
              </p>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function BotActionCard({
  tone,
  icon,
  title,
  subtitle,
  badge,
  disabled,
  busy,
  onClick,
}: {
  tone: "running" | "stopped" | "start-paper" | "start-live" | "pause" | "cancel" | "kill";
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  badge?: string;
  disabled?: boolean;
  busy?: boolean;
  onClick: () => void;
}) {
  const styles = {
    /** Bot is ON — green glow so status is obvious */
    running: {
      shell:
        "border-success/55 bg-gradient-to-br from-success/25 via-success/[0.08] to-card/80 hover:border-success/70 shadow-md shadow-success/25 ring-1 ring-success/30",
      glow: "bg-success/50",
      icon: "bg-success/25 text-success ring-success/50 shadow-success/40 shadow-md",
      badge: "bg-success/20 text-success ring-success/45 shadow-sm shadow-success/30",
      line: "from-success/80 via-success/40 to-transparent",
      pulse: true,
    },
    /** Bot is OFF — red so stopped is easy to find */
    stopped: {
      shell:
        "border-destructive/55 bg-gradient-to-br from-destructive/20 via-destructive/[0.08] to-card/80 hover:border-destructive/70 shadow-md shadow-destructive/20 ring-1 ring-destructive/30",
      glow: "bg-destructive/40",
      icon: "bg-destructive/20 text-destructive ring-destructive/45 shadow-destructive/25",
      badge: "bg-destructive/15 text-destructive ring-destructive/40",
      line: "from-destructive/70 via-destructive/30 to-transparent",
      pulse: false,
    },
    "start-paper": {
      shell:
        "border-primary/35 bg-gradient-to-br from-primary/[0.14] via-card/90 to-card/80 hover:border-primary/50 hover:shadow-primary/15",
      glow: "bg-primary/35",
      icon: "bg-primary/20 text-primary ring-primary/35 shadow-primary/20",
      badge: "bg-primary/15 text-primary ring-primary/30",
      line: "from-primary/50 via-primary/20 to-transparent",
      pulse: false,
    },
    "start-live": {
      shell:
        "border-warning/40 bg-gradient-to-br from-warning/[0.14] via-card/90 to-card/80 hover:border-warning/55 hover:shadow-warning/15",
      glow: "bg-warning/30",
      icon: "bg-warning/20 text-warning ring-warning/35 shadow-warning/20",
      badge: "bg-warning/15 text-warning ring-warning/30",
      line: "from-warning/50 via-warning/20 to-transparent",
      pulse: false,
    },
    pause: {
      shell:
        "border-border/60 bg-gradient-to-br from-muted/50 via-card/90 to-card/80 hover:border-border hover:shadow-sm",
      glow: "bg-muted-foreground/15",
      icon: "bg-muted/70 text-muted-foreground ring-border/50",
      badge: "bg-muted/60 text-muted-foreground ring-border/50",
      line: "from-border via-border/40 to-transparent",
      pulse: false,
    },
    cancel: {
      shell:
        "border-warning/30 bg-gradient-to-br from-warning/[0.10] via-card/90 to-card/80 hover:border-warning/45 hover:shadow-warning/10",
      glow: "bg-warning/25",
      icon: "bg-warning/15 text-warning ring-warning/30 shadow-warning/15",
      badge: "bg-warning/12 text-warning ring-warning/25",
      line: "from-warning/40 via-warning/15 to-transparent",
      pulse: false,
    },
    kill: {
      shell:
        "border-destructive/35 bg-gradient-to-br from-destructive/[0.12] via-card/90 to-card/80 hover:border-destructive/50 hover:shadow-destructive/15",
      glow: "bg-destructive/30",
      icon: "bg-destructive/15 text-destructive ring-destructive/35 shadow-destructive/20",
      badge: "bg-destructive/12 text-destructive ring-destructive/30",
      line: "from-destructive/50 via-destructive/20 to-transparent",
      pulse: false,
    },
  }[tone];

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "group relative overflow-hidden rounded-2xl border p-3 sm:p-3.5 text-left shadow-sm transition-all duration-300",
        "disabled:opacity-50 disabled:pointer-events-none",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
        styles.shell,
      )}
    >
      <div
        className={cn(
          "pointer-events-none absolute -right-4 -top-6 h-24 w-24 rounded-full blur-2xl transition-opacity",
          styles.glow,
          styles.pulse ? "opacity-70 animate-pulse" : "opacity-45 group-hover:opacity-65",
        )}
      />
      <div
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r to-transparent",
          styles.line,
        )}
      />
      <div className="relative flex items-start gap-3">
        <span
          className={cn(
            "relative grid h-10 w-10 shrink-0 place-items-center rounded-xl ring-1 shadow-sm",
            styles.icon,
          )}
        >
          {styles.pulse && (
            <span className="pointer-events-none absolute inset-0 rounded-xl bg-success/25 animate-ping opacity-50" />
          )}
          <span className="relative">{icon}</span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold font-display tracking-tight truncate">
              {title}
            </div>
            {badge && (
              <span
                className={cn(
                  "shrink-0 inline-flex h-5 items-center rounded-full px-1.5 text-[9px] font-bold uppercase tracking-wider ring-1",
                  styles.badge,
                )}
              >
                {busy ? "…" : badge}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground leading-snug line-clamp-2">
            {subtitle}
          </p>
        </div>
      </div>
    </button>
  );
}

function CmdKpi({
  label,
  value,
  sub,
  hue,
}: {
  label: string;
  value: string;
  sub?: string;
  hue: "primary" | "warning" | "success" | "danger" | "slate";
}) {
  const wrap: Record<typeof hue, string> = {
    primary: "border-primary/20 bg-background/40",
    warning: "border-warning/25 bg-background/40",
    success: "border-success/20 bg-background/40",
    danger: "border-destructive/20 bg-background/40",
    slate: "border-border/50 bg-background/40",
  };
  const val: Record<typeof hue, string> = {
    primary: "text-primary",
    warning: "text-warning",
    success: "text-success",
    danger: "text-destructive",
    slate: "text-foreground",
  };
  return (
    <div className={cn("rounded-xl border px-3 py-2.5 min-w-0", wrap[hue])}>
      <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div className={cn("mt-0.5 text-base sm:text-lg font-num tabular-nums font-semibold truncate", val[hue])}>
        {value}
      </div>
      {sub ? (
        <div className="mt-0.5 text-[9px] text-muted-foreground font-body truncate">{sub}</div>
      ) : null}
    </div>
  );
}

function BotLiveGrid({ mode }: { mode: Mode }) {
  return (
    <div className="grid gap-3 sm:gap-4 grid-cols-1 lg:grid-cols-3 items-stretch">
      <PositionsPanel mode={mode} />
      <OrdersPanel mode={mode} />
      <FillsFeedPanel mode={mode} />
    </div>
  );
}

/** Resolve the wallet ids belonging to the current mode for the signed-in user. */
async function fetchModeWalletIds(isPaper: boolean): Promise<string[]> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return [];
  const { data } = await supabase
    .from("wallets")
    .select("id")
    .eq("user_id", auth.user.id)
    .eq("paper_mode", isPaper);
  return (data ?? []).map((w) => w.id);
}

function heldLabel(heldMs: number): string {
  if (!heldMs) return "—";
  if (heldMs < 60_000) return `${Math.floor(heldMs / 1000)}s`;
  if (heldMs < 3_600_000) return `${Math.floor(heldMs / 60_000)}m`;
  if (heldMs < 86_400_000) return `${Math.floor(heldMs / 3_600_000)}h ${Math.floor((heldMs % 3_600_000) / 60_000)}m`;
  return `${Math.floor(heldMs / 86_400_000)}d ${Math.floor((heldMs % 86_400_000) / 3_600_000)}h`;
}

function PositionsPanel({ mode }: { mode: Mode }) {
  const isPaper = mode === "paper";
  const portfolio = usePortfolio(mode, { realtime: false });
  const rows = portfolio.positions;
  const unrealSum = rows.reduce((a, p) => a + Number(p.unrealized ?? 0), 0);

  // No positions → show the LIVE RESEARCH: the best markets to farm right now,
  // from the same scanner as the Market Intelligence page (real pools, real
  // books, official reward math, vetoes active). Re-ranks as markets change.
  const research = useQuery({
    queryKey: ["best-farm-markets"],
    queryFn: () => getMarketIntelligence({ data: { intervalSec: 30 } }),
    enabled: rows.length === 0,
    refetchInterval: 30_000,
  });
  const bestMarkets = (research.data?.ranked ?? [])
    .filter((m) => m.recommendation !== "AVOID")
    .slice(0, 5);

  return (
    <BookShell
      title="Positions"
      subtitle={`${rows.length} · ${fmtUsd(portfolio.marketValue)}`}
      icon={<Layers className="h-4 w-4" />}
      accent="primary"
    >
      {rows.length > 0 && (
        <div className="mb-2 flex items-center justify-between gap-2 text-[10px]">
          <span className="text-muted-foreground uppercase tracking-wider font-semibold">uPnL</span>
          <span
            className={cn(
              "font-num",
              unrealSum >= 0 ? "text-success" : "text-destructive",
            )}
          >
            {unrealSum >= 0 ? "+" : ""}
            {fmtUsd(unrealSum)}
          </span>
        </div>
      )}
      {rows.length === 0 ? (
        <div className="space-y-1.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            Best markets to farm — live research
          </p>
          {bestMarkets.length === 0 ? (
            <p className="py-3 text-center text-[11px] text-muted-foreground">
              {research.isLoading
                ? "Analyzing every reward market…"
                : "No market passes the quality gate right now."}
            </p>
          ) : (
            bestMarkets.map((m, i) => (
              <div
                key={m.marketId}
                className="rounded-lg border border-border/40 bg-card/60 px-2 py-1.5"
                title={m.recommendationReason}
              >
                <p className="truncate text-[11px] font-medium">
                  <span className="mr-1 text-muted-foreground">#{i + 1}</span>
                  {m.question}
                </p>
                <div className="mt-0.5 flex flex-wrap gap-x-2.5 text-[10px] text-muted-foreground font-num tabular-nums">
                  <span>Q {m.marketQualityScore}</span>
                  <span className="text-foreground font-semibold">
                    ${m.detail.reward.estDailyUsd.toFixed(2)}/day
                  </span>
                  <span>pool ${m.detail.poolUsdPerDay.toFixed(0)}</span>
                  <span>risk {m.riskScore}</span>
                  <span
                    className={
                      m.recommendation === "TRADE" ? "text-success" : "text-warning"
                    }
                  >
                    {m.recommendation}
                  </span>
                </div>
              </div>
            ))
          )}
          <p className="text-[9px] text-muted-foreground/60">
            Quoted delta-neutral (equal YES+NO) automatically once engines run.
          </p>
        </div>
      ) : (
        <div className="max-h-72 space-y-2 overflow-auto pr-0.5">
          {rows.map((p) => {
            const up = p.unrealized >= 0;
            return (
              <div
                key={p.id}
                className={cn(
                  "rounded-xl border px-2.5 py-2 text-xs transition-colors",
                  "border-border/50 bg-background/30 hover:bg-background/50",
                  up ? "hover:border-success/30" : "hover:border-destructive/30",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground leading-snug">{p.marketName}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <span
                        className={cn(
                          "rounded-md px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider",
                          (p.outcome || p.side || "").toUpperCase().includes("NO") || p.side === "SELL"
                            ? "bg-destructive/12 text-destructive"
                            : "bg-success/12 text-success",
                        )}
                      >
                        {p.outcome || p.side}
                      </span>
                      <span className="rounded-md bg-muted/70 px-1.5 py-0.5 text-[9px] font-num text-muted-foreground">
                        {heldLabel(p.heldMs)}
                      </span>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-num ring-1",
                      up
                        ? "bg-success/12 text-success ring-success/25"
                        : "bg-destructive/12 text-destructive ring-destructive/25",
                    )}
                  >
                    {up ? "+" : ""}
                    {p.roi.toFixed(1)}%
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1.5 font-num text-[10px]">
                  <Metric k="Qty" v={p.quantity.toFixed(2)} />
                  <Metric k="Entry" v={`$${p.entryPrice.toFixed(3)}`} />
                  <Metric k="Mark" v={`$${p.currentPrice.toFixed(3)}`} />
                  <Metric k="Cost" v={fmtUsd(p.invested)} />
                  <Metric k="Value" v={fmtUsd(p.marketValue)} />
                  <Metric
                    k="uPnL"
                    v={`${up ? "+" : ""}${fmtUsd(p.unrealized)}`}
                    cls={up ? "text-success" : "text-destructive"}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </BookShell>
  );
}

function Metric({ k, v, cls }: { k: string; v: string; cls?: string }) {
  return (
    <div className="flex flex-col min-w-0">
      <span className="text-[9px] uppercase tracking-wider text-muted-foreground/70">{k}</span>
      <span className={cn("text-foreground tabular-nums truncate", cls)}>{v}</span>
    </div>
  );
}

function OrdersPanel({ mode }: { mode: Mode }) {
  const isPaper = mode === "paper";
  const orders = useQuery({
    queryKey: ["orders-active", mode],
    queryFn: async () => {
      const ids = await fetchModeWalletIds(isPaper);
      if (!ids.length) return [];
      // Paper market tickets fill immediately → status Filled. Include Filled so
      // successful buys appear here (open-only made paper trades look missing).
      const statuses = isPaper
        ? (["Pending", "Open", "PartiallyFilled", "Filled", "Cancelled"] as const)
        : (["Pending", "Open", "PartiallyFilled"] as const);
      const { data } = await supabase
        .from("orders")
        .select("id, side, price, size, filled, status, outcome, created_at, paper, markets(name)")
        .in("wallet_id", ids)
        .in("status", statuses)
        .order("created_at", { ascending: false })
        .limit(isPaper ? 30 : 20);
      return data ?? [];
    },
    refetchInterval: 5_000,
    staleTime: 3_000,
    placeholderData: (prev) => prev,
  });
  useRealtimeInvalidate("orders", ["orders-active", mode]);
  const rows = orders.data ?? [];
  const openCount = rows.filter((o) =>
    ["Pending", "Open", "PartiallyFilled"].includes(String(o.status)),
  ).length;

  return (
    <BookShell
      title="Orders"
      subtitle={
        isPaper
          ? `${openCount} open · ${rows.length} recent`
          : `${rows.length} open`
      }
      icon={<ListOrdered className="h-4 w-4" />}
      accent="slate"
    >
      {rows.length === 0 ? (
        <EmptyRow label={isPaper ? "No paper orders yet — buy on Markets" : "No orders"} />
      ) : (
        <div className="space-y-1.5 max-h-72 overflow-auto pr-0.5">
          {rows.map((o) => {
            const size = Number(o.size) || 0;
            const filled = Number(o.filled ?? 0) || 0;
            const pct = size > 0 ? Math.min(100, (filled / size) * 100) : 0;
            const isBuy = o.side === "BUY";
            return (
              <div
                key={o.id}
                className="rounded-xl border border-border/50 bg-background/30 px-2.5 py-2 text-xs transition-colors hover:bg-background/50"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground leading-snug">
                      {(o.markets as { name?: string } | null)?.name ?? "—"}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1 font-num text-[10px]">
                      <span
                        className={cn(
                          "rounded-md px-1.5 py-0.5 text-[9px] font-bold uppercase",
                          isBuy ? "bg-success/12 text-success" : "bg-destructive/12 text-destructive",
                        )}
                      >
                        {o.side}
                      </span>
                      {o.outcome && (
                        <span
                          className={cn(
                            "rounded-md px-1.5 py-0.5 text-[9px] font-bold uppercase",
                            String(o.outcome).toUpperCase() === "NO"
                              ? "bg-destructive/12 text-destructive"
                              : "bg-success/12 text-success",
                          )}
                        >
                          {o.outcome}
                        </span>
                      )}
                      <span className="text-muted-foreground">
                        {filled.toFixed(2)}/{size.toFixed(2)} @ ${Number(o.price).toFixed(3)}
                      </span>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider ring-1",
                      o.status === "PartiallyFilled"
                        ? "bg-warning/12 text-warning ring-warning/25"
                        : o.status === "Pending"
                          ? "bg-muted text-muted-foreground ring-border"
                          : "bg-primary/12 text-primary ring-primary/25",
                    )}
                  >
                    {o.status === "PartiallyFilled" ? "Partial" : o.status}
                  </span>
                </div>
                {size > 0 && (
                  <div className="mt-2 h-1 rounded-full bg-muted/70 overflow-hidden">
                    <div
                      className={cn("h-full transition-all", isBuy ? "bg-success/80" : "bg-destructive/70")}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </BookShell>
  );
}

function FillsFeedPanel({ mode }: { mode: Mode }) {
  const isPaper = mode === "paper";
  const fills = useQuery({
    queryKey: ["bot-fills-feed", mode],
    queryFn: async () => {
      const ids = await fetchModeWalletIds(isPaper);
      if (!ids.length) return [];
      if (!isPaper) {
        const { data } = await supabase
          .from("external_fills")
          .select("id, price, size, side, outcome, filled_at, market_question")
          .in("wallet_id", ids)
          .order("filled_at", { ascending: false })
          .limit(25);
        return (data ?? []).map((f) => ({
          id: f.id,
          price: f.price,
          size: f.size,
          side: f.side,
          outcome: f.outcome as string | null,
          pnl: null as number | null,
          executed_at: f.filled_at,
          market_name: f.market_question ?? f.outcome ?? "Live fill",
        }));
      }
      const { data } = await supabase
        .from("trades")
        .select("id, price, size, side, pnl, executed_at, orders(outcome), markets(name)")
        .in("wallet_id", ids)
        .order("executed_at", { ascending: false })
        .limit(25);
      return (data ?? []).map((f) => ({
        id: f.id,
        price: f.price,
        size: f.size,
        side: f.side,
        outcome: ((f as { orders?: { outcome?: string } | null }).orders)?.outcome ?? null,
        pnl: f.pnl as number | null,
        executed_at: f.executed_at,
        market_name: (f.markets as { name?: string } | null)?.name ?? "Paper fill",
      }));
    },
    refetchInterval: 5_000,
    staleTime: 3_000,
    placeholderData: (prev) => prev,
  });
  useRealtimeInvalidate(isPaper ? "trades" : "external_fills", ["bot-fills-feed", mode], { pollMs: 5000 });
  const rows = fills.data ?? [];

  return (
    <BookShell
      title="Fills"
      subtitle={`${rows.length} recent`}
      icon={<History className="h-4 w-4" />}
      accent="slate"
    >
      {rows.length === 0 ? (
        <EmptyRow label="No fills yet" />
      ) : (
        <div className="space-y-1 max-h-72 overflow-auto pr-0.5">
          {rows.map((f) => {
            const outcome = f.outcome;
            const isBuyYes = f.side === "BUY" && (outcome ?? "YES").toUpperCase() === "YES";
            const isShortLeg =
              f.side === "SELL" || (f.side === "BUY" && (outcome ?? "").toUpperCase() === "NO");
            const label =
              f.side === "SELL" ? `SELL ${outcome ?? ""}`.trim() : `BUY ${outcome ?? "YES"}`;
            const pnl = f.pnl != null ? Number(f.pnl) : null;
            return (
              <div
                key={f.id}
                className="flex items-center gap-2 rounded-lg border border-transparent px-2 py-1.5 text-[11px] font-num transition-colors hover:border-border/50 hover:bg-background/40"
              >
                <span className="text-muted-foreground tabular-nums w-[3.25rem] shrink-0 text-[10px]">
                  {new Date(f.executed_at).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}
                </span>
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 w-[4.5rem] shrink-0 font-semibold",
                    isShortLeg ? "text-destructive" : "text-success",
                  )}
                >
                  {isBuyYes ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                  <span className="truncate">{label}</span>
                </span>
                <span className="truncate flex-1 text-muted-foreground min-w-0">{f.market_name ?? "—"}</span>
                <span className="text-foreground tabular-nums shrink-0">
                  {Number(f.size).toFixed(2)}@{Number(f.price).toFixed(3)}
                </span>
                {f.side === "SELL" && pnl != null && pnl !== 0 && (
                  <span
                    className={cn(
                      "tabular-nums text-[10px] font-bold shrink-0 w-14 text-right",
                      pnl > 0 ? "text-success" : "text-destructive",
                    )}
                  >
                    {pnl > 0 ? "+" : ""}
                    ${pnl.toFixed(3)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </BookShell>
  );
}

function EmptyRow({ label }: { label: string }) {
  return (
    <div className="flex h-28 items-center justify-center rounded-xl border border-dashed border-border/70 bg-background/20 px-3 text-center text-xs text-muted-foreground">
      {label}
    </div>
  );
}


