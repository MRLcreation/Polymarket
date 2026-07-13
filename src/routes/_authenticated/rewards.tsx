import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import {
  Activity,
  Calendar,
  Download,
  Filter,
  Gift,
  RefreshCw,
  Sparkles,
  Target,
  Zap,
} from "lucide-react";
import { downloadCsv } from "@/lib/csv";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ChartTip } from "@/components/page-chrome";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { listRewardsAudit } from "@/lib/reward-engine.functions";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { ModeBadge, useTradingMode } from "@/hooks/use-trading-mode";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/rewards")({
  head: () => ({
    meta: [
      { title: "Rewards Audit — Polymarket Liquidity Suite" },
      {
        name: "description",
        content: "Per-wallet reward-tick audit log with timeline and filters.",
      },
    ],
  }),
  component: RewardsAuditPage,
});

type Tick = {
  id: string;
  wallet_id: string;
  external_market_id: string | null;
  total: number;
  objective: number;
  loss: number | null;
  midpoint: number | null;
  mode: string | null;
  computed_at: string;
  paper: boolean | null;
  wallet_label: string;
};

type WalletRow = { id: string; label: string; paper_mode?: boolean };

const card =
  "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";

function toIso(d: string | null) {
  if (!d) return undefined;
  const t = new Date(d).getTime();
  if (Number.isNaN(t)) return undefined;
  return new Date(t).toISOString();
}

function shortMarket(id: string | null | undefined) {
  if (!id) return "—";
  if (id.length <= 18) return id;
  return `${id.slice(0, 8)}…${id.slice(-6)}`;
}

function formatMode(mode: string | null | undefined) {
  if (!mode) return "—";
  if (mode === "delta_neutral") return "Δ-neutral";
  if (mode === "directional") return "Directional";
  return mode;
}

