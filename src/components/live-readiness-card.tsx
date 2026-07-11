import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  X,
  Zap,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  liveTradingReadiness,
  startLiveTradingEngines,
  type ReadinessCheck,
} from "@/lib/live-trading.functions";
import { cn } from "@/lib/utils";

export function LiveReadinessCard({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const readiness = useServerFn(liveTradingReadiness);
  const startEngines = useServerFn(startLiveTradingEngines);
  const [open, setOpen] = useState(false);

  const q = useQuery({
    queryKey: ["live-trading-readiness"],
    queryFn: () => readiness(),
    // Server caches ~28s; client polls less aggressively so Live desk stays snappy
    refetchInterval: 45_000,
    staleTime: 25_000,
    placeholderData: (prev) => prev,
    retry: 1,
  });

  const startMut = useMutation({
    mutationFn: () => startEngines({ data: {} }),
    onSuccess: (res) => {
      toast.success(`Live bot started on ${res.started} wallet(s)`);
      void qc.invalidateQueries({
        predicate: (q) => {
          const k = q.queryKey[0];
          return (
            k === "live-trading-readiness" ||
            k === "bot-preflight" ||
            k === "bot-status" ||
            k === "live-autopilot-status" ||
            k === "wallets"
          );
        },
      });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const data = q.data;
  const ready = data?.ready ?? false;
  const needsStart = !!data && data.wallets.withKey > 0 && data.wallets.running === 0;
  const noLiveWallets = !!data && data.wallets.total === 0;
  const failedCritical =
    data?.checks.filter((c) => c.severity === "critical" && !c.ok).length ?? 0;
  const pct = data
    ? Math.round((data.score.done / Math.max(1, data.score.total)) * 100)
    : 0;

  // Show top critical blockers in collapsed header (no expand needed for main issue)
  const topBlock =
    data?.checks.find((c) => !c.ok && c.severity === "critical") ??
    data?.checks.find((c) => !c.ok) ??
    null;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <section
        className={cn(
          "relative isolate overflow-hidden rounded-2xl border shadow-xl",
          ready
            ? "border-success/30 bg-gradient-to-br from-success/[0.08] via-card/85 to-card/50"
            : "border-warning/30 bg-gradient-to-br from-warning/[0.10] via-card/85 to-card/50",
        )}
      >
        <div
          className={cn(
            "pointer-events-none absolute -top-14 -right-10 h-36 w-36 rounded-full blur-3xl opacity-40",
            ready ? "bg-success/20" : "bg-warning/20",
          )}
        />

        {/* Compact always-visible strip */}
        <div className="relative flex items-stretch min-w-0">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex flex-1 min-w-0 items-center gap-2.5 px-3 sm:px-3.5 py-3 text-left hover:bg-background/20 transition-colors"
            >
              <ChevronDown
                className={cn(
                  "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200",
                  open && "rotate-180",
                )}
              />
              <span
                className={cn(
                  "grid h-8 w-8 shrink-0 place-items-center rounded-lg ring-1",
                  ready
                    ? "bg-success/15 text-success ring-success/30"
                    : "bg-warning/15 text-warning ring-warning/30",
                )}
              >
                <Zap className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-semibold font-display text-foreground">
                    Live readiness
                  </span>
                  {data ? (
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ring-1 font-display",
                        ready
                          ? "bg-success/15 text-success ring-success/30"
                          : "bg-warning/15 text-warning ring-warning/35",
                      )}
                    >
                      {ready ? "Ready" : "Blocked"}
                    </span>
                  ) : q.isLoading ? (
                    <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" /> Checking…
                    </span>
                  ) : null}
                  {failedCritical > 0 && (
                    <span className="text-[10px] text-destructive font-semibold font-display">
                      {failedCritical} critical
                    </span>
                  )}
                </div>

                {data && (
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="text-[11px] font-num text-muted-foreground shrink-0">
                      {data.score.done}/{data.score.total}
                    </span>
                    <div className="h-1.5 w-16 sm:w-24 rounded-full bg-muted/70 overflow-hidden shrink-0">
                      <div
                        className={cn(
                          "h-full rounded-full transition-all",
                          ready ? "bg-success" : "bg-warning",
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="text-[10px] text-muted-foreground font-body truncate">
                      {data.wallets.eligible} ready · {data.wallets.running} run · {data.markets} mkts
                    </span>
                  </div>
                )}

                {/* One-line top issue when collapsed — avoids expand just to see the bug */}
                {!open && topBlock && !ready && (
                  <p className="text-[10px] text-muted-foreground font-body leading-snug line-clamp-1">
                    <span className="text-warning font-display font-semibold">{topBlock.label}:</span>{" "}
                    {topBlock.detail}
                  </p>
                )}

                {q.isError && !data && (
                  <span className="text-[11px] text-destructive">
                    {(q.error as Error)?.message ?? "Check failed"}
                  </span>
                )}
              </div>
            </button>
          </CollapsibleTrigger>

          <div className="flex items-center gap-1 pr-2 sm:pr-3 shrink-0 border-l border-border/40 pl-2">
            {needsStart && (
              <Button
                size="sm"
                className="h-8 gap-1 text-[11px] font-display hidden sm:inline-flex"
                disabled={startMut.isPending}
                onClick={(e) => {
                  e.stopPropagation();
                  startMut.mutate();
                }}
              >
                {startMut.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Start
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-8 w-8 p-0"
              onClick={(e) => {
                e.stopPropagation();
                void q.refetch();
              }}
              disabled={q.isFetching}
              title="Refresh readiness"
            >
              {q.isFetching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
            </Button>
          </div>
        </div>

        <CollapsibleContent>
          <div className="relative border-t border-border/40 px-3 sm:px-3.5 py-3 space-y-2.5">
            {q.isLoading && !data && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground py-1">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking live stack…
              </div>
            )}

            {q.isError && (
              <div className="rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {(q.error as Error)?.message ?? "Readiness check failed"}
              </div>
            )}

            {data && (
              <>
                {/* KPI strip */}
                <div className="grid grid-cols-4 gap-1.5">
                  <Mini label="Wallets" value={String(data.wallets.total)} />
                  <Mini label="Keyed" value={String(data.wallets.withKey)} />
                  <Mini label="Running" value={String(data.wallets.running)} accent={data.wallets.running > 0} />
                  <Mini
                    label="Eligible"
                    value={String(data.wallets.eligible)}
                    accent={data.wallets.eligible > 0}
                  />
                </div>

                {noLiveWallets && (
                  <div className="rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
                    <div className="font-semibold font-display text-foreground">No live wallets</div>
                    <p className="text-muted-foreground mt-0.5 font-body">
                      Open{" "}
                      <Link to="/wallets" className="text-primary font-semibold hover:underline">
                        Wallets
                      </Link>{" "}
                      → Import private key.
                    </p>
                  </div>
                )}

                {needsStart && (
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2.5">
                    <div className="text-xs min-w-0">
                      <div className="font-semibold font-display text-foreground">Engine off</div>
                      <div className="text-muted-foreground font-body mt-0.5">
                        Start sets engine_running on keyed live wallets.
                      </div>
                    </div>
                    <Button
                      size="sm"
                      className="h-8 gap-1.5 shrink-0 w-full sm:w-auto font-display"
                      disabled={startMut.isPending}
                      onClick={() => startMut.mutate()}
                    >
                      {startMut.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      Start Live Bot
                    </Button>
                  </div>
                )}

                {/* Checks — compact rows */}
                <ul className={cn("space-y-1", compact && "max-h-64 overflow-auto pr-0.5")}>
                  {data.checks.map((c) => (
                    <CheckRow key={c.key} check={c} />
                  ))}
                </ul>

                {data.blockers.length > 0 && (
                  <div className="rounded-xl border border-border/50 bg-background/30 px-3 py-2 space-y-1">
                    <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground font-display">
                      <ShieldAlert className="h-3 w-3" />
                      Wallet blockers
                    </div>
                    <ul className="space-y-0.5">
                      {data.blockers.slice(0, 6).map((b) => (
                        <li key={b.wallet_id} className="text-[11px] text-muted-foreground font-body break-words">
                          <span className="text-foreground font-display font-medium">{b.label}</span>
                          {" — "}
                          {b.reason}
                        </li>
                      ))}
                    </ul>
                    <div className="pt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-display">
                      <Link to="/wallets" className="text-primary font-semibold hover:underline">
                        Wallets →
                      </Link>
                      <Link to="/strategy" className="text-primary font-semibold hover:underline">
                        Strategy →
                      </Link>
                    </div>
                  </div>
                )}

                {!ready && (
                  <div className="rounded-xl border border-warning/35 bg-warning/5 px-3 py-2 flex flex-col gap-2 text-[11px] text-warning leading-snug">
                    <div className="flex gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span className="font-body">
                        Fix <strong className="font-display">critical</strong> items. CLOB V2 needs a{" "}
                        <strong className="font-display">deposit wallet</strong> (funder ≠ EOA) +
                        signature type 3 + pUSD on that deposit address — not your signing EOA alone.
                      </span>
                    </div>
                    <Link
                      to="/wallets"
                      className="ml-5 inline-flex w-fit items-center rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1 text-[11px] font-semibold font-display text-foreground hover:bg-warning/20 transition-colors"
                    >
                      Open Wallets → Live CLOB setup
                    </Link>
                  </div>
                )}

                <div className="text-[10px] text-muted-foreground font-body">
                  Checked {new Date(data.checkedAt).toLocaleTimeString()}
                  {q.isFetching ? " · refreshing…" : ""}
                </div>
              </>
            )}
          </div>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}

function Mini({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-xl border border-border/45 bg-background/35 px-2 py-1.5 min-w-0 text-center">
      <div className="text-[8px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div className={cn("mt-0.5 text-sm font-num", accent ? "text-warning" : "text-foreground")}>
        {value}
      </div>
    </div>
  );
}

function CheckRow({ check }: { check: ReadinessCheck }) {
  const Icon = check.ok ? Check : check.severity === "info" ? Check : X;
  return (
    <li
      className={cn(
        "flex items-start gap-2 rounded-xl border px-2.5 py-1.5",
        check.ok
          ? "border-success/20 bg-success/5"
          : check.severity === "warn"
            ? "border-warning/25 bg-warning/5"
            : check.severity === "info"
              ? "border-border/40 bg-muted/15"
              : "border-destructive/25 bg-destructive/5",
      )}
    >
      <span
        className={cn(
          "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full",
          check.ok
            ? "bg-success/20 text-success"
            : check.severity === "warn"
              ? "bg-warning/20 text-warning"
              : check.severity === "info"
                ? "bg-muted text-muted-foreground"
                : "bg-destructive/20 text-destructive",
        )}
      >
        <Icon className="h-2.5 w-2.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-medium font-display leading-tight">{check.label}</div>
        <div className="text-[10px] text-muted-foreground font-body leading-snug mt-0.5 break-words line-clamp-3">
          {check.detail}
        </div>
      </div>
    </li>
  );
}
