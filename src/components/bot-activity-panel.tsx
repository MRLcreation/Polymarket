// "What the bot is doing" — real engine activity card.
// Merges trades / fills, orders, risk events, engine status, and system logs.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Ban,
  Loader2,
  Radio,
  ShieldAlert,
  Terminal,
  Zap,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { cn } from "@/lib/utils";

type Severity = "info" | "warn" | "error";
type Category = "fills" | "orders" | "risk" | "system";

type FeedItem = {
  id: string;
  ts: number;
  severity: Severity;
  category: Category;
  text: string;
  detail?: string;
  accent?: "success" | "danger" | "warning" | "muted";
};

type BotStatus = {
  running: number;
  total: number;
  openOrders: number;
  lastTick: number | null;
  paperWallets: number;
  liveWallets: number;
};

const usd = (n: number) =>
  `$${Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 3 })}`;
const mktName = (m: unknown) => (m as { name?: string } | null)?.name ?? "market";

async function userWalletRows(): Promise<
  { id: string; paper_mode: boolean; label: string | null }[]
> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return [];
  const { data } = await supabase
    .from("wallets")
    .select("id, paper_mode, label")
    .eq("user_id", auth.user.id)
    .eq("status", "active");
  return (data ?? []) as { id: string; paper_mode: boolean; label: string | null }[];
}

