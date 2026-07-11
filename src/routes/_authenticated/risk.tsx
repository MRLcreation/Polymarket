import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Activity,
  AlertTriangle,
  Gauge,
  Octagon,
  Radio,
  RefreshCw,
  Settings2,
  Shield,
  ShieldAlert,
  Wifi,
} from "lucide-react";
import { Area, AreaChart, ResponsiveContainer } from "recharts";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { emergencyStop, getRisk } from "@/lib/api.functions";
import { cn } from "@/lib/utils";
import { ModeBadge, useTradingMode } from "@/hooks/use-trading-mode";

export const Route = createFileRoute("/_authenticated/risk")({
  head: () => ({ meta: [{ title: "Risk Center — Polymarket Liquidity Suite" }] }),
  component: RiskPage,
});

type RiskSnapshot = {
  wallets: { id: string; label: string; paper_mode?: boolean; status?: string }[];
  positions: { quantity?: number; avg_price?: number }[];
  events: {
    id: string;
    type?: string | null;
    severity?: string | null;
    message?: string | null;
    occurred_at?: string | null;
    wallets?: { label?: string } | null;
  }[];
  exposure: number;
  exposureLimit: number;
  dayPnl: number;
  dailyLossLimit: number;
  enginesRunning: number;
  expSeries: { t: number; v: number }[];
  logsByHour: { t: number; v: number }[];
  lastHourLogs: number;
  trades24h: number;
  logCount24h: number;
};

const EMPTY: RiskSnapshot = {
  wallets: [],
  positions: [],
  events: [],
  exposure: 0,
  exposureLimit: 5000,
  dayPnl: 0,
  dailyLossLimit: 500,
  enginesRunning: 0,
  expSeries: Array.from({ length: 24 }, (_, i) => ({ t: i, v: 0 })),
  logsByHour: Array.from({ length: 24 }, (_, i) => ({ t: i, v: 0 })),
  lastHourLogs: 0,
  trades24h: 0,
  logCount24h: 0,
};

const card =
  "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";

