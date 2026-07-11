import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  AlertTriangle,
  Edit3,
  Gauge,
  Octagon,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { usePortfolio, fmtUsd, fmtSignedUsd } from "@/hooks/use-portfolio";
import { useTradingMode } from "@/hooks/use-trading-mode";
import { resetPaperState } from "@/lib/paper-trading.functions";
import { cn } from "@/lib/utils";

type Limits = {
  exposureCap: number;
  dailyLossLimit: number;
};

const DEFAULT_EXPOSURE = 5000;
const DEFAULT_LOSS = 500;

type RiskTone = "ok" | "warning" | "danger";

export function MoneyControlPanel() {
  const { mode, isPaper } = useTradingMode();
  const qc = useQueryClient();
  const resetPaper = useServerFn(resetPaperState);

  const p = usePortfolio(mode, { realtime: false });
  const q = useQuery<Limits>({
    queryKey: ["money-control-limits", mode],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return { exposureCap: DEFAULT_EXPOSURE, dailyLossLimit: DEFAULT_LOSS };
      const { data: wallets } = await supabase
        .from("wallets")
        .select("id,strategy_settings(exposure_limit,daily_loss_limit)")
        .eq("user_id", auth.user.id)
        .eq("paper_mode", isPaper);
      const ssRow = (w: { strategy_settings?: unknown }) => {
        const ss = w.strategy_settings as
          | { exposure_limit?: number | null; daily_loss_limit?: number | null }
          | { exposure_limit?: number | null; daily_loss_limit?: number | null }[]
          | null
          | undefined;
        return Array.isArray(ss) ? ss[0] : ss ?? undefined;
      };
      const exposureCap = (wallets ?? []).reduce(
        (a, w) => a + Number(ssRow(w)?.exposure_limit ?? DEFAULT_EXPOSURE),
        0,
      );
      const dailyLossLimit = (wallets ?? []).reduce(
        (a, w) => a + Number(ssRow(w)?.daily_loss_limit ?? DEFAULT_LOSS),
        0,
      );
      return {
        exposureCap: exposureCap || DEFAULT_EXPOSURE,
        dailyLossLimit: dailyLossLimit || DEFAULT_LOSS,
      };
    },
    refetchInterval: 30_000,
    staleTime: 10_000,
    placeholderData: (prev) => prev,
  });

  useRealtimeInvalidate("strategy_settings", ["money-control-limits", mode]);

  const resetMutation = useMutation({
    mutationFn: () => resetPaper(),
    onSuccess: (r) => {
      toast.success(`Paper account reset${r?.wallets ? ` — ${r.wallets} wallets restored` : ""}`);
      [
        ["portfolio", "paper"],
        ["wallets"],
        ["money-control-limits", "paper"],
        ["bot-positions"],
        ["orders-active"],
        ["bot-fills-feed"],
        ["paper-sim-stats"],
        ["positions-by-market"],
        ["dashboard-fills-24h"],
      ].forEach((queryKey) => qc.invalidateQueries({ queryKey }));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const limits = q.data ?? { exposureCap: DEFAULT_EXPOSURE, dailyLossLimit: DEFAULT_LOSS };
  const deployed = p.marketValue;
  const reserved = p.reservedCash;
  const dailyPnl = p.realized.today;
  const freeCash = p.cash;
  const invested = p.positionsCost;

  const deployedPct =
    limits.exposureCap > 0 ? Math.min(100, (deployed / limits.exposureCap) * 100) : 0;
  const reservedPct =
    limits.exposureCap > 0 ? Math.min(100, (reserved / limits.exposureCap) * 100) : 0;
  const lossUsed =
    dailyPnl < 0 && limits.dailyLossLimit > 0
      ? Math.min(100, (Math.abs(dailyPnl) / limits.dailyLossLimit) * 100)
      : 0;
  const lossHeadroom = Math.max(0, limits.dailyLossLimit + Math.min(0, dailyPnl));
  const exposureHeadroom = Math.max(0, limits.exposureCap - deployed);

  const deployTone: RiskTone =
    deployedPct >= 90 ? "danger" : deployedPct >= 70 ? "warning" : "ok";
  const lossTone: RiskTone = lossUsed >= 90 ? "danger" : lossUsed >= 60 ? "warning" : "ok";
  const riskOk = deployTone === "ok" && lossTone === "ok";
  const riskWarn = deployTone === "warning" || lossTone === "warning";

  const statusLabel = riskOk
    ? "Within limits"
    : riskWarn
      ? "Approaching"
      : "Near stop";
  const StatusIcon = riskOk ? ShieldCheck : riskWarn ? ShieldAlert : AlertTriangle;

  // ── LIVE only: short dense pro strip ─────────────────────────────────────
  if (!isPaper) {
    return (
      <section className="relative isolate z-0 overflow-hidden rounded-2xl border border-warning/30 bg-card/90 shadow-sm">
        <div className="relative p-3 sm:p-3.5 space-y-3">
          {/* Header row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-warning/12 text-warning ring-1 ring-warning/30">
                <Shield className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold tracking-tight font-display">Risk</h2>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ring-1",
                  riskOk && "bg-success/12 text-success ring-success/30",
                  riskWarn && !riskOk && "bg-warning/12 text-warning ring-warning/30",
                  !riskOk && !riskWarn && "bg-destructive/12 text-destructive ring-destructive/30",
                )}
              >
                <StatusIcon className="h-3 w-3" />
                {statusLabel}
              </span>
              <Link
                to="/strategy"
                className="inline-flex items-center gap-1 rounded-full bg-background/40 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground ring-1 ring-border/60 transition hover:text-warning hover:ring-warning/30"
              >
                <Edit3 className="h-3 w-3" /> Edit
              </Link>
            </div>
          </div>

          {/* KPI strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2">
            <LiveKpi label="Equity" value={fmtUsd(p.equity)} accent="default" />
            <LiveKpi label="Live pUSD" value={fmtUsd(freeCash)} accent="warning" />
            <LiveKpi label="Mark" value={fmtUsd(deployed)} accent="default" />
            <LiveKpi
              label="Today"
              value={fmtSignedUsd(dailyPnl)}
              accent={dailyPnl >= 0 ? "success" : "danger"}
            />
          </div>

          {/* Dual gauges — side by side, short */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <LiveGauge
              icon={<Gauge className="h-3 w-3" />}
              label="Exposure"
              usedLabel={`${fmtUsd(deployed)} / ${fmtUsd(limits.exposureCap)}`}
              pct={deployedPct}
              tone={deployTone}
              foot={`${fmtUsd(exposureHeadroom)} free${reserved > 0 ? ` · ${fmtUsd(reserved)} rsv` : ""}`}
            />
            <LiveGauge
              icon={<Octagon className="h-3 w-3" />}
              label="Daily stop"
              usedLabel={
                dailyPnl < 0
                  ? `${fmtUsd(Math.abs(dailyPnl))} / ${fmtUsd(limits.dailyLossLimit)}`
                  : `0 / ${fmtUsd(limits.dailyLossLimit)}`
              }
              pct={lossUsed}
              tone={lossTone}
              foot={
                dailyPnl >= 0
                  ? `${fmtSignedUsd(dailyPnl)} today · full buffer`
                  : `${fmtUsd(lossHeadroom)} left`
              }
            />
          </div>

          {/* Compact meta row */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border/40 pt-2 text-[10px] text-muted-foreground">
            <span>
              {p.walletCount} wallet{p.walletCount === 1 ? "" : "s"}
              {invested > 0 && (
                <>
                  {" "}
                  · invested <span className="font-num text-foreground/80">{fmtUsd(invested)}</span>
                </>
              )}
              {p.rewards > 0 && (
                <>
                  {" "}
                  · rewards <span className="font-num text-foreground/80">{fmtUsd(p.rewards)}</span>
                </>
              )}
            </span>
            <span className="text-[10px] text-muted-foreground/80">
              No new risk past cap / stop
            </span>
          </div>
        </div>
      </section>
    );
  }

  // ── PAPER risk — same warning tone as live (3-color system)
  return (
    <section className="relative isolate z-0 h-full overflow-hidden rounded-2xl border border-warning/30 bg-card/90 shadow-sm">
      <div className="relative p-3 sm:p-3.5 space-y-3 h-full flex flex-col">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-warning/12 text-warning ring-1 ring-warning/30">
              <Shield className="h-3.5 w-3.5" />
            </span>
            <h2 className="text-sm font-semibold tracking-tight font-display">Risk</h2>
          </div>
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ring-1",
                riskOk && "bg-success/12 text-success ring-success/30",
                riskWarn && !riskOk && "bg-warning/12 text-warning ring-warning/30",
                !riskOk && !riskWarn && "bg-destructive/12 text-destructive ring-destructive/30",
              )}
            >
              <StatusIcon className="h-3 w-3" />
              {statusLabel}
            </span>
            <Link
              to="/strategy"
              className="inline-flex items-center gap-1 rounded-full bg-background/40 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground ring-1 ring-border/60 transition hover:text-warning hover:ring-warning/30"
            >
              <Edit3 className="h-3 w-3" /> Edit
            </Link>
          </div>
        </div>

        {/* KPI strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2">
          <PaperKpi label="Equity" value={fmtUsd(p.equity)} accent="default" />
          <PaperKpi label="Cash" value={fmtUsd(freeCash)} accent="primary" />
          <PaperKpi label="Mark" value={fmtUsd(deployed)} accent="default" />
          <PaperKpi
            label="Today"
            value={fmtSignedUsd(dailyPnl)}
            accent={dailyPnl >= 0 ? "success" : "danger"}
          />
        </div>

        {/* Dual gauges */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 flex-1">
          <CompactGauge
            icon={<Gauge className="h-3 w-3" />}
            label="Exposure"
            usedLabel={`${fmtUsd(deployed)} / ${fmtUsd(limits.exposureCap)}`}
            pct={deployedPct}
            tone={deployTone}
            foot={`${fmtUsd(exposureHeadroom)} free${reserved > 0 ? ` · ${fmtUsd(reserved)} rsv` : ""}`}
            barClass="bg-primary"
          />
          <CompactGauge
            icon={<Octagon className="h-3 w-3" />}
            label="Daily stop"
            usedLabel={
              dailyPnl < 0
                ? `${fmtUsd(Math.abs(dailyPnl))} / ${fmtUsd(limits.dailyLossLimit)}`
                : `0 / ${fmtUsd(limits.dailyLossLimit)}`
            }
            pct={lossUsed}
            tone={lossTone}
            foot={
              dailyPnl >= 0
                ? `${fmtSignedUsd(dailyPnl)} today · full buffer`
                : `${fmtUsd(lossHeadroom)} left`
            }
            barClass="bg-primary"
          />
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 pt-2 mt-auto">
          <span className="text-[10px] text-muted-foreground">
            {p.walletCount} wallet{p.walletCount === 1 ? "" : "s"}
            {invested > 0 && (
              <>
                {" "}
                · inv <span className="font-num text-foreground/80">{fmtUsd(invested)}</span>
              </>
            )}
            {p.rewards > 0 && (
              <>
                {" "}
                · rew <span className="font-num text-foreground/80">{fmtUsd(p.rewards)}</span>
              </>
            )}
          </span>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-[10px] uppercase tracking-wider text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={resetMutation.isPending}
              >
                <RotateCcw className={cn("h-3 w-3", resetMutation.isPending && "animate-spin")} />
                Reset
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Reset paper account?</AlertDialogTitle>
                <AlertDialogDescription>
                  Clears paper positions, open orders, and trades, then restores starter balances.
                  This cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={resetMutation.isPending}>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  disabled={resetMutation.isPending}
                  onClick={(event) => {
                    event.preventDefault();
                    resetMutation.mutate();
                  }}
                >
                  {resetMutation.isPending ? "Resetting…" : "Reset account"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
    </section>
  );
}

function PaperKpi({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent: "default" | "primary" | "success" | "danger";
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
          accent === "success" && "text-success",
          accent === "danger" && "text-destructive",
          accent === "default" && "text-foreground",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function CompactGauge({
  icon,
  label,
  usedLabel,
  pct,
  tone,
  foot,
  barClass,
}: {
  icon: React.ReactNode;
  label: string;
  usedLabel: string;
  pct: number;
  tone: RiskTone;
  foot: string;
  barClass?: string;
}) {
  const bar =
    tone === "danger"
      ? "bg-destructive"
      : tone === "warning"
        ? "bg-warning"
        : barClass ?? "bg-primary";
  const pctColor =
    tone === "danger"
      ? "text-destructive"
      : tone === "warning"
        ? "text-warning"
        : "text-primary";

  return (
    <div className="rounded-xl border border-border/45 bg-background/30 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={cn(
              "grid h-6 w-6 shrink-0 place-items-center rounded-md",
              tone === "danger" && "bg-destructive/15 text-destructive",
              tone === "warning" && "bg-warning/15 text-warning",
              tone === "ok" && "bg-primary/12 text-primary",
            )}
          >
            {icon}
          </span>
          <div className="min-w-0">
            <div className="text-[11px] font-medium leading-none">{label}</div>
            <div className="mt-0.5 font-num text-[10px] text-muted-foreground tabular-nums truncate">
              {usedLabel}
            </div>
          </div>
        </div>
        <div className={cn("text-xs font-num shrink-0", pctColor)}>
          {pct.toFixed(0)}%
        </div>
      </div>
      <div className="mt-1.5 h-1.5 rounded-full bg-muted/70 overflow-hidden">
        <div
          className={cn("h-full rounded-full transition-all duration-500", bar)}
          style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
        />
      </div>
      <div className="mt-1 text-[9px] text-muted-foreground leading-snug truncate">{foot}</div>
    </div>
  );
}

/** Live-only compact KPI cell */
function LiveKpi({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent: "default" | "warning" | "success" | "danger";
}) {
  return (
    <div className="rounded-xl border border-border/45 bg-background/35 px-2.5 py-2">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div
        className={cn(
          "mt-0.5 text-sm sm:text-base font-num leading-tight truncate",
          accent === "warning" && "text-warning",
          accent === "success" && "text-success",
          accent === "danger" && "text-destructive",
          accent === "default" && "text-foreground",
        )}
      >
        {value}
      </div>
    </div>
  );
}

/** Live-only slim gauge */
function LiveGauge({
  icon,
  label,
  usedLabel,
  pct,
  tone,
  foot,
}: {
  icon: React.ReactNode;
  label: string;
  usedLabel: string;
  pct: number;
  tone: RiskTone;
  foot: string;
}) {
  const bar =
    tone === "danger" ? "bg-destructive" : tone === "warning" ? "bg-warning" : "bg-warning/80";
  const pctColor =
    tone === "danger"
      ? "text-destructive"
      : tone === "warning"
        ? "text-warning"
        : "text-foreground";

  return (
    <div className="rounded-xl border border-border/45 bg-background/30 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={cn(
              "grid h-6 w-6 shrink-0 place-items-center rounded-md",
              tone === "danger" && "bg-destructive/15 text-destructive",
              tone === "warning" && "bg-warning/15 text-warning",
              tone === "ok" && "bg-warning/12 text-warning",
            )}
          >
            {icon}
          </span>
          <div className="min-w-0">
            <div className="text-[11px] font-medium leading-none">{label}</div>
            <div className="mt-0.5 font-num text-[10px] text-muted-foreground tabular-nums truncate">
              {usedLabel}
            </div>
          </div>
        </div>
        <div className={cn("text-xs font-num shrink-0", pctColor)}>
          {pct.toFixed(0)}%
        </div>
      </div>
      <div className="mt-1.5 h-1.5 rounded-full bg-muted/70 overflow-hidden">
        <div
          className={cn("h-full rounded-full transition-all duration-500", bar)}
          style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
        />
      </div>
      <div className="mt-1 text-[9px] text-muted-foreground leading-snug truncate">{foot}</div>
    </div>
  );
}
