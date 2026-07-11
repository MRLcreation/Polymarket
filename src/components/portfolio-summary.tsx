// Portfolio — glowing profit / balance hero card for the dashboard.
import type { LucideIcon } from "lucide-react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  Briefcase,
  CircleDollarSign,
  Gift,
  Layers,
  PieChart,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp,
} from "lucide-react";
import { usePortfolio, fmtUsd, fmtSignedUsd, fmtPct } from "@/hooks/use-portfolio";
import { cn } from "@/lib/utils";

export function PortfolioSummary({ mode }: { mode: "paper" | "live" }) {
  const p = usePortfolio(mode);
  const isPaper = mode === "paper";
  const roiUp = p.roi >= 0;
  const vsSeed = p.equity - p.startingBalance;
  const neutral = p.netExposure < Math.max(1, p.equity * 0.005);

  const cash = Math.max(0, p.cash);
  const inMarket = Math.max(0, p.marketValue + p.reservedCash);
  const rewards = Math.max(0, p.rewards);
  const barTotal = cash + inMarket + rewards || 1;
  const cashPct = (cash / barTotal) * 100;
  const mktPct = (inMarket / barTotal) * 100;
  const rewPct = (rewards / barTotal) * 100;

  const todayVal = isPaper ? p.netToday : p.unrealized;
  const todayUp = todayVal >= 0;
  const profitUp = vsSeed >= 0;

  return (
    <section
      className={cn(
        "relative h-full overflow-hidden rounded-2xl border shadow-lg",
        isPaper
          ? "border-primary/30 bg-card/95 shadow-primary/10"
          : "border-warning/30 bg-card/95 shadow-warning/10",
      )}
    >
      {/* Ambient glows */}
      <div
        className={cn(
          "pointer-events-none absolute -top-16 -right-12 h-44 w-44 rounded-full blur-3xl opacity-40",
          isPaper ? "bg-primary/35" : "bg-warning/30",
        )}
      />
      <div
        className={cn(
          "pointer-events-none absolute -bottom-20 -left-10 h-40 w-40 rounded-full blur-3xl opacity-30",
          profitUp ? "bg-success/25" : "bg-destructive/20",
        )}
      />
      <div
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r to-transparent",
          isPaper ? "from-primary/60 via-primary/25" : "from-warning/60 via-warning/25",
        )}
      />

      <div className="relative flex h-full flex-col p-3.5 sm:p-4 gap-3.5">
        <header className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={cn(
                "grid h-10 w-10 shrink-0 place-items-center rounded-2xl ring-1 shadow-md",
                isPaper
                  ? "bg-primary/15 text-primary ring-primary/30 shadow-primary/20"
                  : "bg-warning/15 text-warning ring-warning/30 shadow-warning/20",
              )}
            >
              <Briefcase className="h-4 w-4" strokeWidth={2} />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold tracking-tight font-display leading-none">
                Portfolio
              </h2>
              <p className="mt-1 text-[10px] text-muted-foreground font-body leading-none">
                {isPaper
                  ? "Paper ledger · cash + positions + est. rewards"
                  : "Live equity · cash + positions + est. rewards"}
              </p>
            </div>
          </div>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ring-1 shrink-0 shadow-sm",
              neutral
                ? "bg-success/12 text-success ring-success/30 shadow-success/10"
                : "bg-warning/12 text-warning ring-warning/30 shadow-warning/10",
            )}
          >
            {neutral ? <ShieldCheck className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
            {neutral ? "Balanced" : "Exposed"}
          </span>
        </header>

        {/* Glow equity hero */}
        <div
          className={cn(
            "relative overflow-hidden rounded-2xl border px-3.5 py-3.5 sm:px-4 sm:py-4",
            profitUp
              ? "border-success/25 bg-gradient-to-br from-success/[0.12] via-background/50 to-primary/[0.08]"
              : "border-destructive/25 bg-gradient-to-br from-destructive/[0.10] via-background/50 to-background/40",
          )}
        >
          {/* Inner glow orbs */}
          <div
            className={cn(
              "pointer-events-none absolute -right-6 -top-8 h-28 w-28 rounded-full blur-2xl opacity-50",
              profitUp ? "bg-success/40" : "bg-destructive/30",
            )}
          />
          <div
            className={cn(
              "pointer-events-none absolute -left-8 bottom-0 h-20 w-20 rounded-full blur-2xl opacity-30",
              isPaper ? "bg-primary/35" : "bg-warning/30",
            )}
          />
          <div
            className={cn(
              "pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent to-transparent",
              profitUp ? "via-success/50" : "via-destructive/40",
            )}
          />

          <div className="relative flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground font-display">
                <CircleDollarSign
                  className={cn(
                    "h-3.5 w-3.5",
                    profitUp ? "text-success" : "text-destructive",
                  )}
                />
                Total equity
                <Sparkles className="h-3 w-3 text-muted-foreground/60" />
              </div>
              <div className="mt-2 flex flex-wrap items-baseline gap-2">
                <span
                  className={cn(
                    "text-2xl sm:text-[2rem] font-num tracking-tight leading-none tabular-nums font-bold drop-shadow-sm",
                    profitUp ? "text-foreground" : "text-foreground",
                  )}
                  style={{
                    textShadow: profitUp
                      ? "0 0 28px color-mix(in oklch, var(--success) 35%, transparent)"
                      : "0 0 24px color-mix(in oklch, var(--destructive) 28%, transparent)",
                  }}
                >
                  {fmtUsd(p.equity)}
                </span>
                {p.startingBalance > 0 && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-num font-bold ring-1 shadow-sm",
                      roiUp
                        ? "bg-success/15 text-success ring-success/30 shadow-success/20"
                        : "bg-destructive/15 text-destructive ring-destructive/30 shadow-destructive/20",
                    )}
                  >
                    {roiUp ? (
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowDownRight className="h-3.5 w-3.5" />
                    )}
                    {fmtPct(p.roi)}
                  </span>
                )}
              </div>
              {p.startingBalance > 0 && (
                <p
                  className={cn(
                    "mt-2 text-[11px] font-num font-semibold tabular-nums",
                    profitUp ? "text-success" : "text-destructive",
                  )}
                >
                  {fmtSignedUsd(vsSeed)}{" "}
                  <span className="font-normal text-muted-foreground">
                    vs seed {fmtUsd(p.startingBalance)}
                  </span>
                </p>
              )}
            </div>

            {p.startingBalance > 0 && (
              <div
                className={cn(
                  "text-right shrink-0 rounded-xl px-3 py-2 ring-1 backdrop-blur-sm shadow-md",
                  profitUp
                    ? "bg-success/10 ring-success/25 shadow-success/15"
                    : "bg-destructive/10 ring-destructive/25 shadow-destructive/15",
                )}
              >
                <div className="text-[9px] uppercase tracking-wider text-muted-foreground font-display">
                  Profit
                </div>
                <div
                  className={cn(
                    "mt-0.5 text-base sm:text-lg font-num tabular-nums font-bold",
                    profitUp ? "text-success" : "text-destructive",
                  )}
                >
                  {fmtSignedUsd(vsSeed)}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Metric grid */}
        <div className="grid grid-cols-2 gap-2">
          <MetricCard icon={Banknote} label="Cash" value={fmtUsd(p.cash)} hint="Free to trade" glow="primary" />
          <MetricCard
            icon={Layers}
            label="In market"
            value={fmtUsd(p.marketValue)}
            hint={p.positionCount > 0 ? `${p.positionCount} positions` : "Flat"}
            glow="warning"
          />
          <MetricCard
            icon={TrendingUp}
            label={isPaper ? "Today" : "Unrealized"}
            value={fmtSignedUsd(todayVal)}
            hint={isPaper ? "Realized day" : "Mark PnL"}
            tone={todayUp ? "success" : "danger"}
            glow={todayUp ? "success" : "danger"}
          />
          <MetricCard
            icon={isPaper ? Target : Gift}
            label={isPaper ? "Win rate" : "Rewards"}
            value={
              isPaper
                ? p.winRate != null
                  ? `${p.winRate.toFixed(0)}%`
                  : "—"
                : fmtUsd(p.rewards)
            }
            hint={
              isPaper
                ? p.sellCount > 0
                  ? `${p.sellCount} closes`
                  : "No closes"
                : "LP bucket"
            }
            glow="primary"
          />
        </div>

        {/* Allocation bar */}
        <div className="mt-auto relative overflow-hidden space-y-2 rounded-2xl border border-border/50 bg-background/40 px-3 py-2.5 backdrop-blur-sm">
          <div
            className={cn(
              "pointer-events-none absolute -right-4 top-0 h-16 w-16 rounded-full blur-2xl opacity-25",
              isPaper ? "bg-primary/40" : "bg-warning/35",
            )}
          />
          <div className="relative flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
              <PieChart className="h-3.5 w-3.5" />
              Allocation
            </div>
            <span className="text-[10px] font-num text-muted-foreground tabular-nums">
              {fmtUsd(p.equity)}
            </span>
          </div>
          <div className="relative flex h-2.5 w-full overflow-hidden rounded-full bg-muted/60 ring-1 ring-border/30 shadow-inner">
            {cashPct > 0.5 && (
              <div
                className="h-full bg-primary shadow-[0_0_12px_color-mix(in_oklch,var(--primary)_50%,transparent)]"
                style={{ width: `${cashPct}%` }}
                title={`Cash ${fmtUsd(cash)}`}
              />
            )}
            {mktPct > 0.5 && (
              <div
                className="h-full bg-warning shadow-[0_0_12px_color-mix(in_oklch,var(--warning)_45%,transparent)]"
                style={{ width: `${mktPct}%` }}
                title={`Market ${fmtUsd(inMarket)}`}
              />
            )}
            {rewPct > 0.5 && (
              <div
                className="h-full bg-muted-foreground/50"
                style={{ width: `${rewPct}%` }}
                title={`Rewards ${fmtUsd(rewards)}`}
              />
            )}
          </div>
          <div className="relative grid grid-cols-3 gap-1.5 text-[10px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-primary shadow-[0_0_6px_var(--primary)]" />
              Cash {cashPct.toFixed(0)}%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-warning shadow-[0_0_6px_var(--warning)]" />
              Market {mktPct.toFixed(0)}%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />
              Rewards {rewPct.toFixed(0)}%
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  hint,
  tone,
  glow = "primary",
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  hint: string;
  tone?: "success" | "danger";
  glow?: "primary" | "warning" | "success" | "danger";
}) {
  const glowCls =
    glow === "success"
      ? "bg-success/20"
      : glow === "danger"
        ? "bg-destructive/20"
        : glow === "warning"
          ? "bg-warning/20"
          : "bg-primary/15";

  const iconCls =
    tone === "success"
      ? "bg-success/15 text-success ring-success/30"
      : tone === "danger"
        ? "bg-destructive/15 text-destructive ring-destructive/30"
        : glow === "warning"
          ? "bg-warning/12 text-warning ring-warning/25"
          : "bg-primary/12 text-primary ring-primary/25";

  return (
    <div className="relative overflow-hidden rounded-xl border border-border/50 bg-background/40 px-2.5 py-2.5 backdrop-blur-sm transition-colors hover:border-border/70 hover:bg-background/55">
      <div
        className={cn(
          "pointer-events-none absolute -right-3 -top-3 h-12 w-12 rounded-full blur-xl opacity-50",
          glowCls,
        )}
      />
      <div className="relative flex items-start gap-2">
        <span
          className={cn(
            "grid h-8 w-8 shrink-0 place-items-center rounded-xl ring-1 shadow-sm",
            iconCls,
          )}
        >
          <Icon className="h-3.5 w-3.5" strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
            {label}
          </div>
          <div
            className={cn(
              "mt-0.5 text-base sm:text-[1.05rem] font-num leading-tight truncate tabular-nums font-bold",
              tone === "success" && "text-success",
              tone === "danger" && "text-destructive",
              !tone && "text-foreground",
            )}
          >
            {value}
          </div>
          <div className="mt-0.5 text-[9px] text-muted-foreground truncate font-body">{hint}</div>
        </div>
      </div>
    </div>
  );
}