function RiskPage() {
  const qc = useQueryClient();
  const { mode, isPaper } = useTradingMode();
  const fetchRisk = useServerFn(getRisk);
  const stop = useServerFn(emergencyStop);

  const riskQ = useQuery({
    queryKey: ["risk-snapshot", mode],
    queryFn: async () => {
      try {
        const res = (await fetchRisk()) as RiskSnapshot;
        return res ?? EMPTY;
      } catch (e) {
        console.warn("[risk]", (e as Error).message);
        throw e;
      }
    },
    refetchInterval: 12_000,
    staleTime: 5_000,
    placeholderData: (p) => p,
    retry: 1,
  });

  useRealtimeInvalidate("wallets", ["risk-snapshot", mode]);
  useRealtimeInvalidate("positions", ["risk-snapshot", mode]);
  useRealtimeInvalidate("risk_events", ["risk-snapshot", mode]);
  useRealtimeInvalidate("trades", ["risk-snapshot", mode]);
  useRealtimeInvalidate("strategy_settings", ["risk-snapshot", mode]);

  const stopMut = useMutation({
    mutationFn: () => stop(),
    onSuccess: (r: { cancelled?: number }) => {
      toast.success(`Kill switch — ${r?.cancelled ?? 0} orders cancelled · engines halted`);
      void qc.invalidateQueries({ queryKey: ["risk-snapshot"] });
      void qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const raw = riskQ.data ?? EMPTY;
  const modeWallets = (raw.wallets ?? []).filter((w) => !!w.paper_mode === isPaper);
  const d: RiskSnapshot = {
    ...raw,
    wallets: modeWallets,
  };
  const exposure = Number(d.exposure) || 0;
  const exposureLimit = Math.max(1, Number(d.exposureLimit) || 5000);
  const dayPnl = Number(d.dayPnl) || 0;
  const lossLimit = Math.max(1, Number(d.dailyLossLimit) || 500);
  const lossUsed = dayPnl < 0 ? Math.abs(dayPnl) : 0;
  const util = exposure / exposureLimit;
  const lossUtil = lossUsed / lossLimit;
  const breach =
    util >= 1 || lossUtil >= 1 || (d.events ?? []).some((e) => e.severity === "critical");

  const posture =
    breach || util >= 1 || lossUtil >= 1
      ? "critical"
      : util >= 0.8 || lossUtil >= 0.8
        ? "elevated"
        : "nominal";

  const postureLabel =
    posture === "critical" ? "Critical" : posture === "elevated" ? "Elevated" : "Nominal";

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      {/* Hero */}
      <section
        className={cn(
          card,
          "relative p-4 sm:p-6",
          posture === "critical" && "border-destructive/40 ring-1 ring-destructive/20",
          posture === "elevated" && "border-warning/40 ring-1 ring-warning/15",
          posture === "nominal" && "border-primary/20 ring-1 ring-primary/10",
        )}
      >
        <div
          className={cn(
            "pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent to-transparent",
            posture === "critical" && "via-destructive/70",
            posture === "elevated" && "via-warning/70",
            posture === "nominal" && "via-primary/55",
          )}
        />
        <div
          className={cn(
            "pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full blur-3xl",
            posture === "critical" && "bg-destructive/15",
            posture === "elevated" && "bg-warning/12",
            posture === "nominal" && "bg-primary/10",
          )}
        />

        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3 sm:gap-4 min-w-0">
            <span
              className={cn(
                "grid h-12 w-12 sm:h-14 sm:w-14 shrink-0 place-items-center rounded-2xl ring-1 shadow-sm",
                posture === "critical" &&
                  "bg-destructive/15 text-destructive ring-destructive/35",
                posture === "elevated" && "bg-warning/15 text-warning ring-warning/35",
                posture === "nominal" && "bg-primary/15 text-primary ring-primary/30",
              )}
            >
              {posture === "critical" ? (
                <ShieldAlert className="h-6 w-6 sm:h-7 sm:w-7" />
              ) : (
                <Shield className="h-6 w-6 sm:h-7 sm:w-7" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight font-display">
                  Risk Center
                </h1>
                <ModeBadge mode={mode} showHeader />
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ring-1",
                    posture === "critical" &&
                      "bg-destructive/15 text-destructive ring-destructive/35",
                    posture === "elevated" && "bg-warning/15 text-warning ring-warning/35",
                    posture === "nominal" && "bg-success/15 text-success ring-success/30",
                  )}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      posture === "critical" && "bg-destructive",
                      posture === "elevated" && "bg-warning",
                      posture === "nominal" && "bg-success animate-pulse",
                    )}
                  />
                  {postureLabel}
                </span>
              </div>
              <p className="mt-1.5 text-xs sm:text-sm text-muted-foreground max-w-xl leading-relaxed">
                {isPaper
                  ? "Paper wallets · exposure, daily loss, events — same mode as the trading desk"
                  : "Live wallets · exposure, daily loss, events — real capital path"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              className="gap-1.5 h-10 rounded-xl"
              disabled={riskQ.isFetching}
              onClick={() => void riskQ.refetch()}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", riskQ.isFetching && "animate-spin")} />
              Refresh
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5 h-10 rounded-xl" asChild>
              <Link to="/strategy" preload="intent">
                <Settings2 className="h-3.5 w-3.5" />
                Bot Rules
              </Link>
            </Button>
            <Button
              size="sm"
              variant="destructive"
              className="gap-1.5 h-10 rounded-xl font-semibold"
              disabled={stopMut.isPending}
              onClick={() => {
                if (
                  confirm(
                    "Emergency stop: halt all engines and cancel open paper + live orders?",
                  )
                ) {
                  stopMut.mutate();
                }
              }}
            >
              <Octagon className="h-3.5 w-3.5" />
              {stopMut.isPending ? "Stopping…" : "Kill switch"}
            </Button>
          </div>
        </div>

        {/* KPI strip */}
        <div className="relative mt-5 grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Kpi
            label="Exposure"
            value={`$${Math.round(exposure).toLocaleString()}`}
            sub={`${(util * 100).toFixed(1)}% of limit`}
            hue={util >= 1 ? "danger" : util >= 0.8 ? "warning" : "primary"}
          />
          <Kpi
            label="Daily loss used"
            value={`$${Math.round(lossUsed).toLocaleString()}`}
            sub={`of $${lossLimit.toLocaleString()}`}
            hue={lossUtil >= 1 ? "danger" : lossUtil >= 0.8 ? "warning" : "slate"}
          />
          <Kpi
            label="24h PnL"
            value={`${dayPnl >= 0 ? "+" : ""}$${Math.round(dayPnl).toLocaleString()}`}
            sub={`${d.trades24h ?? 0} trades`}
            hue={dayPnl >= 0 ? "success" : "danger"}
          />
          <Kpi
            label="Engines"
            value={String(d.enginesRunning ?? 0)}
            sub={`${d.wallets?.length ?? 0} wallets · ${d.positions?.length ?? 0} pos`}
            hue={(d.enginesRunning ?? 0) > 0 ? "warning" : "slate"}
          />
        </div>
      </section>

      {riskQ.isError && (
        <div className="rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3.5 text-sm text-destructive flex flex-wrap items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1 min-w-0">
            Could not load risk snapshot: {(riskQ.error as Error)?.message ?? "error"}.
          </span>
          <button
            type="button"
            className="underline font-semibold text-xs"
            onClick={() => void riskQ.refetch()}
          >
            Retry
          </button>
        </div>
      )}

      {breach && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3.5 text-sm flex items-start gap-2.5">
          <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0 text-warning" />
          <div className="min-w-0 text-warning">
            <div className="font-semibold font-display">Risk threshold attention</div>
            <div className="text-xs text-warning/90 mt-0.5 leading-relaxed">
              {util >= 1 && "Exposure at or over limit. "}
              {lossUtil >= 1 && "Daily loss limit reached. "}
              Use Kill switch to halt engines and cancel open orders.
            </div>
          </div>
        </div>
      )}

      {/* Exposure + loss */}
      <div className="grid gap-3 sm:gap-4 lg:grid-cols-5">
        <section className={cn(card, "lg:col-span-3")}>
          <div className="flex items-center justify-between gap-2 border-b border-border/40 px-4 sm:px-5 py-3.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sky-500/12 text-sky-400 ring-1 ring-sky-500/30">
                <Gauge className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold font-display">Exposure monitor</h2>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Net notional · {d.positions?.length ?? 0} open positions · {d.wallets?.length ?? 0}{" "}
                  wallets
                </p>
              </div>
            </div>
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ring-1 shrink-0",
                util < 0.8
                  ? "bg-success/15 text-success ring-success/30"
                  : util < 1
                    ? "bg-warning/15 text-warning ring-warning/30"
                    : "bg-destructive/15 text-destructive ring-destructive/30",
              )}
            >
              {util < 0.8 ? "Within limits" : util < 1 ? "Approaching" : "Over limit"}
            </span>
          </div>
          <div className="p-4 sm:p-5">
            {riskQ.isLoading && !riskQ.data ? (
              <div className="h-44 animate-pulse rounded-xl bg-muted/30" />
            ) : (
              <>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <div className="text-3xl sm:text-4xl font-semibold font-num tabular-nums tracking-tight">
                      ${Math.round(exposure).toLocaleString()}
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">
                      Limit ${exposureLimit.toLocaleString()} · {(util * 100).toFixed(1)}% utilized
                      <span className="text-muted-foreground/70"> · strategy settings</span>
                    </div>
                  </div>
                </div>
                <div className="mt-3 h-2 rounded-full bg-muted/60 overflow-hidden ring-1 ring-border/40">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      util >= 1
                        ? "bg-destructive"
                        : util >= 0.8
                          ? "bg-warning"
                          : "bg-gradient-to-r from-sky-400 to-primary",
                    )}
                    style={{ width: `${Math.min(100, util * 100)}%` }}
                  />
                </div>
                <div className="h-44 mt-4">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={d.expSeries ?? EMPTY.expSeries} margin={{ left: 0, right: 0 }}>
                      <defs>
                        <linearGradient id="expPro" x1="0" x2="0" y1="0" y2="1">
                          <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.55} />
                          <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <Area
                        type="monotone"
                        dataKey="v"
                        stroke="var(--chart-2)"
                        strokeWidth={2}
                        fill="url(#expPro)"
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </>
            )}
          </div>
        </section>

        <section className={cn(card, "lg:col-span-2")}>
          <div className="flex items-center gap-2.5 border-b border-border/40 px-4 sm:px-5 py-3.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-warning/12 text-warning ring-1 ring-warning/30">
              <AlertTriangle className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold font-display">Daily loss limit</h2>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Hard kill threshold when reached
              </p>
            </div>
          </div>
          <div className="p-4 sm:p-5 space-y-4">
            <div>
              <div className="text-3xl font-semibold font-num tabular-nums">
                ${Math.round(lossUsed).toLocaleString()}
              </div>
              <div className="text-xs text-muted-foreground mt-1">
                of ${lossLimit.toLocaleString()} daily limit
              </div>
            </div>
            <div className="h-2.5 rounded-full bg-muted/60 overflow-hidden ring-1 ring-border/40">
              <div
                className={cn(
                  "h-full rounded-full transition-all",
                  lossUtil >= 1 ? "bg-destructive" : "bg-warning",
                )}
                style={{ width: `${Math.min(100, lossUtil * 100)}%` }}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-border/50 bg-background/35 p-3">
                <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
                  24h PnL
                </div>
                <div
                  className={cn(
                    "mt-1 text-lg font-semibold font-num tabular-nums",
                    dayPnl >= 0 ? "text-success" : "text-destructive",
                  )}
                >
                  {dayPnl >= 0 ? "+" : ""}${Math.round(dayPnl).toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl border border-border/50 bg-background/35 p-3">
                <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
                  Engines on
                </div>
                <div className="mt-1 text-lg font-semibold font-num tabular-nums">
                  {d.enginesRunning ?? 0}
                </div>
              </div>
            </div>
            <Button size="sm" variant="secondary" className="w-full gap-1.5 rounded-xl h-10" asChild>
              <Link to="/strategy" preload="intent">
                <Settings2 className="h-3.5 w-3.5" />
                Edit limits on Bot Rules
              </Link>
            </Button>
          </div>
        </section>
      </div>

      {/* Events + activity + infra */}
      <div className="grid gap-3 sm:gap-4 lg:grid-cols-3">
        <section className={cn(card, "lg:col-span-1")}>
          <div className="flex items-center gap-2.5 border-b border-border/40 px-4 sm:px-5 py-3.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-destructive/12 text-destructive ring-1 ring-destructive/25">
              <AlertTriangle className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold font-display">Risk events</h2>
              <p className="text-[11px] text-muted-foreground mt-0.5">Live engine signals</p>
            </div>
          </div>
          <ul className="p-3 sm:p-4 space-y-2 max-h-[22rem] overflow-y-auto">
            {(d.events ?? []).slice(0, 10).map((a) => {
              const typeLabel = String(a.type ?? "event").replace(/_/g, " ");
              const sev = String(a.severity ?? "low").toLowerCase();
              return (
                <li
                  key={a.id}
                  className="flex items-center gap-3 rounded-xl border border-border/50 bg-background/30 p-3"
                >
                  <AlertTriangle
                    className={cn(
                      "h-4 w-4 shrink-0",
                      (sev === "critical" || sev === "high") && "text-destructive",
                      sev === "medium" && "text-warning",
                      sev === "low" && "text-muted-foreground",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm capitalize font-display font-medium truncate">
                      {typeLabel}
                    </div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      {a.message || a.wallets?.label || "—"}
                    </div>
                  </div>
                  <span className="text-[10px] text-muted-foreground shrink-0 font-num tabular-nums">
                    {a.occurred_at ? new Date(a.occurred_at).toLocaleTimeString() : "—"}
                  </span>
                </li>
              );
            })}
            {(d.events?.length ?? 0) === 0 && (
              <li className="rounded-xl border border-dashed border-border/50 px-3 py-8 text-center text-xs text-muted-foreground">
                No risk events — books look quiet.
              </li>
            )}
          </ul>
        </section>

        <section className={card}>
          <div className="flex items-center gap-2.5 border-b border-border/40 px-4 sm:px-5 py-3.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
              <Activity className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold font-display">System activity</h2>
              <p className="text-[11px] text-muted-foreground mt-0.5">Log events per hour (24h)</p>
            </div>
          </div>
          <div className="p-4 sm:p-5">
            <div className="text-3xl font-semibold font-num tabular-nums">
              {d.lastHourLogs}
              <span className="text-sm text-muted-foreground font-display font-normal"> /hr</span>
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              {d.logCount24h ?? 0} log lines · last 24h
            </div>
            <div className="h-36 mt-3">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={d.logsByHour ?? EMPTY.logsByHour} margin={{ left: 0, right: 0 }}>
                  <defs>
                    <linearGradient id="latPro" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.5} />
                      <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Area
                    type="monotone"
                    dataKey="v"
                    stroke="var(--chart-1)"
                    strokeWidth={2}
                    fill="url(#latPro)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </section>

        <section className={card}>
          <div className="flex items-center gap-2.5 border-b border-border/40 px-4 sm:px-5 py-3.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-500/12 text-emerald-400 ring-1 ring-emerald-500/30">
              <Wifi className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold font-display">Infrastructure</h2>
              <p className="text-[11px] text-muted-foreground mt-0.5">Backend health signals</p>
            </div>
          </div>
          <div className="p-3 sm:p-4 space-y-2">
            <HealthRow
              icon={<Radio className="h-4 w-4" />}
              label="Risk data"
              status={riskQ.isError ? "Down" : "Healthy"}
              detail="owner snapshot"
              ok={!riskQ.isError}
            />
            <HealthRow
              icon={<Wifi className="h-4 w-4" />}
              label="Realtime"
              status="Subscribed"
              detail="wallets · positions · events"
              ok={true}
            />
            <HealthRow
              icon={<Activity className="h-4 w-4" />}
              label="Trade engine"
              status={(d.trades24h ?? 0) > 0 ? "Active" : "Idle"}
              detail={`${d.trades24h ?? 0} trades / 24h`}
              ok={true}
            />
            <HealthRow
              icon={<Shield className="h-4 w-4" />}
              label="Engines running"
              status={(d.enginesRunning ?? 0) > 0 ? "On" : "Off"}
              detail={`${d.enginesRunning ?? 0} wallet(s)`}
              ok={(d.enginesRunning ?? 0) === 0 || util < 1}
            />
          </div>
        </section>
      </div>
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  hue = "primary",
}: {
  label: string;
  value: string;
  sub: string;
  hue?: "primary" | "success" | "warning" | "danger" | "slate";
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
  return (
    <div className={cn("rounded-xl border px-3 py-2.5 min-w-0", box[hue])}>
      <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div className={cn("mt-0.5 text-lg font-semibold font-num tabular-nums truncate", val[hue])}>
        {value}
      </div>
      <div className="text-[10px] text-muted-foreground truncate">{sub}</div>
    </div>
  );
}

function HealthRow({
  icon,
  label,
  status,
  detail,
  ok = true,
}: {
  icon: React.ReactNode;
  label: string;
  status: string;
  detail: string;
  ok?: boolean;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border/45 bg-background/30 px-3 py-2.5 text-sm">
      <span className="text-muted-foreground shrink-0">{icon}</span>
      <span className="font-display font-medium min-w-0 truncate">{label}</span>
      <span className="ml-auto text-[10px] text-muted-foreground truncate max-w-[35%] hidden sm:inline">
        {detail}
      </span>
      <span
        className={cn(
          "rounded-full ring-1 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide shrink-0",
          ok
            ? "bg-success/15 text-success ring-success/30"
            : "bg-destructive/15 text-destructive ring-destructive/30",
        )}
      >
        {status}
      </span>
    </div>
  );
}
