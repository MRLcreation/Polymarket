// Paper / Live bot activity — pro desk stream of real bot events:
// fills (w/ PnL), orders, risk, system logs — merged by time.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Ban,
  Loader2,
  Radio,
  Search,
  ShieldAlert,
  Terminal,
  Zap,
} from "lucide-react";
import { Input } from "@/components/ui/input";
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

const SEVERITIES: { key: Severity; label: string }[] = [
  { key: "info", label: "Info" },
  { key: "warn", label: "Warn" },
  { key: "error", label: "Error" },
];

const CATEGORIES: {
  key: Category;
  label: string;
  short: string;
}[] = [
  { key: "fills", label: "Fills", short: "Fills" },
  { key: "orders", label: "Orders", short: "Orders" },
  { key: "risk", label: "Risk", short: "Risk" },
  { key: "system", label: "System", short: "Sys" },
];

const usd = (n: number) =>
  `$${Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 3 })}`;
const mktName = (m: unknown) => (m as { name?: string } | null)?.name ?? "market";

async function modeWalletIds(isPaper: boolean): Promise<string[]> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return [];
  const { data } = await supabase
    .from("wallets")
    .select("id")
    .eq("user_id", auth.user.id)
    .eq("paper_mode", isPaper);
  return (data ?? []).map((w) => w.id);
}

