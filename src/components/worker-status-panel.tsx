import { useQuery } from "@tanstack/react-query";
import { Activity, AlertCircle, CheckCircle2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { PanelCard } from "@/components/stat-card";
import { cn } from "@/lib/utils";

type Row = {
  wallet_id: string;
  last_seen: string;
  version: string | null;
  host: string | null;
  orders_placed_1h: number;
  fills_1h: number;
  errors_1h: number;
  wallets: { label: string; address: string } | null;
};

function fmtAgo(iso: string) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function WorkerStatusPanel() {
  useRealtimeInvalidate("worker_heartbeats", ["worker-heartbeats"]);

  const { data: rows = [], isLoading, isError, error } = useQuery({
    queryKey: ["worker-heartbeats"],
    refetchInterval: 15_000,
    staleTime: 8_000,
    retry: 1,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("worker_heartbeats")
        .select("wallet_id,last_seen,version,host,orders_placed_1h,fills_1h,errors_1h,wallets(label,address)")
        .order("last_seen", { ascending: false });
      // Table missing / RLS — show empty, don't crash Strategy page
      if (error) {
        if (/does not exist|permission|schema cache/i.test(error.message)) return [] as Row[];
        throw new Error(error.message);
      }
      return (data ?? []) as unknown as Row[];
    },
  });

  return (
    <PanelCard
      title="Worker Status"
      subtitle="Live heartbeats from external Node workers (POST /api/public/heartbeat)"
    >
      {isError ? (
        <div className="text-sm text-destructive">
          {(error as Error)?.message ?? "Could not load worker heartbeats"}
        </div>
      ) : isLoading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/60 p-4 text-sm text-muted-foreground">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4" />
            No worker has reported yet. Have your worker POST to{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">/api/public/heartbeat</code>{" "}
            with header <code className="rounded bg-muted px-1.5 py-0.5 text-xs">x-worker-signature</code>{" "}
            (HMAC-SHA256 of the body using POLYMARKET_WORKER_SECRET).
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => {
            const ageMs = Date.now() - new Date(r.last_seen).getTime();
            const stale = ageMs > 2 * 60_000;
            const dead = ageMs > 10 * 60_000;
            return (
              <div
                key={r.wallet_id}
                className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={cn(
                      "h-2 w-2 rounded-full flex-shrink-0",
                      dead ? "bg-destructive" : stale ? "bg-warning" : "bg-success animate-pulse"
                    )}
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{r.wallets?.label ?? "—"}</div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      {r.host ?? "unknown host"} · v{r.version ?? "?"} · {fmtAgo(r.last_seen)}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-4 text-xs tabular-nums">
                  <span className="text-muted-foreground">orders <span className="text-foreground font-medium">{r.orders_placed_1h}</span></span>
                  <span className="text-muted-foreground">fills <span className="text-foreground font-medium">{r.fills_1h}</span></span>
                  <span className={cn("inline-flex items-center gap-1", r.errors_1h > 0 ? "text-destructive" : "text-muted-foreground")}>
                    {r.errors_1h > 0 ? <AlertCircle className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
                    err <span className="font-medium">{r.errors_1h}</span>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </PanelCard>
  );
}
