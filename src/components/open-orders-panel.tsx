// Limit-orders desk — every resting maker order across all markets, hedge
// orders surfaced explicitly, and real traded volume. All rows come straight
// from the orders/trades tables: nothing estimated, nothing synthesized.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ListOrdered, Loader2, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { fmtUsd } from "@/lib/portfolio";
import { cn } from "@/lib/utils";

type OpenOrderRow = {
  id: string;
  wallet_id: string;
  market_id: string | null;
  side: "BUY" | "SELL";
  outcome: string | null;
  price: number;
  size: number;
  filled: number | null;
  status: string;
  client_order_id: string | null;
  created_at: string;
  markets: { name?: string | null } | null;
};

/** Resting hedge orders carry a `hedge-` tag in their client id — they exist
 *  to complete an orphaned leg back into a never-lose set, and the operator
 *  must be able to SEE them working. */
function isHedge(o: OpenOrderRow): boolean {
  return (o.client_order_id ?? "").includes("hedge-");
}

export function OpenOrdersPanel({
  mode,
  className,
}: {
  mode: "paper" | "live";
  className?: string;
}) {
  const isPaper = mode === "paper";

  const q = useQuery({
    queryKey: ["open-orders-panel", mode],
    refetchInterval: 10_000,
    staleTime: 5_000,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return { orders: [] as OpenOrderRow[], labels: new Map<string, string>() };
      const { data: wallets } = await supabase
        .from("wallets")
        .select("id,label")
        .eq("user_id", auth.user.id)
        .eq("paper_mode", isPaper);
      const ids = (wallets ?? []).map((w) => w.id);
      if (ids.length === 0)
        return { orders: [] as OpenOrderRow[], labels: new Map<string, string>() };
      const labels = new Map((wallets ?? []).map((w) => [w.id, w.label]));

      const [{ data: orders }, { data: positions }] = await Promise.all([
        supabase
          .from("orders")
          .select(
            "id,wallet_id,market_id,side,outcome,price,size,filled,status,client_order_id,created_at,markets(name)",
          )
          .in("wallet_id", ids)
          .eq("paper", isPaper)
          .in("status", ["Open", "PartiallyFilled"])
          .order("created_at", { ascending: false })
          .limit(200),
        // Dollars ALREADY FILLED: open inventory at cost, straight from positions.
        supabase
          .from("positions")
          .select("outcome,quantity,avg_price")
          .in("wallet_id", ids)
          .eq("status", "open")
          .gt("quantity", 0),
      ]);
      let filledYesUsd = 0;
      let filledNoUsd = 0;
      for (const p of positions ?? []) {
        const cost = Number(p.quantity) * Number(p.avg_price);
        if ((p.outcome ?? "").toUpperCase() === "NO") filledNoUsd += cost;
        else filledYesUsd += cost;
      }
      // ONLY orders that are literally in the book right now: open status AND
      // unfilled quantity remaining. Fully-consumed or stale rows never reach
      // the count, the $ totals, or the list — display truth, no logic change.
      const live = ((orders ?? []) as unknown as OpenOrderRow[]).filter(
        (o) => Number(o.size) - Number(o.filled ?? 0) > 1e-9,
      );
      return { orders: live, labels, filledYesUsd, filledNoUsd };
    },
  });

  // Real traded volume, last 24h — paper fills from `trades`, live from
  // `external_fills`. Notional = price × size of every fill, both sides.
  const vol = useQuery({
    queryKey: ["open-orders-volume", mode],
    refetchInterval: 30_000,
    staleTime: 15_000,
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return { usd24h: 0, fills24h: 0 };
      const { data: wallets } = await supabase
        .from("wallets")
        .select("id")
        .eq("user_id", auth.user.id)
        .eq("paper_mode", isPaper);
      const ids = (wallets ?? []).map((w) => w.id);
      if (ids.length === 0) return { usd24h: 0, fills24h: 0 };
      const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
      if (isPaper) {
        const { data } = await supabase
          .from("trades")
          .select("price,size")
          .in("wallet_id", ids)
          .gte("created_at", since)
          .limit(2000);
        const rows = data ?? [];
        return {
          usd24h: rows.reduce((a, t) => a + Number(t.price) * Number(t.size), 0),
          fills24h: rows.length,
        };
      }
      const { data } = await supabase
        .from("external_fills")
        .select("price,size")
        .in("wallet_id", ids)
        .gte("filled_at", since)
        .limit(2000);
      const rows = data ?? [];
      return {
        usd24h: rows.reduce((a, t) => a + Number(t.price) * Number(t.size), 0),
        fills24h: rows.length,
      };
    },
  });

  useRealtimeInvalidate("orders", ["open-orders-panel", mode], { pollMs: 8_000 });
  useRealtimeInvalidate(isPaper ? "trades" : "external_fills", ["open-orders-volume", mode], {
    pollMs: 15_000,
  });

  const orders = q.data?.orders ?? [];
  const labels = q.data?.labels ?? new Map<string, string>();

  const totals = useMemo(() => {
    let notional = 0;
    let hedges = 0;
    let yesShares = 0;
    let noShares = 0;
    for (const o of orders) {
      const rem = Number(o.size) - Number(o.filled ?? 0);
      if (rem <= 0) continue;
      notional += rem * Number(o.price);
      if (isHedge(o)) hedges += 1;
      if ((o.outcome ?? "").toUpperCase() === "NO") noShares += rem;
      else yesShares += rem;
    }
    return { notional, hedges, yesShares, noShares };
  }, [orders]);

  return (
    <section
      className={cn(
        "relative isolate z-0 overflow-hidden rounded-2xl border shadow-sm flex flex-col min-h-0",
        "border-border/55 bg-card/90",
        className,
      )}
    >
      <div className="relative p-3 sm:p-3.5 flex flex-col min-h-0 flex-1 gap-2.5">
        {/* Header */}
        <header className="flex items-center justify-between gap-2 shrink-0 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
              <ListOrdered className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold tracking-tight font-display truncate">
                Limit orders
              </h2>
              <p className="text-[10px] text-muted-foreground leading-none mt-0.5">
                {isPaper ? "Paper" : "Live"} · resting maker quotes, hedges and traded volume
              </p>
            </div>
          </div>
          {q.isFetching && !q.isLoading && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground shrink-0" />
          )}
        </header>

        {/* KPIs — the operator's dollar questions, answered in dollars:
            how much is IN the books, how much has FILLED, hedges, volume. */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2 shrink-0">
          <Kpi
            label="$ in order books"
            value={fmtUsd(totals.notional)}
            sub={`${orders.length} open limit order${orders.length === 1 ? "" : "s"} · ${fmtQty(totals.yesShares)} YES / ${fmtQty(totals.noShares)} NO sh`}
          />
          <Kpi
            label="$ filled (inventory)"
            value={fmtUsd((q.data?.filledYesUsd ?? 0) + (q.data?.filledNoUsd ?? 0))}
            sub={`YES ${fmtUsd(q.data?.filledYesUsd ?? 0)} · NO ${fmtUsd(q.data?.filledNoUsd ?? 0)}`}
          />
          <Kpi
            label="Hedge orders"
            value={String(totals.hedges)}
            sub={totals.hedges > 0 ? "repairing orphaned legs" : "no orphans to repair"}
            accent={totals.hedges > 0 ? "warn" : undefined}
          />
          <Kpi
            label="Volume 24h"
            value={fmtUsd(vol.data?.usd24h ?? 0)}
            sub={`${vol.data?.fills24h ?? 0} fill${(vol.data?.fills24h ?? 0) === 1 ? "" : "s"}`}
          />
        </div>

        {/* Order blotter */}
        {q.isLoading ? (
          <div className="flex h-24 items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 bg-background/20 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading orders…
          </div>
        ) : orders.length === 0 ? (
          <div className="flex h-24 items-center justify-center rounded-xl border border-dashed border-border/60 bg-background/20 px-4 text-center text-xs text-muted-foreground">
            No resting limit orders — engines are idle, or every market was skipped by the
            safety gates this tick.
          </div>
        ) : (
          <div className="max-h-64 min-h-0 overflow-auto overscroll-contain rounded-xl border border-border/50 bg-background/20">
            <ul className="divide-y divide-border/35 text-xs">
              {orders.map((o) => {
                const rem = Number(o.size) - Number(o.filled ?? 0);
                if (rem <= 0) return null;
                const hedge = isHedge(o);
                const isNo = (o.outcome ?? "").toUpperCase() === "NO";
                return (
                  <li key={o.id} className="flex items-center gap-2 px-2.5 py-1.5 min-w-0">
                    <span
                      className={cn(
                        "inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-[9px] font-bold uppercase tracking-wider ring-1",
                        o.side === "SELL"
                          ? "bg-warning/12 text-warning ring-warning/25"
                          : isNo
                            ? "bg-destructive/12 text-destructive ring-destructive/25"
                            : "bg-success/12 text-success ring-success/25",
                      )}
                    >
                      {o.side} {o.outcome ?? "?"}
                    </span>
                    {hedge && (
                      <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-warning/15 px-1.5 text-[9px] font-bold uppercase tracking-wider text-warning ring-1 ring-warning/30">
                        <ShieldCheck className="h-3 w-3" /> Hedge
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate text-foreground/90">
                      {o.markets?.name ?? o.market_id ?? "—"}
                    </span>
                    <span className="hidden sm:inline shrink-0 max-w-[7rem] truncate text-[10px] text-muted-foreground">
                      {labels.get(o.wallet_id) ?? "—"}
                    </span>
                    <span className="shrink-0 font-num tabular-nums font-semibold">
                      {fmtQty(rem)} @ ${Number(o.price).toFixed(3)}
                    </span>
                    <span className="w-12 shrink-0 text-right font-num tabular-nums text-[10px] text-muted-foreground">
                      {ageLabel(Date.now() - new Date(o.created_at).getTime())}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function Kpi({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: "warn";
}) {
  return (
    <div className="rounded-xl border border-border/45 bg-background/40 px-2 sm:px-2.5 py-1.5 min-h-[3.1rem] flex flex-col justify-center min-w-0">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display truncate">
        {label}
      </div>
      <div
        className={cn(
          "mt-0.5 text-sm font-num font-semibold leading-tight tabular-nums truncate",
          accent === "warn" ? "text-warning" : "text-foreground",
        )}
        title={value}
      >
        {value}
      </div>
      {sub && (
        <div className="mt-0.5 text-[9px] text-muted-foreground font-body truncate" title={sub}>
          {sub}
        </div>
      )}
    </div>
  );
}

function fmtQty(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) >= 1000) return n.toFixed(0);
  if (Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
  return n.toFixed(1);
}

function ageLabel(ms: number): string {
  if (ms < 60_000) return `${Math.max(0, Math.floor(ms / 1000))}s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`;
  return `${Math.floor(ms / 86_400_000)}d`;
}