export function BotActivityFeed({
  mode,
  limit = 40,
  className,
}: {
  mode: "paper" | "live";
  limit?: number;
  className?: string;
}) {
  const isPaper = mode === "paper";
  const [severities, setSeverities] = useState<Set<Severity>>(
    () => new Set(["info", "warn", "error"]),
  );
  const [categories, setCategories] = useState<Set<Category>>(
    () => new Set(["fills", "orders", "risk", "system"]),
  );
  const [search, setSearch] = useState("");

  const q = useQuery({
    queryKey: ["bot-activity-feed", mode, limit],
    refetchInterval: 5_000,
    staleTime: 3_000,
    placeholderData: (prev) => prev,
    queryFn: async (): Promise<FeedItem[]> => {
      const ids = await modeWalletIds(isPaper);
      const items: FeedItem[] = [];

      if (ids.length > 0) {
        if (isPaper) {
          const [tradesRes, ordersRes, riskRes] = await Promise.all([
            supabase
              .from("trades")
              .select("id, side, price, size, pnl, executed_at, outcome:orders(outcome), markets(name)")
              .in("wallet_id", ids)
              .order("executed_at", { ascending: false })
              .limit(limit),
            supabase
              .from("orders")
              .select("id, side, price, size, status, outcome, updated_at, markets(name)")
              .in("wallet_id", ids)
              .in("status", ["Open", "Pending", "PartiallyFilled", "Cancelled"])
              .order("updated_at", { ascending: false })
              .limit(limit),
            supabase
              .from("risk_events")
              .select("id, type, severity, message, occurred_at")
              .in("wallet_id", ids)
              .order("occurred_at", { ascending: false })
              .limit(limit),
          ]);

          for (const t of tradesRes.data ?? []) {
            const side = String(t.side).toUpperCase();
            const outcome = String(
              ((t as { outcome?: { outcome?: string } | null }).outcome)?.outcome ?? "",
            ).toUpperCase();
            const pnl = Number(t.pnl ?? 0);
            const sell = side === "SELL";
            // YES = green, NO = red (outcome color); sell PnL overrides when present
            const outcomeAccent =
              outcome === "NO" ? "danger" : outcome === "YES" ? "success" : "success";
            items.push({
              id: `trade-${t.id}`,
              ts: new Date(t.executed_at).getTime(),
              severity: "info",
              category: "fills",
              accent: sell ? (pnl >= 0 ? "success" : "danger") : outcomeAccent,
              text: `Filled ${side} ${outcome}`.trim(),
              detail: `${mktName(t.markets)} · ${Number(t.size).toFixed(2)} @ ${usd(Number(t.price))}${
                sell && pnl !== 0 ? ` · ${pnl >= 0 ? "+" : "-"}${usd(pnl)}` : ""
              }`,
            });
          }

          for (const o of ordersRes.data ?? []) {
            const side = String(o.side).toUpperCase();
            const outcome = String(o.outcome ?? "").toUpperCase();
            const cancelled = o.status === "Cancelled";
            // Placed BUY YES → green · Placed BUY NO → red
            const placeAccent =
              outcome === "NO" ? "danger" : outcome === "YES" ? "success" : "warning";
            items.push({
              id: `order-${o.id}-${o.status}`,
              ts: new Date(o.updated_at).getTime(),
              severity: "info",
              category: "orders",
              accent: cancelled ? "muted" : placeAccent,
              text: cancelled
                ? `Cancelled ${side}`
                : `Placed ${side} ${outcome}`.trim(),
              detail: `${mktName(o.markets)} · ${Number(o.size).toFixed(2)} @ ${usd(Number(o.price))}`,
            });
          }

          for (const r of riskRes.data ?? []) {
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
              detail: r.message,
            });
          }
        } else {
          // Live: external fills + same orders/risk
          const [fillsRes, ordersRes, riskRes] = await Promise.all([
            supabase
              .from("external_fills")
              .select("id, side, price, size, outcome, filled_at, market_question")
              .in("wallet_id", ids)
              .order("filled_at", { ascending: false })
              .limit(limit),
            supabase
              .from("orders")
              .select("id, side, price, size, status, outcome, updated_at, markets(name)")
              .in("wallet_id", ids)
              .in("status", ["Open", "Pending", "PartiallyFilled", "Cancelled"])
              .order("updated_at", { ascending: false })
              .limit(limit),
            supabase
              .from("risk_events")
              .select("id, type, severity, message, occurred_at")
              .in("wallet_id", ids)
              .order("occurred_at", { ascending: false })
              .limit(limit),
          ]);

          for (const t of fillsRes.data ?? []) {
            const side = String(t.side).toUpperCase();
            const outcome = String(t.outcome ?? "").toUpperCase();
            const outcomeAccent =
              outcome === "NO" ? "danger" : outcome === "YES" ? "success" : "success";
            items.push({
              id: `xfill-${t.id}`,
              ts: new Date(t.filled_at).getTime(),
              severity: "info",
              category: "fills",
              accent: side === "SELL" ? "warning" : outcomeAccent,
              text: `Filled ${side} ${outcome}`.trim(),
              detail: `${t.market_question ?? "CLOB"} · ${Number(t.size).toFixed(2)} @ ${usd(Number(t.price))}`,
            });
          }

          for (const o of ordersRes.data ?? []) {
            const side = String(o.side).toUpperCase();
            const outcome = String(o.outcome ?? "").toUpperCase();
            const cancelled = o.status === "Cancelled";
            const placeAccent =
              outcome === "NO" ? "danger" : outcome === "YES" ? "success" : "warning";
            items.push({
              id: `order-${o.id}-${o.status}`,
              ts: new Date(o.updated_at).getTime(),
              severity: "info",
              category: "orders",
              accent: cancelled ? "muted" : placeAccent,
              text: cancelled
                ? `Cancelled ${side}`
                : `Placed ${side} ${outcome}`.trim(),
              detail: `${mktName(o.markets)} · ${Number(o.size).toFixed(2)} @ ${usd(Number(o.price))}`,
            });
          }

          for (const r of riskRes.data ?? []) {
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
              detail: r.message,
            });
          }
        }
      }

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

      return items.sort((a, b) => b.ts - a.ts).slice(0, limit * 2);
    },
  });

  useRealtimeInvalidate(
    isPaper ? "trades" : "external_fills",
    ["bot-activity-feed", mode, limit],
    { pollMs: 5000 },
  );
  useRealtimeInvalidate("orders", ["bot-activity-feed", mode, limit], { pollMs: 5000 });
  useRealtimeInvalidate("risk_events", ["bot-activity-feed", mode, limit], { pollMs: 5000 });
  useRealtimeInvalidate("system_logs", ["bot-activity-feed", mode, limit], { pollMs: 5000 });

  const rows = q.data ?? [];

  const counts = useMemo(() => {
    const c = { info: 0, warn: 0, error: 0, fills: 0, orders: 0, risk: 0, system: 0 };
    for (const r of rows) {
      c[r.severity]++;
      c[r.category]++;
    }
    return c;
  }, [rows]);

  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (!severities.has(r.severity)) return false;
      if (!categories.has(r.category)) return false;
      if (s && !`${r.text} ${r.detail ?? ""}`.toLowerCase().includes(s)) return false;
      return true;
    });
  }, [rows, severities, categories, search]);

  const latestTs = rows[0]?.ts ?? null;
  const warnCount = counts.warn + counts.error;
  const allOn = severities.size === 3 && categories.size === 4 && !search;

  const toggle = <T,>(set: Set<T>, key: T, setter: (s: Set<T>) => void) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    if (next.size === 0) return;
    setter(next);
  };

  const resetFilters = () => {
    setSeverities(new Set(["info", "warn", "error"]));
    setCategories(new Set(["fills", "orders", "risk", "system"]));
    setSearch("");
  };

  return (
    <section
      className={cn(
        "relative isolate z-0 h-full min-h-0 overflow-hidden rounded-2xl border shadow-lg flex flex-col",
        "border-border/55 bg-card/90 shadow-sm",
        className,
      )}
    >
      {/* Header */}
      <header className="relative flex items-center justify-between gap-2 px-3 sm:px-3.5 pt-3 pb-2 shrink-0">
        <div className="min-w-0 flex items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
            <Radio className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight text-foreground leading-tight font-display">
              {isPaper ? "Activity" : "Live activity"}
            </h2>
            <p className="text-[10px] text-muted-foreground leading-none mt-0.5">
              Fills · orders · risk · system
            </p>
          </div>
        </div>
        {q.isFetching && !q.isLoading && (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
        )}
      </header>

      <div className="relative flex-1 min-h-0 flex flex-col gap-2 px-3 sm:px-3.5 pb-3">
        {/* Category KPIs */}
        <div className="grid grid-cols-4 gap-1.5 sm:gap-2 shrink-0">
          {CATEGORIES.map((c) => {
            const active = categories.has(c.key);
            const n = counts[c.key];
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => toggle(categories, c.key, setCategories)}
                className={cn(
                  "rounded-xl border px-1.5 py-2 text-center transition-colors min-h-[3.1rem] flex flex-col justify-center",
                  active
                    ? isPaper
                      ? "border-primary/35 bg-primary/10"
                      : "border-warning/35 bg-warning/10"
                    : "border-border/40 bg-background/25 opacity-55 hover:opacity-80",
                )}
              >
                <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {c.short}
                </div>
                <div
                  className={cn(
                    "mt-0.5 text-base font-num font-semibold leading-none",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {n}
                </div>
              </button>
            );
          })}
        </div>

        {/* Compact toolbar */}
        <div className="rounded-xl border border-border/50 bg-background/30 p-1.5 shrink-0">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search activity…"
              className="h-8 pl-8 text-[11px] bg-background/50 border-border/50 rounded-lg"
            />
          </div>
        </div>

        {/* Stream */}
        {q.isLoading && rows.length === 0 ? (
          <div className="flex flex-1 min-h-0 items-center justify-center gap-2 rounded-xl border border-dashed border-border/70 bg-background/20 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading activity…
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-1 min-h-0 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border/70 bg-background/20 px-4 text-center">
            <Activity className="h-5 w-5 text-muted-foreground/60" />
            <p className="text-xs text-muted-foreground">
              {rows.length === 0
                ? isPaper
                  ? "No activity yet — press Start on Bot."
                  : "No activity yet — fund CLOB pUSD and start the live bot."
                : "No entries match the current filters."}
            </p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-border/40 bg-background/20 p-1">
            <div className="space-y-0.5">
              {filtered.map((r, i) => (
                <FeedRow key={r.id} item={r} isNew={i === 0} />
              ))}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-border/40 pt-2 text-[10px] text-muted-foreground">
          <span className="tabular-nums">
            Showing <span className="font-semibold text-foreground/80">{filtered.length}</span> of{" "}
            <span className="font-semibold text-foreground/80">{rows.length}</span>
          </span>
          <div className="flex items-center gap-2 tabular-nums">
            {warnCount > 0 && (
              <span className="text-warning font-medium">{warnCount} alert{warnCount === 1 ? "" : "s"}</span>
            )}
            {latestTs && (
              <span>
                Latest{" "}
                {new Date(latestTs).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function FilterChip({
  active,
  onClick,
  tone = "primary",
  children,
}: {
  active: boolean;
  onClick: () => void;
  tone?: "primary" | "warning" | "danger";
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider transition-colors",
        active
          ? tone === "danger"
            ? "border-destructive/40 bg-destructive/12 text-destructive"
            : tone === "warning"
              ? "border-warning/40 bg-warning/12 text-warning"
              : "border-primary/40 bg-primary/12 text-primary"
          : "border-border/60 text-muted-foreground hover:border-muted-foreground/40 hover:bg-background/40",
      )}
    >
      {children}
    </button>
  );
}

/** Color YES green / NO red inside "Placed BUY YES" style messages */
function OutcomeColoredText({
  text,
  accent,
}: {
  text: string;
  accent?: FeedItem["accent"];
}) {
  // Match "Placed BUY YES", "Filled SELL NO", etc.
  const m = text.match(/^(Placed|Filled|Cancelled)\s+(BUY|SELL)(?:\s+(YES|NO))?(.*)$/i);
  if (!m) return <>{text}</>;
  const [, verb, side, outcome, rest] = m;
  const sideUp = side.toUpperCase();
  const outUp = (outcome ?? "").toUpperCase();
  // Side: BUY green, SELL red; Outcome: YES green, NO red
  const sideCls =
    sideUp === "BUY" ? "text-success" : sideUp === "SELL" ? "text-destructive" : "";
  const outCls =
    outUp === "YES" ? "text-success" : outUp === "NO" ? "text-destructive" : "";
  const fallback =
    accent === "success"
      ? "text-success"
      : accent === "danger"
        ? "text-destructive"
        : accent === "warning"
          ? "text-warning"
          : "text-muted-foreground";

  return (
    <span className={fallback}>
      {verb}{" "}
      <span className={cn("font-bold", sideCls || fallback)}>{sideUp}</span>
      {outUp ? (
        <>
          {" "}
          <span className={cn("font-bold", outCls || fallback)}>{outUp}</span>
        </>
      ) : null}
      {rest}
    </span>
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

  const rail =
    item.accent === "success"
      ? "bg-success"
      : item.accent === "danger"
        ? "bg-destructive"
        : item.accent === "warning"
          ? "bg-warning"
          : "bg-muted-foreground/40";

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
        "group relative flex items-start gap-2 rounded-lg px-2 py-2 transition-colors",
        "hover:bg-background/55",
        isNew && "bg-primary/[0.04]",
      )}
    >
      <span className={cn("mt-1 h-8 w-0.5 shrink-0 rounded-full", rail)} />
      <div className="min-w-0 flex-1 space-y-1">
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
        <div className="flex items-start gap-1.5 min-w-0">
          <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", accentCls)} />
          <div className="min-w-0 flex-1">
            <div className={cn("text-[12px] font-semibold leading-snug", accentCls)}>
              <OutcomeColoredText text={item.text} accent={item.accent} />
            </div>
            {item.detail && (
              <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground break-words">
                {item.detail}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
