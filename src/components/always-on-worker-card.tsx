import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Activity, Server, Clock, AlertTriangle, CheckCircle2 } from "lucide-react";
import { getBackgroundWorkerStatusFn } from "@/lib/background-worker.functions";
import { cn } from "@/lib/utils";

function ago(ts: number | null | undefined) {
  if (!ts) return "—";
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/**
 * Shows that trading continues on the backend without an open browser.
 */
export function AlwaysOnWorkerCard() {
  const fetchStatus = useServerFn(getBackgroundWorkerStatusFn);
  const q = useQuery({
    queryKey: ["background-worker-status"],
    queryFn: () => fetchStatus(),
    refetchInterval: 12_000,
    staleTime: 5_000,
    retry: 1,
  });

  const s = q.data;
  const running = !!s?.running;
  const paperOk = s?.paper?.ok !== false;
  const liveOk = s?.live?.ok !== false;

  return (
    <section
      className={cn(
        "relative overflow-hidden rounded-2xl border p-3.5 sm:p-4 shadow-sm",
        running
          ? "border-success/40 bg-gradient-to-br from-success/12 via-card/90 to-card/80 ring-1 ring-success/20"
          : "border-warning/40 bg-gradient-to-br from-warning/10 via-card/90 to-card/80 ring-1 ring-warning/15",
      )}
    >
      <div
        className={cn(
          "pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent to-transparent",
          running ? "via-success/70" : "via-warning/60",
        )}
      />

      <div className="relative flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3 min-w-0">
          <span
            className={cn(
              "grid h-11 w-11 shrink-0 place-items-center rounded-xl ring-1 shadow-sm",
              running
                ? "bg-success/20 text-success ring-success/40"
                : "bg-warning/15 text-warning ring-warning/35",
            )}
          >
            <Server className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold font-display tracking-tight">
                Always-on backend
              </h2>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ring-1",
                  running
                    ? "bg-success/15 text-success ring-success/35"
                    : "bg-warning/15 text-warning ring-warning/35",
                )}
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    running ? "bg-success animate-pulse" : "bg-warning",
                  )}
                />
                {running ? "Running" : "Not running"}
              </span>
            </div>
            <p className="mt-1 text-[11px] sm:text-xs text-muted-foreground leading-relaxed max-w-xl">
              {running
                ? "Close the browser anytime. Paper + Live engines keep trading on the server while Start is ON. Come back hours later to see fills and rewards."
                : "Browser autopilot alone stops when you close the tab. Start the backend worker so trading continues 24/7."}
            </p>
          </div>
        </div>

        {running ? (
          <div className="flex items-center gap-1.5 text-[10px] font-semibold text-success shrink-0">
            <CheckCircle2 className="h-3.5 w-3.5" />
            No browser needed
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-[10px] font-semibold text-warning shrink-0">
            <AlertTriangle className="h-3.5 w-3.5" />
            Tab-only mode
          </div>
        )}
      </div>

      <div className="relative mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
        <Stat
          icon={Activity}
          label="Paper tick"
          value={s?.paper ? ago(s.paper.at) : "waiting…"}
          sub={s?.paper?.summary ?? `every ${s?.intervals.paperSec ?? 45}s`}
          ok={paperOk}
        />
        <Stat
          icon={Activity}
          label="Live tick"
          value={s?.live ? ago(s.live.at) : "waiting…"}
          sub={s?.live?.summary ?? `every ${s?.intervals.liveSec ?? 30}s`}
          ok={liveOk}
        />
        <Stat
          icon={Clock}
          label="Worker host"
          value={s?.host ?? "—"}
          sub={
            running
              ? `up ${s?.startedAt ? ago(s.startedAt) : "—"} · embedded`
              : "set ENABLE_BACKGROUND_WORKER=true or npm run worker"
          }
          ok={running}
        />
      </div>

      {!running && (
        <div className="relative mt-3 rounded-xl border border-border/50 bg-background/40 px-3 py-2 text-[11px] text-muted-foreground leading-relaxed font-mono">
          npm run worker
          <span className="block mt-1 font-sans text-muted-foreground/90">
            Or set <code className="text-foreground">ENABLE_BACKGROUND_WORKER=true</code> in{" "}
            <code className="text-foreground">.env</code> and restart{" "}
            <code className="text-foreground">npm run dev</code> / Railway.
          </span>
        </div>
      )}

      {q.isError && (
        <p className="relative mt-2 text-[11px] text-destructive">
          Could not load worker status — server may still be starting.
        </p>
      )}
    </section>
  );
}

function Stat({
  icon: Icon,
  label,
  value,
  sub,
  ok,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  sub: string;
  ok: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border px-3 py-2.5 min-w-0",
        ok ? "border-border/50 bg-background/40" : "border-destructive/30 bg-destructive/5",
      )}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
          {label}
        </span>
        <Icon className={cn("h-3.5 w-3.5", ok ? "text-muted-foreground" : "text-destructive")} />
      </div>
      <div className="mt-1 text-sm font-semibold font-num tabular-nums truncate">{value}</div>
      <div className="text-[10px] text-muted-foreground mt-0.5 truncate" title={sub}>
        {sub}
      </div>
    </div>
  );
}