export function BotActivityPanel({
  limit = 24,
  className,
  walletId,
  mode,
}: {
  limit?: number;
  className?: string;
  /** Optional: focus feed on one wallet (e.g. selected ticket wallet). */
  walletId?: string | null;
  /** When set, only paper or live wallets/orders appear (header mode). */
  mode?: "paper" | "live";
}) {
  const [filter, setFilter] = useState<"all" | Category>("all");
  const isPaperMode = mode === "paper";
  const isLiveMode = mode === "live";

  const statusFixed = useQuery({
    queryKey: ["bot-activity-status-v2", walletId ?? "all", mode ?? "all"],
    staleTime: 3_000,
    refetchInterval: 5_000,
    placeholderData: (p) => p,
    queryFn: async (): Promise<BotStatus> => {
      const wallets = await userWalletRows();
      let scoped = walletId ? wallets.filter((w) => w.id === walletId) : wallets;
      if (isPaperMode) scoped = scoped.filter((w) => w.paper_mode);
      if (isLiveMode) scoped = scoped.filter((w) => !w.paper_mode);
      const ids = scoped.map((w) => w.id);
      if (ids.length === 0) {
        return {
          running: 0,
          total: 0,
          openOrders: 0,
          lastTick: null,
          paperWallets: 0,
          liveWallets: 0,
        };
      }

      const [settingsRes, openRes, tradeRes, orderRes] = await Promise.all([
        supabase
          .from("strategy_settings")
          .select("wallet_id, engine_running, updated_at")
          .in("wallet_id", ids),
        supabase
          .from("orders")
          .select("id")
          .in("wallet_id", ids)
          .in("status", ["Pending", "Open", "PartiallyFilled"])
          .limit(200),
        supabase
          .from("trades")
          .select("executed_at")
          .in("wallet_id", ids)
          .order("executed_at", { ascending: false })
          .limit(1),
        supabase
          .from("orders")
          .select("updated_at")
          .in("wallet_id", ids)
          .order("updated_at", { ascending: false })
          .limit(1),
      ]);

      const settings = settingsRes.data ?? [];
      const running = settings.filter((s) => s.engine_running).length;
      const candidates = [
        tradeRes.data?.[0]?.executed_at,
        orderRes.data?.[0]?.updated_at,
        ...settings.map((s) => s.updated_at),
      ]
        .filter(Boolean)
        .map((t) => new Date(String(t)).getTime());

      return {
        running,
        total: ids.length,
        openOrders: (openRes.data ?? []).length,
        lastTick: candidates.length ? Math.max(...candidates) : null,
        paperWallets: scoped.filter((w) => w.paper_mode).length,
        liveWallets: scoped.filter((w) => !w.paper_mode).length,
      };
    },
  });

  const feedQ = useQuery({
    queryKey: ["bot-activity-real", walletId ?? "all", limit, mode ?? "all"],
    staleTime: 3_000,
    refetchInterval: 5_000,
    placeholderData: (p) => p,
    queryFn: async (): Promise<FeedItem[]> => {
      const wallets = await userWalletRows();
      let scoped = walletId ? wallets.filter((w) => w.id === walletId) : wallets;
      if (isPaperMode) scoped = scoped.filter((w) => w.paper_mode);
      if (isLiveMode) scoped = scoped.filter((w) => !w.paper_mode);
      const ids = scoped.map((w) => w.id);
      const paperIds = isLiveMode ? [] : scoped.filter((w) => w.paper_mode).map((w) => w.id);
      const liveIds = isPaperMode ? [] : scoped.filter((w) => !w.paper_mode).map((w) => w.id);
      const items: FeedItem[] = [];

      if (ids.length > 0) {
        // Engine start/stop rows from strategy_settings
        const { data: settings } = await supabase
          .from("strategy_settings")
          .select("wallet_id, engine_running, updated_at")
          .in("wallet_id", ids);
        for (const s of settings ?? []) {
          const w = scoped.find((x) => x.id === s.wallet_id);
          items.push({
            id: `eng-${s.wallet_id}-${s.updated_at}`,
            ts: new Date(s.updated_at).getTime(),
            severity: "info",
            category: "system",
            accent: s.engine_running ? "success" : "muted",
            text: s.engine_running ? "Engine running" : "Engine stopped",
            detail: `${w?.label ?? "Wallet"} · ${w?.paper_mode ? "Paper" : "Live"}`,
          });
        }

        // Paper trades
        if (paperIds.length > 0) {
          const { data: trades } = await supabase
            .from("trades")
            .select("id, side, price, size, pnl, executed_at, outcome:orders(outcome), markets(name)")
            .in("wallet_id", paperIds)
            .order("executed_at", { ascending: false })
            .limit(limit);
          for (const t of trades ?? []) {
            const side = String(t.side).toUpperCase();
            const outcome = String(
              ((t as { outcome?: { outcome?: string } | null }).outcome)?.outcome ?? "",
            ).toUpperCase();
            const pnl = Number(t.pnl ?? 0);
            const sell = side === "SELL";
            items.push({
              id: `trade-${t.id}`,
              ts: new Date(t.executed_at).getTime(),
              severity: "info",
              category: "fills",
              accent: sell ? (pnl >= 0 ? "success" : "danger") : outcome === "NO" ? "danger" : "success",
              text: `Filled ${side}${outcome ? ` ${outcome}` : ""}`,
              detail: `${mktName(t.markets)} · ${Number(t.size).toFixed(2)} @ ${usd(Number(t.price))}${
                sell && pnl !== 0 ? ` · ${pnl >= 0 ? "+" : "-"}${usd(pnl)}` : ""
              } · Paper`,
            });
          }
        }

        // Live external fills
        if (liveIds.length > 0) {
          const { data: fills } = await supabase
            .from("external_fills")
            .select("id, side, price, size, outcome, filled_at, market_question")
            .in("wallet_id", liveIds)
            .order("filled_at", { ascending: false })
            .limit(limit);
          for (const t of fills ?? []) {
            const side = String(t.side).toUpperCase();
            const outcome = String(t.outcome ?? "").toUpperCase();
            items.push({
              id: `xfill-${t.id}`,
              ts: new Date(t.filled_at).getTime(),
              severity: "info",
              category: "fills",
              accent: outcome === "NO" ? "danger" : "success",
              text: `Filled ${side}${outcome ? ` ${outcome}` : ""}`,
              detail: `${t.market_question ?? "CLOB"} · ${Number(t.size).toFixed(2)} @ ${usd(Number(t.price))} · Live`,
            });
          }
        }

        // Resting / cancelled orders (fills come from trades / external_fills)
        let ordersQ = supabase
          .from("orders")
          .select(
            "id, side, price, size, status, outcome, updated_at, paper, markets(name), wallets(label,paper_mode)",
          )
          .in("wallet_id", ids)
          .in("status", ["Open", "Pending", "PartiallyFilled", "Cancelled"])
          .order("updated_at", { ascending: false })
          .limit(limit);
        if (isPaperMode) ordersQ = ordersQ.eq("paper", true);
        if (isLiveMode) ordersQ = ordersQ.eq("paper", false);
        const { data: orders } = await ordersQ;
        for (const o of orders ?? []) {
          const side = String(o.side).toUpperCase();
          const outcome = String(o.outcome ?? "").toUpperCase();
          const st = String(o.status);
          const cancelled = st === "Cancelled";
          const paper =
            !!(o as { paper?: boolean }).paper ||
            !!(o as { wallets?: { paper_mode?: boolean } }).wallets?.paper_mode;
          if (isLiveMode && paper) continue;
          if (isPaperMode && !paper) continue;
          items.push({
            id: `order-${o.id}-${st}`,
            ts: new Date(o.updated_at).getTime(),
            severity: "info",
            category: "orders",
            accent: cancelled ? "muted" : outcome === "NO" ? "danger" : "success",
            text: cancelled
              ? `Cancelled ${side}${outcome ? ` ${outcome}` : ""}`
              : st === "PartiallyFilled"
                ? `Partial ${side}${outcome ? ` ${outcome}` : ""}`
                : `Placed ${side}${outcome ? ` ${outcome}` : ""}`,
            detail: `${mktName(o.markets)} · ${Number(o.size).toFixed(2)} @ ${usd(Number(o.price))} · ${paper ? "Paper" : "Live"}`,
          });
        }

        // Risk
        const { data: risk } = await supabase
          .from("risk_events")
          .select("id, type, severity, message, occurred_at")
          .in("wallet_id", ids)
          .order("occurred_at", { ascending: false })
          .limit(Math.min(limit, 15));
        for (const r of risk ?? []) {
          const sev: Severity =
            r.severity === "critical"
              ? "error"
              : r.severity === "high" || r.severity === "medium"
                ? "warn"
                : "info";
          items.push({
            id: `risk-${r.id}`,
            ts: new Date(r.occurred_at).getTime(),
            severity: sev,
            category: "risk",
            accent: sev === "error" ? "danger" : "warning",
            text: `Risk: ${r.type}`,
            detail: r.message ?? undefined,
          });
        }
      }

      // System logs (manual ticket, ticks, etc.)
      const { data: logs } = await supabase
        .from("system_logs")
        .select("id, level, message, component, created_at")
        .order("created_at", { ascending: false })
        .limit(Math.min(limit, 20));
      for (const l of logs ?? []) {
        const lvl = String(l.level ?? "info").toLowerCase();
        const sev: Severity = /error|critical|fatal/.test(lvl)
          ? "error"
          : /warn/.test(lvl)
            ? "warn"
            : "info";
        items.push({
          id: `log-${l.id}`,
          ts: new Date(l.created_at).getTime(),
          severity: sev,
          category: "system",
          accent: sev === "error" ? "danger" : sev === "warn" ? "warning" : "muted",
          text: l.message ?? l.component ?? "—",
          detail: l.component ?? undefined,
        });
      }

      // Dedupe by id, sort newest first
      const seen = new Set<string>();
      return items
        .filter((i) => {
          if (seen.has(i.id)) return false;
          seen.add(i.id);
          return true;
        })
        .sort((a, b) => b.ts - a.ts)
        .slice(0, limit);
    },
  });

  useRealtimeInvalidate("trades", ["bot-activity-real", walletId ?? "all", limit], {
    pollMs: 5000,
  });
  useRealtimeInvalidate("orders", ["bot-activity-real", walletId ?? "all", limit], {
    pollMs: 5000,
  });
  useRealtimeInvalidate("risk_events", ["bot-activity-real", walletId ?? "all", limit], {
    pollMs: 5000,
  });
  useRealtimeInvalidate("system_logs", ["bot-activity-real", walletId ?? "all", limit], {
    pollMs: 5000,
  });
  useRealtimeInvalidate("strategy_settings", ["bot-activity-status-v2", walletId ?? "all"], {
    pollMs: 5000,
  });
  useRealtimeInvalidate("external_fills", ["bot-activity-real", walletId ?? "all", limit], {
    pollMs: 5000,
  });

  const status = statusFixed.data;
  const rows = feedQ.data ?? [];
  const filtered = useMemo(
    () => (filter === "all" ? rows : rows.filter((r) => r.category === filter)),
    [rows, filter],
  );

  const counts = useMemo(() => {
    const c = { fills: 0, orders: 0, risk: 0, system: 0 };
    for (const r of rows) c[r.category]++;
    return c;
  }, [rows]);

  const isRunning = (status?.running ?? 0) > 0;
  const loading = feedQ.isLoading && rows.length === 0;

  return (
    <section
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-border/55 bg-card/90 shadow-sm",
        className,
      )}
    >
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-border/40 px-3.5 py-3 sm:px-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={cn(
              "grid h-10 w-10 shrink-0 place-items-center rounded-2xl ring-1",
              isRunning
                ? "bg-success/12 text-success ring-success/30"
                : "bg-muted/50 text-muted-foreground ring-border/40",
            )}
          >
            <Activity className={cn("h-4 w-4", isRunning && "animate-pulse")} />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-sm font-semibold font-display tracking-tight">
                What the bot is doing
              </h2>
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ring-1",
                  isRunning
                    ? "bg-success/12 text-success ring-success/25"
                    : "bg-muted/40 text-muted-foreground ring-border/40",
                )}
              >
                <Radio className={cn("h-2.5 w-2.5", isRunning && "animate-pulse")} />
                {isRunning ? "Live" : "Idle"}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Real fills · orders · risk · ticks
            </p>
          </div>
        </div>
        {(feedQ.isFetching || statusFixed.isFetching) && !loading && (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
        )}
      </header>

      <div className="flex flex-1 min-h-0 flex-col gap-3 p-3 sm:p-3.5">
        {/* Status strip — real numbers */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
          <StatusTile
            label="Engines"
            value={
              status
                ? `${status.running}/${status.total}`
                : statusFixed.isLoading
                  ? "…"
                  : "0/0"
            }
            tone={isRunning ? "success" : "muted"}
          />
          <StatusTile
            label="Open"
            value={String(status?.openOrders ?? 0)}
            tone={(status?.openOrders ?? 0) > 0 ? "primary" : "muted"}
          />
          <StatusTile
            label="Events"
            value={String(rows.length)}
            tone={rows.length > 0 ? "primary" : "muted"}
          />
          <StatusTile
            label="Last tick"
            value={
              status?.lastTick
                ? new Date(status.lastTick).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })
                : "—"
            }
            tone="muted"
            small
          />
        </div>

        {/* Category filters */}
        <div className="flex flex-wrap gap-1.5 shrink-0">
          {(
            [
              { key: "all" as const, label: "All", n: rows.length },
              { key: "fills" as const, label: "Fills", n: counts.fills },
              { key: "orders" as const, label: "Orders", n: counts.orders },
              { key: "risk" as const, label: "Risk", n: counts.risk },
              { key: "system" as const, label: "System", n: counts.system },
            ] as const
          ).map((c) => {
            const active = filter === c.key;
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => setFilter(c.key)}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[10px] font-semibold uppercase tracking-wider transition-colors",
                  active
                    ? "border-primary/35 bg-primary/12 text-primary"
                    : "border-border/45 bg-background/30 text-muted-foreground hover:bg-muted/40",
                )}
              >
                {c.label}
                <span className="tabular-nums opacity-70">{c.n}</span>
              </button>
            );
          })}
        </div>

        {/* Stream */}
        {loading ? (
          <div className="flex flex-1 min-h-[12rem] items-center justify-center gap-2 rounded-xl border border-dashed border-border/45 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading activity…
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-1 min-h-[12rem] flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border/45 bg-background/20 px-4 text-center">
            <Activity className="h-5 w-5 text-muted-foreground/50" />
            <p className="text-xs font-medium text-foreground/80">No activity yet</p>
            <p className="text-[11px] text-muted-foreground max-w-[16rem]">
              Start the bot on Dashboard, or place a Ticket order — fills and decisions show here
              live.
            </p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-border/40 bg-background/25 divide-y divide-border/35">
            {filtered.map((item, i) => (
              <FeedRow key={item.id} item={item} isNew={i === 0} />
            ))}
          </div>
        )}

        <div className="shrink-0 flex items-center justify-between text-[10px] text-muted-foreground tabular-nums">
          <span>
            Showing{" "}
            <span className="font-semibold text-foreground/80">{filtered.length}</span>
            {filter !== "all" ? ` · ${filter}` : ""}
          </span>
          <span>
            {(status?.paperWallets ?? 0) > 0 && `${status?.paperWallets} paper`}
            {(status?.paperWallets ?? 0) > 0 && (status?.liveWallets ?? 0) > 0 && " · "}
            {(status?.liveWallets ?? 0) > 0 && `${status?.liveWallets} live`}
          </span>
        </div>
      </div>
    </section>
  );
}

