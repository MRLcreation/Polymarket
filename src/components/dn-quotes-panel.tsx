import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { PanelCard } from "@/components/stat-card";
import { cn } from "@/lib/utils";
import { ArrowDownToLine, ArrowUpToLine, RefreshCw, XCircle, CheckCircle2 } from "lucide-react";

type Props = {
  marketId: string | null;
  midpoint: number;
  bestBid?: number;
  bestAsk?: number;
  /** Header trading mode — only show that mode's wallets/orders */
  mode?: "paper" | "live";
};

type OrderRow = {
  id: string;
  wallet_id: string;
  market_id: string;
  side: "BUY" | "SELL";
  outcome: "YES" | "NO" | null;
  price: number;
  size: number;
  filled: number | null;
  status: string;
  paper: boolean | null;
  created_at: string;
  updated_at: string;
};

type EventKind = "placed" | "cancelled" | "filled" | "replaced";
type EventItem = {
  id: string;
  kind: EventKind;
  side: "BUY" | "SELL";
  outcome: "YES" | "NO" | null;
  price: number;
  size: number;
  at: number;
  wallet: string;
};

export function DeltaNeutralQuotesPanel({
  marketId,
  midpoint,
  bestBid,
  bestAsk,
  mode,
}: Props) {
  const qc = useQueryClient();
  const isPaperMode = mode === "paper";
  const isLiveMode = mode === "live";

  // Pull current user's DN wallets; respect header paper/live when set.
  const wallets = useQuery({
    queryKey: ["dn-wallets", mode ?? "all"],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [] as { id: string; label: string; mode: string; paper_mode: boolean }[];
      let q = supabase
        .from("wallets")
        .select("id,label,paper_mode,strategy_settings(mode)")
        .eq("user_id", auth.user.id)
        .eq("status", "active");
      if (isPaperMode) q = q.eq("paper_mode", true);
      if (isLiveMode) q = q.eq("paper_mode", false);
      const { data } = await q;
      return (data ?? []).map((w) => {
        const ss = (w as any).strategy_settings;
        const row = Array.isArray(ss) ? ss[0] : ss;
        return {
          id: w.id,
          label: w.label,
          mode: row?.mode ?? "delta_neutral",
          paper_mode: !!w.paper_mode,
        };
      });
    },
    refetchInterval: 30_000,
  });

  const dnWalletIds = useMemo(
    () => new Set((wallets.data ?? []).filter((w) => w.mode === "delta_neutral").map((w) => w.id)),
    [wallets.data],
  );
  const walletLabel = useMemo(() => {
    const m = new Map<string, string>();
    (wallets.data ?? []).forEach((w) => m.set(w.id, w.label));
    return m;
  }, [wallets.data]);

  // Open DN quotes for the selected market.
  const openOrders = useQuery({
    queryKey: ["dn-open-orders", marketId, mode ?? "all"],
    enabled: !!marketId,
    refetchInterval: 6_000,
    queryFn: async () => {
      if (!marketId) return [] as OrderRow[];
      let q = supabase
        .from("orders")
        .select("id,wallet_id,market_id,side,outcome,price,size,filled,status,paper,created_at,updated_at")
        .eq("market_id", marketId)
        .in("status", ["Open", "PartiallyFilled", "Pending"])
        .order("price", { ascending: false })
        .limit(60);
      if (isPaperMode) q = q.eq("paper", true);
      if (isLiveMode) q = q.eq("paper", false);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as OrderRow[];
    },
  });
  useRealtimeInvalidate("orders", ["dn-open-orders", marketId ?? "", mode ?? "all"], {
    pollMs: 4_000,
  });

  const dnOpen = useMemo(
    () =>
      (openOrders.data ?? []).filter((o) => {
        if (!dnWalletIds.has(o.wallet_id)) return false;
        if (isLiveMode && o.paper) return false;
        if (isPaperMode && o.paper === false) return false;
        return true;
      }),
    [openOrders.data, dnWalletIds, isLiveMode, isPaperMode],
  );
  const yesBids = dnOpen.filter((o) => o.outcome === "YES" && o.side === "BUY");
  const noBids = dnOpen.filter((o) => o.outcome === "NO" && o.side === "BUY");
  const yesAsks = dnOpen.filter((o) => o.outcome === "YES" && o.side === "SELL");

  // Live event stream — order INSERT/UPDATE for this market, classified.
  const [events, setEvents] = useState<EventItem[]>([]);
  const recentCancels = useRef<Map<string, number>>(new Map()); // wallet+outcome+side -> ts of last cancel
  useEffect(() => {
    if (!marketId) return;
    const channel = supabase
      .channel(`dn-events-${marketId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "orders", filter: `market_id=eq.${marketId}` },
        (payload) => {
          const o = payload.new as OrderRow;
          if (!dnWalletIds.has(o.wallet_id)) return;
          if (isLiveMode && o.paper) return;
          if (isPaperMode && o.paper === false) return;
          const key = `${o.wallet_id}:${o.outcome}:${o.side}`;
          const cancelledAt = recentCancels.current.get(key);
          const isReplace = cancelledAt && Date.now() - cancelledAt < 4_000;
          if (isReplace) recentCancels.current.delete(key);
          push({
            id: `${o.id}-i`,
            kind: isReplace ? "replaced" : "placed",
            side: o.side,
            outcome: o.outcome,
            price: Number(o.price),
            size: Number(o.size),
            at: Date.now(),
            wallet: walletLabel.get(o.wallet_id) ?? "—",
          });
          qc.invalidateQueries({ queryKey: ["dn-open-orders", marketId] });
        },
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "orders", filter: `market_id=eq.${marketId}` },
        (payload) => {
          const o = payload.new as OrderRow;
          const old = payload.old as OrderRow;
          if (!dnWalletIds.has(o.wallet_id)) return;
          if (isLiveMode && o.paper) return;
          if (isPaperMode && o.paper === false) return;
          if (old.status !== o.status && o.status === "Cancelled") {
            const key = `${o.wallet_id}:${o.outcome}:${o.side}`;
            recentCancels.current.set(key, Date.now());
            push({
              id: `${o.id}-c`,
              kind: "cancelled",
              side: o.side,
              outcome: o.outcome,
              price: Number(o.price),
              size: Number(o.size),
              at: Date.now(),
              wallet: walletLabel.get(o.wallet_id) ?? "—",
            });
          } else if (Number(o.filled ?? 0) > Number(old.filled ?? 0)) {
            push({
              id: `${o.id}-f-${o.filled}`,
              kind: "filled",
              side: o.side,
              outcome: o.outcome,
              price: Number(o.price),
              size: Number(o.filled ?? 0) - Number(old.filled ?? 0),
              at: Date.now(),
              wallet: walletLabel.get(o.wallet_id) ?? "—",
            });
          }
          qc.invalidateQueries({ queryKey: ["dn-open-orders", marketId] });
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketId, dnWalletIds, walletLabel]);

  function push(e: EventItem) {
    setEvents((prev) => [e, ...prev].slice(0, 40));
  }

  const stats = useMemo(() => {
    let placed = 0, replaced = 0, cancelled = 0, filled = 0;
    const cutoff = Date.now() - 60_000;
    for (const e of events) {
      if (e.at < cutoff) continue;
      if (e.kind === "placed") placed++;
      else if (e.kind === "replaced") replaced++;
      else if (e.kind === "cancelled") cancelled++;
      else if (e.kind === "filled") filled++;
    }
    return { placed, replaced, cancelled, filled };
  }, [events]);

  return (
    <PanelCard
      title="Delta-Neutral Quote Monitor"
      subtitle={
        marketId
          ? `${dnOpen.length} open DN quotes · mid $${midpoint.toFixed(4)} · last 60s — placed ${stats.placed} · replaced ${stats.replaced} · cancelled ${stats.cancelled} · filled ${stats.filled}`
          : "Select a market to watch passive bid/ask quotes and cancel-replace events"
      }
    >
      {!marketId ? (
        <div className="text-sm text-muted-foreground">No market selected.</div>
      ) : dnWalletIds.size === 0 ? (
        <div className="text-sm text-muted-foreground">
          No delta-neutral wallets found. Switch a wallet's mode to <span className="font-semibold">delta_neutral</span> on the Strategy page to see quotes here.
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
          <div className="space-y-3">
            <QuoteLadder
              title="YES bids (BUY YES)"
              tone="bid"
              quotes={yesBids}
              walletLabel={walletLabel}
              reference={bestBid}
              refLabel="best bid"
            />
            <QuoteLadder
              title="NO bids (≈ SELL YES)"
              tone="ask"
              quotes={noBids}
              walletLabel={walletLabel}
              reference={bestAsk ? 1 - bestAsk : undefined}
              refLabel="1 − best ask"
            />
            {yesAsks.length > 0 && (
              <QuoteLadder
                title="YES asks (SELL YES — exits)"
                tone="ask"
                quotes={yesAsks}
                walletLabel={walletLabel}
                reference={bestAsk}
                refLabel="best ask"
              />
            )}
          </div>
          <EventFeed events={events} />
        </div>
      )}
    </PanelCard>
  );
}

function QuoteLadder({
  title,
  tone,
  quotes,
  walletLabel,
  reference,
  refLabel,
}: {
  title: string;
  tone: "bid" | "ask";
  quotes: OrderRow[];
  walletLabel: Map<string, string>;
  reference?: number;
  refLabel: string;
}) {
  const sorted = [...quotes].sort((a, b) => Number(b.price) - Number(a.price));
  const maxSize = Math.max(1, ...sorted.map((q) => Number(q.size) - Number(q.filled ?? 0)));
  return (
    <div className="rounded-lg border border-border/60 bg-card/40">
      <div className="flex items-center justify-between border-b border-border/60 px-3 py-2 text-[11px] uppercase tracking-wider text-muted-foreground">
        <span className={cn("font-semibold", tone === "bid" ? "text-bid" : "text-ask")}>{title}</span>
        <span className="font-num">
          {refLabel} {reference != null ? `$${reference.toFixed(4)}` : "—"}
        </span>
      </div>
      {sorted.length === 0 ? (
        <div className="px-3 py-6 text-center text-xs text-muted-foreground">No live quotes</div>
      ) : (
        <ul className="divide-y divide-border/40 text-xs">
          {sorted.slice(0, 8).map((q) => {
            const remaining = Number(q.size) - Number(q.filled ?? 0);
            const w = (remaining / maxSize) * 100;
            return (
              <li key={q.id} className="relative px-3 py-1.5">
                <div
                  className={cn("absolute inset-y-0 left-0", tone === "bid" ? "bg-bid/10" : "bg-ask/10")}
                  style={{ width: `${w}%` }}
                />
                <div className="relative flex items-center justify-between gap-2 font-num text-tabular">
                  <span className={cn(tone === "bid" ? "text-bid" : "text-ask", "font-semibold")}>
                    ${Number(q.price).toFixed(4)}
                  </span>
                  <span className="text-muted-foreground">{remaining.toFixed(1)}</span>
                  <span className="truncate text-[10px] text-muted-foreground">{walletLabel.get(q.wallet_id) ?? "—"}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function EventFeed({ events }: { events: EventItem[] }) {
  return (
    <div className="rounded-lg border border-border/60 bg-card/40">
      <div className="border-b border-border/60 px-3 py-2 text-[11px] uppercase tracking-wider text-muted-foreground">
        Cancel-Replace & Fill Stream
      </div>
      {events.length === 0 ? (
        <div className="px-3 py-8 text-center text-xs text-muted-foreground">
          Waiting for bot activity… events appear here as the engine quotes, cancels and replaces orders.
        </div>
      ) : (
        <ul className="max-h-[360px] divide-y divide-border/40 overflow-y-auto text-xs">
          {events.map((e) => (
            <li key={e.id} className="flex items-center gap-2 px-3 py-1.5">
              <EventIcon kind={e.kind} />
              <span className="w-16 text-[10px] uppercase tracking-wider text-muted-foreground">{e.kind}</span>
              <span
                className={cn(
                  "inline-flex h-4 min-w-[28px] items-center justify-center rounded px-1 text-[9px] font-semibold uppercase",
                  e.side === "BUY" ? "bg-bid/15 text-bid" : "bg-ask/15 text-ask",
                )}
              >
                {e.side}
              </span>
              <span className="text-[10px] text-muted-foreground">{e.outcome ?? "—"}</span>
              <span className="ml-auto font-num text-tabular">
                ${Number(e.price).toFixed(4)} × {Number(e.size).toFixed(1)}
              </span>
              <span className="w-20 truncate text-right text-[10px] text-muted-foreground">{e.wallet}</span>
              <span className="w-10 text-right text-[10px] text-muted-foreground">
                {Math.max(0, Math.round((Date.now() - e.at) / 1000))}s
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EventIcon({ kind }: { kind: EventKind }) {
  if (kind === "placed") return <ArrowDownToLine className="h-3.5 w-3.5 text-bid" />;
  if (kind === "replaced") return <RefreshCw className="h-3.5 w-3.5 text-primary" />;
  if (kind === "cancelled") return <XCircle className="h-3.5 w-3.5 text-muted-foreground" />;
  if (kind === "filled") return <CheckCircle2 className="h-3.5 w-3.5 text-success" />;
  return <ArrowUpToLine className="h-3.5 w-3.5" />;
}
