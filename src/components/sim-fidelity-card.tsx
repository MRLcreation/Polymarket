// Simulation Fidelity — short pro desk readout of how REAL paper results are.
// All green ≈ numbers transfer 1:1 to live Polymarket trading.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Crosshair,
  Gift,
  Loader2,
  Radar,
  ShieldCheck,
  ShieldQuestion,
  Sparkles,
  Target,
} from "lucide-react";
import { getPaperFidelity } from "@/lib/paper-trading.functions";
import { cn } from "@/lib/utils";

type CheckOk = boolean | null;

type FidelityRow = {
  key: string;
  label: string;
  short: string;
  ok: CheckOk;
  text: string;
  detail: string;
  icon: React.ReactNode;
};

export function SimFidelityCard() {
  const fetchFidelity = useServerFn(getPaperFidelity);
  const q = useQuery({
    queryKey: ["paper-fidelity"],
    queryFn: () => fetchFidelity({}),
    refetchInterval: 15_000,
    staleTime: 8_000,
    placeholderData: (prev) => prev,
  });

  const d = q.data;
  const f = d?.fidelity ?? null;
  const easy = d?.easyFills ?? false;
  const totalBooks = (f?.booksReal ?? 0) + (f?.booksSynthetic ?? 0);
  const realPct =
    totalBooks > 0 ? Math.round(((f?.booksReal ?? 0) / totalBooks) * 100) : null;

  const rows: FidelityRow[] = useMemo(
    () => [
      {
        key: "fill",
        label: "Fill engine",
        short: "Fills",
        ok: !easy,
        text: easy ? "EASY demo" : "Maker",
        detail: easy
          ? "Force-fills — results will not transfer to live."
          : "Strict-cross maker quotes on real books.",
        icon: <Crosshair className="h-3 w-3" />,
      },
      {
        key: "books",
        label: "Order books",
        short: "Books",
        ok: realPct == null ? null : realPct >= 90,
        text:
          realPct == null
            ? "No tick"
            : `${realPct}% real`,
        detail:
          realPct == null
            ? "Start the paper bot to pull live books."
            : `${f!.booksReal} real / ${f!.booksSynthetic} synth`,
        icon: <BookOpen className="h-3 w-3" />,
      },
      {
        key: "mids",
        label: "Market prices",
        short: "Mids",
        ok: d?.midsLive ?? null,
        text: d?.midsLive ? "Live" : "Frozen",
        detail: d?.midsLive
          ? "Midpoints resync from Polymarket."
          : "Stored mids may go stale without service key.",
        icon: <Activity className="h-3 w-3" />,
      },
      {
        key: "rewards",
        label: "LP rewards",
        short: "LP",
        ok: !easy,
        text: easy ? "Cash demo" : "Model",
        detail: "Local LP model — not venue payouts.",
        icon: <Gift className="h-3 w-3" />,
      },
      {
        key: "maker",
        label: "Maker quotes",
        short: "Maker",
        ok:
          f?.maker == null
            ? null
            : f.maker.restingOrders > 0 ||
                f.maker.makerFills > 0 ||
                f.maker.quotesPosted > 0
              ? true
              : null,
        text:
          f?.maker == null
            ? "No tick"
            : `${f.maker.restingOrders}r · ${f.maker.makerFills}f`,
        detail: f?.maker
          ? `Posted ${f.maker.quotesPosted} · filled ${f.maker.makerFills} · cancelled ${f.maker.cancelled}`
          : "Waiting for first paper tick.",
        icon: <Target className="h-3 w-3" />,
      },
    ],
    [easy, realPct, f, d?.midsLive],
  );

  const known = rows.filter((r) => r.ok !== null);
  const passCount = known.filter((r) => r.ok === true).length;
  const failCount = known.filter((r) => r.ok === false).length;
  const pendingCount = rows.length - known.length;
  const scorePct =
    known.length > 0 ? Math.round((passCount / known.length) * 100) : null;

  const allGreen = known.length > 0 && failCount === 0 && pendingCount === 0;
  const hasWarn = failCount > 0;
  const overall =
    q.isLoading && !d
      ? "loading"
      : allGreen
        ? "transfer"
        : hasWarn
          ? "warn"
          : "partial";

  return (
    <section className="relative isolate z-0 h-full overflow-hidden rounded-2xl border border-primary/25 bg-gradient-to-br from-primary/[0.10] via-card/85 to-card/50 shadow-xl">
      <div className="pointer-events-none absolute -top-14 -right-10 h-36 w-36 rounded-full bg-primary/20 blur-3xl opacity-50" />

      <div className="relative p-3 sm:p-3.5 space-y-3 h-full flex flex-col">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary ring-1 ring-primary/30">
              <Radar className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold tracking-tight text-foreground">
                Simulation Fidelity
              </h2>
              <p className="text-[10px] text-muted-foreground leading-snug">
                How real paper is · all green ≈ 1:1 live
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {overall === "loading" ? (
              <StatusChip tone="muted" icon={<Loader2 className="h-3 w-3 animate-spin" />}>
                …
              </StatusChip>
            ) : overall === "transfer" ? (
              <StatusChip tone="success" icon={<ShieldCheck className="h-3 w-3" />}>
                Ready
              </StatusChip>
            ) : overall === "warn" ? (
              <StatusChip tone="warning" icon={<AlertTriangle className="h-3 w-3" />}>
                Degraded
              </StatusChip>
            ) : (
              <StatusChip tone="primary" icon={<Sparkles className="h-3 w-3" />}>
                Partial
              </StatusChip>
            )}
            <span className="rounded-full bg-background/40 px-2 py-0.5 text-[10px] font-num ring-1 ring-border/50 text-foreground">
              {scorePct != null ? `${scorePct}%` : "—"}
            </span>
          </div>
        </div>

        {/* Score bar + pass count */}
        <div className="rounded-xl border border-border/45 bg-background/30 px-2.5 py-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px]">
            <span className="text-muted-foreground">
              <span className="font-semibold text-success tabular-nums">{passCount}</span>
              /{rows.length} pass
              {failCount > 0 && (
                <span className="text-warning"> · {failCount} warn</span>
              )}
              {pendingCount > 0 && (
                <span className="text-muted-foreground"> · {pendingCount} pending</span>
              )}
            </span>
            {f && (
              <span className="font-num text-muted-foreground tabular-nums">
                {new Date(f.at).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}
              </span>
            )}
          </div>
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted/60">
            {rows.map((r) => (
              <div
                key={r.key}
                className={cn(
                  "h-full flex-1 first:rounded-l-full last:rounded-r-full",
                  r.ok === true && "bg-success",
                  r.ok === false && "bg-warning",
                  r.ok === null && "bg-muted-foreground/25",
                )}
                title={`${r.label}: ${r.ok === true ? "OK" : r.ok === false ? "Warn" : "Pending"}`}
              />
            ))}
          </div>
        </div>

        {/* Compact checks — 5 chips */}
        <div className="grid grid-cols-5 gap-1 sm:gap-1.5 flex-1 content-start">
          {rows.map((r) => (
            <CheckChip key={r.key} row={r} />
          ))}
        </div>

        {/* Last tick metrics */}
        {f ? (
          <div className="grid grid-cols-4 gap-1 sm:gap-1.5 border-t border-border/40 pt-2 mt-auto">
            <Mini label="Merged" value={String(f.mergedPairs)} />
            <Mini label="Settled" value={String(f.settledPositions)} />
            <Mini label="Placed" value={String(f.placed)} />
            <Mini label="Fills" value={String(f.fills)} />
          </div>
        ) : !q.isLoading ? (
          <div className="border-t border-border/40 pt-2 mt-auto text-[10px] text-muted-foreground leading-snug">
            No tick yet — press <span className="font-semibold text-foreground">Start</span> on Paper
            Bot Control.
          </div>
        ) : (
          <div className="border-t border-border/40 pt-2 mt-auto flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Checking…
          </div>
        )}
      </div>
    </section>
  );
}