function StatusTile({
  label,
  value,
  tone,
  small,
}: {
  label: string;
  value: string;
  tone: "success" | "primary" | "muted";
  small?: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border px-2.5 py-2",
        tone === "success" && "border-success/25 bg-success/8",
        tone === "primary" && "border-primary/25 bg-primary/8",
        tone === "muted" && "border-border/45 bg-background/40",
      )}
    >
      <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div
        className={cn(
          "mt-1 font-num font-semibold tabular-nums leading-none",
          small ? "text-xs" : "text-sm sm:text-base",
          tone === "success" && "text-success",
          tone === "primary" && "text-primary",
          tone === "muted" && "text-foreground",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function FeedRow({ item, isNew }: { item: FeedItem; isNew?: boolean }) {
  const Icon =
    item.category === "fills"
      ? item.accent === "danger"
        ? ArrowDownRight
        : ArrowUpRight
      : item.category === "orders"
        ? item.accent === "muted"
          ? Ban
          : Zap
        : item.category === "risk"
          ? ShieldAlert
          : Terminal;

  const accentCls =
    item.accent === "success"
      ? "text-success"
      : item.accent === "danger"
        ? "text-destructive"
        : item.accent === "warning"
          ? "text-warning"
          : "text-muted-foreground";

  const catCls =
    item.category === "fills"
      ? "bg-success/10 text-success"
      : item.category === "orders"
        ? "bg-primary/10 text-primary"
        : item.category === "risk"
          ? "bg-warning/10 text-warning"
          : "bg-muted text-muted-foreground";

  return (
    <div
      className={cn(
        "flex items-start gap-2.5 px-2.5 py-2 transition-colors hover:bg-muted/20",
        isNew && "bg-primary/[0.04]",
      )}
    >
      <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", accentCls)} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-num text-[10px] tabular-nums text-muted-foreground">
            {new Date(item.ts).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            })}
          </span>
          <span
            className={cn(
              "rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider",
              catCls,
            )}
          >
            {item.category}
          </span>
          {item.severity !== "info" && (
            <span
              className={cn(
                "rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider",
                item.severity === "error"
                  ? "bg-destructive/15 text-destructive"
                  : "bg-warning/15 text-warning",
              )}
            >
              {item.severity}
            </span>
          )}
        </div>
        <div className={cn("mt-0.5 text-[12px] font-semibold leading-snug", accentCls)}>
          {item.text}
        </div>
        {item.detail ? (
          <div className="mt-0.5 text-[11px] text-muted-foreground line-clamp-2">{item.detail}</div>
        ) : null}
      </div>
    </div>
  );
}