function RewardsAuditPage() {
  const { mode, isPaper } = useTradingMode();
  const fetchAudit = useServerFn(listRewardsAudit);
  const [walletId, setWalletId] = useState<string>("all");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [refreshing, setRefreshing] = useState(false);

  const audit = useQuery({
    queryKey: ["rewards-audit", mode, walletId, from, to],
    queryFn: async () => {
      try {
        return await fetchAudit({
          data: {
            wallet_id: walletId === "all" ? undefined : walletId,
            from: toIso(from),
            to: toIso(to),
            limit: 1000,
            paper_mode: isPaper,
          },
        });
      } catch (e) {
        console.warn("[rewards-audit]", (e as Error).message);
        throw e;
      }
    },
    refetchInterval: 30_000,
    staleTime: 8_000,
    placeholderData: (p) => p,
    retry: 1,
  });

  useRealtimeInvalidate("rewards", ["rewards-audit", mode, walletId, from, to]);

  const ticks = (audit.data?.ticks ?? []) as Tick[];
  const wallets = ((audit.data?.wallets ?? []) as WalletRow[]).filter(
    (w) => w.paper_mode == null || !!w.paper_mode === isPaper,
  );

  const series = useMemo(() => {
    const buckets = new Map<
      string,
      { t: string; reward: number; objective: number; count: number }
    >();
    for (const r of [...ticks].reverse()) {
      const d = new Date(r.computed_at);
      const key = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:00`;
      const prev = buckets.get(key) ?? {
        t: key,
        reward: 0,
        objective: 0,
        count: 0,
      };
      prev.reward += Number(r.total);
      prev.objective += Number(r.objective);
      prev.count += 1;
      buckets.set(key, prev);
    }
    return Array.from(buckets.values());
  }, [ticks]);

  const totalReward = ticks.reduce((s, r) => s + Number(r.total), 0);
  const totalObjective = ticks.reduce((s, r) => s + Number(r.objective), 0);
  const avgReward = ticks.length ? totalReward / ticks.length : 0;
  const uniqueMarkets = new Set(
    ticks.map((t) => t.external_market_id).filter(Boolean),
  ).size;
  const hasFilters = walletId !== "all" || !!from || !!to;
  const lastTickAt = ticks[0]?.computed_at
    ? new Date(ticks[0].computed_at)
    : null;

  async function manualRefresh() {
    setRefreshing(true);
    try {
      await audit.refetch();
    } finally {
      setRefreshing(false);
    }
  }

  function clearFilters() {
    setWalletId("all");
    setFrom("");
    setTo("");
  }

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      {/* Hero */}
      <section
        className={cn(
          card,
          "relative p-4 sm:p-6 border-primary/20 ring-1 ring-primary/10",
        )}
      >
        <div className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent" />
        <div className="pointer-events-none absolute -right-12 -top-16 h-40 w-40 rounded-full bg-primary/10 blur-3xl" />

        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3 sm:gap-4 min-w-0">
            <span className="grid h-12 w-12 sm:h-14 sm:w-14 shrink-0 place-items-center rounded-2xl bg-primary/15 text-primary ring-1 ring-primary/30 shadow-sm">
              <Gift className="h-6 w-6 sm:h-7 sm:w-7" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight font-display">
                  Rewards Audit
                </h1>
                <span className="rounded-full bg-primary/12 text-primary ring-1 ring-primary/25 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                  Tick log
                </span>
                <ModeBadge mode={mode} showHeader />
              </div>
              <p className="mt-1.5 text-xs sm:text-sm text-muted-foreground max-w-xl leading-relaxed">
                Every engine tick that scored liquidity rewards — filter by wallet
                and time, then inspect reward vs objective.{" "}
                {isPaper ? "Paper wallets only." : "Live wallets only."}
              </p>
              {lastTickAt && (
                <p className="mt-1 text-[11px] text-muted-foreground/90 font-num tabular-nums">
                  Latest tick ·{" "}
                  {lastTickAt.toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              className="gap-1.5 h-10 rounded-xl"
              disabled={refreshing || audit.isFetching}
              onClick={() => void manualRefresh()}
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  (refreshing || audit.isFetching) && "animate-spin",
                )}
              />
              {refreshing || audit.isFetching ? "Refreshing…" : "Refresh"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-10 rounded-xl gap-1.5"
              disabled={ticks.length === 0}
              onClick={() =>
                downloadCsv(
                  `rewards-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}`,
                  ["computed_at", "wallet", "market_id", "reward_usd", "objective", "midpoint", "mode", "paper"],
                  ticks.map((t) => [
                    t.computed_at, t.wallet_label ?? t.wallet_id, t.external_market_id ?? "",
                    t.total, t.objective, t.midpoint ?? "", t.mode ?? "", t.paper ? "yes" : "no",
                  ]),
                )
              }
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-10 rounded-xl gap-1.5"
              asChild
            >
              <Link to="/reward-engine" preload="intent">
                <Zap className="h-3.5 w-3.5" />
                Open engine
              </Link>
            </Button>
          </div>
        </div>

        {/* KPI strip */}
        <div className="relative mt-5 grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Kpi
            label="Ticks"
            value={String(ticks.length)}
            sub={hasFilters ? "after filters" : "in range"}
            hue="primary"
            icon={Activity}
          />
          <Kpi
            label="Σ Reward"
            value={totalReward.toFixed(4)}
            sub="sum of totals"
            hue="success"
            icon={Sparkles}
          />
          <Kpi
            label="Σ Objective"
            value={totalObjective.toFixed(4)}
            sub="target score"
            hue="slate"
            icon={Target}
          />
          <Kpi
            label="Wallets"
            value={String(wallets.length)}
            sub={
              uniqueMarkets > 0
                ? `${uniqueMarkets} market${uniqueMarkets === 1 ? "" : "s"}`
                : "owned · this mode"
            }
            hue="slate"
            icon={CustomWalletIcon}
          />
        </div>
      </section>

      {audit.isError && (
        <div className="rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3.5 text-sm text-destructive flex flex-wrap items-center gap-2">
          <span className="flex-1">Could not load rewards audit.</span>
          <button
            type="button"
            className="underline font-semibold text-xs"
            onClick={() => void audit.refetch()}
          >
            Retry
          </button>
        </div>
      )}

      {/* Filters */}
      <section className={card}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border/40 px-4 sm:px-5 py-3.5">
          <div className="min-w-0 flex items-start gap-2.5">
            <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-muted/40 text-muted-foreground">
              <Filter className="h-3.5 w-3.5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold font-display">Filters</h2>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Scope the audit by wallet and date range · realtime + 30s poll
              </p>
            </div>
          </div>
          {hasFilters && (
            <Button
              size="sm"
              variant="ghost"
              className="h-9 rounded-xl text-xs self-start sm:self-auto"
              onClick={clearFilters}
            >
              Clear filters
            </Button>
          )}
        </div>
        <div className="p-4 sm:p-5 grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5 min-w-0">
            <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground font-display">
              Wallet
            </label>
            <Select value={walletId} onValueChange={setWalletId}>
              <SelectTrigger className="h-10 rounded-xl">
                <SelectValue placeholder="All wallets" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All wallets</SelectItem>
                {wallets.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5 min-w-0">
            <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground font-display inline-flex items-center gap-1">
              <Calendar className="h-3 w-3" />
              From
            </label>
            <Input
              type="datetime-local"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="h-10 rounded-xl font-num"
            />
          </div>
          <div className="space-y-1.5 min-w-0">
            <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground font-display inline-flex items-center gap-1">
              <Calendar className="h-3 w-3" />
              To
            </label>
            <Input
              type="datetime-local"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="h-10 rounded-xl font-num"
            />
          </div>
        </div>
      </section>

      {/* Timeline */}
      <section className={card}>
        <div className="flex flex-col gap-1 border-b border-border/40 px-4 sm:px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold font-display">Reward timeline</h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Hourly buckets · reward (green) vs objective (blue)
            </p>
          </div>
          {ticks.length > 0 && (
            <div className="flex flex-wrap gap-3 text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[var(--chart-1)]" />
                Reward · {totalReward.toFixed(4)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[var(--chart-2)]" />
                Objective · {totalObjective.toFixed(4)}
              </span>
              <span className="font-num tabular-nums">
                Avg · {avgReward.toFixed(4)}
              </span>
            </div>
          )}
        </div>
        <div className="p-3 sm:p-4">
          {audit.isLoading && !audit.data ? (
            <div className="h-64 sm:h-72 animate-pulse rounded-xl bg-muted/30" />
          ) : series.length === 0 ? (
            <div className="h-56 sm:h-64 flex flex-col items-center justify-center text-center px-4">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-muted/40 text-muted-foreground mb-3">
                <Activity className="h-5 w-5" />
              </div>
              <p className="text-sm font-medium text-foreground/90">
                No timeline data yet
              </p>
              <p className="text-xs text-muted-foreground max-w-sm mt-1 leading-relaxed">
                Run the Reward Engine on a market to write ticks. They show up
                here in real time.
              </p>
            </div>
          ) : (
            <div className="h-64 sm:h-72 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={series} margin={{ left: -8, right: 8, top: 8, bottom: 0 }}>
                  <defs>
                    <linearGradient id="rw-audit" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.55} />
                      <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="ob-audit" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.45} />
                      <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="oklch(1 0 0 / 0.05)" vertical={false} />
                  <XAxis
                    dataKey="t"
                    tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={28}
                  />
                  <YAxis
                    tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }}
                    axisLine={false}
                    tickLine={false}
                    width={44}
                  />
                  <Tooltip content={<ChartTip />} />
                  <Area
                    type="monotone"
                    dataKey="reward"
                    name="Reward"
                    stroke="var(--chart-1)"
                    strokeWidth={2}
                    fill="url(#rw-audit)"
                  />
                  <Area
                    type="monotone"
                    dataKey="objective"
                    name="Objective"
                    stroke="var(--chart-2)"
                    strokeWidth={2}
                    fill="url(#ob-audit)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </section>

      {/* Audit log */}
      <section className={card}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-border/40 px-4 sm:px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold font-display">Audit log</h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Newest first · wallet, market, mode, reward & objective
            </p>
          </div>
          <span className="text-[11px] text-muted-foreground font-num tabular-nums shrink-0">
            {ticks.length} row{ticks.length === 1 ? "" : "s"}
          </span>
        </div>

        <div className="p-3 sm:p-4">
          {audit.isLoading && !audit.data ? (
            <div className="space-y-2 py-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-16 animate-pulse rounded-xl bg-muted/30" />
              ))}
            </div>
          ) : ticks.length === 0 ? (
            <div className="py-12 text-center space-y-3">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-muted/40 text-muted-foreground">
                <Gift className="h-5 w-5" />
              </div>
              <p className="text-sm font-medium text-foreground/90">
                {hasFilters ? "No ticks for this filter" : "No reward ticks yet"}
              </p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                {hasFilters
                  ? "Try clearing filters or widen the date range."
                  : "Start the Reward Engine on a wallet + market. Each tick writes reward and objective scores here."}
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {hasFilters && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="rounded-xl h-10"
                    onClick={clearFilters}
                  >
                    Clear filters
                  </Button>
                )}
                <Button size="sm" className="rounded-xl h-10 gap-1.5" asChild>
                  <Link to="/reward-engine" preload="intent">
                    <Zap className="h-3.5 w-3.5" />
                    Open Reward Engine
                  </Link>
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* Mobile cards */}
              <div className="space-y-2 md:hidden">
                {ticks.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-xl border border-border/50 bg-background/35 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold truncate">
                          {r.wallet_label || "Wallet"}
                        </div>
                        <div
                          className="text-[11px] font-mono text-muted-foreground truncate"
                          title={r.external_market_id ?? undefined}
                        >
                          {shortMarket(r.external_market_id)}
                        </div>
                      </div>
                      <span className="text-[10px] text-muted-foreground font-num tabular-nums shrink-0">
                        {r.computed_at
                          ? new Date(r.computed_at).toLocaleString(undefined, {
                              month: "short",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : "—"}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <ModeChip mode={r.mode} />
                      <span
                        className={cn(
                          "inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                          r.paper
                            ? "border-warning/30 bg-warning/10 text-warning"
                            : "border-success/30 bg-success/10 text-success",
                        )}
                      >
                        {r.paper ? "Paper" : "Live"}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-0.5">
                      <MetricMini
                        label="Reward"
                        value={Number(r.total).toFixed(4)}
                        tone="success"
                      />
                      <MetricMini
                        label="Objective"
                        value={Number(r.objective).toFixed(4)}
                      />
                      <MetricMini
                        label="Mid"
                        value={
                          r.midpoint != null
                            ? Number(r.midpoint).toFixed(4)
                            : "—"
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop table */}
              <div
                className="hidden md:block mobile-table-scroll overflow-x-auto max-w-full"
                data-mobile-scroll="true"
              >
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-widest text-muted-foreground border-b border-border/60">
                      <th className="text-left font-semibold py-2.5 pr-3 font-display">
                        When
                      </th>
                      <th className="text-left font-semibold py-2.5 pr-3 font-display">
                        Wallet
                      </th>
                      <th className="text-left font-semibold py-2.5 pr-3 font-display">
                        Market
                      </th>
                      <th className="text-left font-semibold py-2.5 pr-3 font-display">
                        Mode
                      </th>
                      <th className="text-right font-semibold py-2.5 pr-3 font-display">
                        Reward
                      </th>
                      <th className="text-right font-semibold py-2.5 pr-3 font-display">
                        Objective
                      </th>
                      <th className="text-right font-semibold py-2.5 pr-3 font-display">
                        Midpoint
                      </th>
                      <th className="text-left font-semibold py-2.5 font-display">
                        Book
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {ticks.map((r) => (
                      <tr
                        key={r.id}
                        className="border-b border-border/30 hover:bg-accent/30 transition-colors"
                      >
                        <td className="py-3 pr-3 text-muted-foreground whitespace-nowrap text-xs font-num tabular-nums">
                          {r.computed_at
                            ? new Date(r.computed_at).toLocaleString()
                            : "—"}
                        </td>
                        <td className="py-3 pr-3 font-medium">
                          {r.wallet_label || "—"}
                        </td>
                        <td
                          className="py-3 pr-3 font-mono text-[12px] text-muted-foreground max-w-[200px] truncate"
                          title={r.external_market_id ?? undefined}
                        >
                          {shortMarket(r.external_market_id)}
                        </td>
                        <td className="py-3 pr-3">
                          <ModeChip mode={r.mode} />
                        </td>
                        <td className="py-3 pr-3 text-right tabular-nums font-semibold font-num text-success">
                          {Number(r.total).toFixed(4)}
                        </td>
                        <td className="py-3 pr-3 text-right tabular-nums font-num">
                          {Number(r.objective).toFixed(4)}
                        </td>
                        <td className="py-3 pr-3 text-right tabular-nums font-num text-muted-foreground">
                          {r.midpoint != null
                            ? Number(r.midpoint).toFixed(4)
                            : "—"}
                        </td>
                        <td className="py-3">
                          <span
                            className={cn(
                              "inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                              r.paper
                                ? "border-warning/30 bg-warning/10 text-warning"
                                : "border-success/30 bg-success/10 text-success",
                            )}
                          >
                            {r.paper ? "Paper" : "Live"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  hue = "primary",
  icon: Icon,
}: {
  label: string;
  value: string;
  sub: string;
  hue?: "primary" | "success" | "warning" | "danger" | "slate";
  icon: React.ComponentType<{ className?: string }>;
}) {
  const box = {
    primary: "border-primary/25 bg-primary/5",
    success: "border-success/25 bg-success/5",
    warning: "border-warning/25 bg-warning/5",
    danger: "border-destructive/30 bg-destructive/5",
    slate: "border-border/50 bg-muted/20",
  };
  const val = {
    primary: "text-primary",
    success: "text-success",
    warning: "text-warning",
    danger: "text-destructive",
    slate: "text-foreground",
  };
  const ic = {
    primary: "text-primary",
    success: "text-success",
    warning: "text-warning",
    danger: "text-destructive",
    slate: "text-muted-foreground",
  };
  return (
    <div className={cn("rounded-xl border px-3 py-2.5 min-w-0", box[hue])}>
      <div className="flex items-center justify-between gap-1">
        <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
          {label}
        </div>
        <Icon className={cn("h-3.5 w-3.5 shrink-0 opacity-70", ic[hue])} />
      </div>
      <div
        className={cn(
          "mt-1 text-lg sm:text-xl font-semibold font-num tabular-nums tracking-tight truncate",
          val[hue],
        )}
      >
        {value}
      </div>
      <div className="text-[10px] text-muted-foreground mt-0.5 truncate">{sub}</div>
    </div>
  );
}

function ModeChip({ mode }: { mode: string | null | undefined }) {
  const label = formatMode(mode);
  const isDn = mode === "delta_neutral";
  const isDir = mode === "directional";
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold",
        isDn && "border-primary/30 bg-primary/10 text-primary",
        isDir && "border-warning/30 bg-warning/10 text-warning",
        !isDn && !isDir && "border-border/60 bg-muted/30 text-muted-foreground",
      )}
    >
      {label}
    </span>
  );
}

function MetricMini({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "success";
}) {
  return (
    <div className="rounded-lg border border-border/40 bg-background/40 px-2 py-1.5 min-w-0">
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div
        className={cn(
          "text-xs font-semibold font-num tabular-nums truncate mt-0.5",
          tone === "success" ? "text-success" : "text-foreground",
        )}
      >
        {value}
      </div>
    </div>
  );
}