function StatusChip({
  children,
  tone,
  icon,
}: {
  children: React.ReactNode;
  tone: "success" | "warning" | "primary" | "muted";
  icon: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ring-1",
        tone === "success" && "bg-success/12 text-success ring-success/30",
        tone === "warning" && "bg-warning/12 text-warning ring-warning/30",
        tone === "primary" && "bg-primary/12 text-primary ring-primary/30",
        tone === "muted" && "bg-muted/50 text-muted-foreground ring-border/60",
      )}
    >
      {icon}
      {children}
    </span>
  );
}

function CheckChip({ row }: { row: FidelityRow }) {
  const ok = row.ok;
  return (
    <div
      title={`${row.label}: ${row.text}\n${row.detail}`}
      className={cn(
        "rounded-lg border px-1 py-1.5 sm:px-1.5 sm:py-2 text-center transition-colors",
        ok === true && "border-success/30 bg-success/8",
        ok === false && "border-warning/35 bg-warning/8",
        ok === null && "border-border/45 bg-background/30",
      )}
    >
      <div className="flex justify-center mb-0.5">
        {ok === true ? (
          <CheckCircle2 className="h-3 w-3 text-success" />
        ) : ok === false ? (
          <AlertTriangle className="h-3 w-3 text-warning" />
        ) : (
          <ShieldQuestion className="h-3 w-3 text-muted-foreground" />
        )}
      </div>
      <div className="text-[8px] sm:text-[9px] font-semibold uppercase tracking-wider text-muted-foreground truncate">
        {row.short}
      </div>
      <div
        className={cn(
          "mt-0.5 text-[9px] sm:text-[10px] font-bold leading-tight truncate",
          ok === true && "text-success",
          ok === false && "text-warning",
          ok === null && "text-muted-foreground",
        )}
      >
        {row.text}
      </div>
    </div>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border/40 bg-background/25 px-1.5 py-1 text-center">
      <div className="text-[8px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="text-xs font-num leading-tight">{value}</div>
    </div>
  );
}
