// Per-market YES/NO breakdown — pro trading-desk blotter for paper & live.
// Cost, mark, unrealized, realized (paper), pair status / hold age.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layers, Loader2, TrendingDown, TrendingUp } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { fmtUsd, fmtSignedUsd } from "@/lib/portfolio";
import { getActiveLiquidity } from "@/lib/market-intelligence.functions";
import { cn } from "@/lib/utils";

type Leg = {
  qty: number;
  avg: number;
  mark: number;
  cost: number;
  value: number;
  unrealized: number;
};

type Row = {
  key: string;
  walletLabel: string;
  marketName: string;
  yes: Leg | null;
  no: Leg | null;
  realized: number;
  totalCost: number;
  totalValue: number;
  totalUnrealized: number;
  entryMs: number | null;
};

const EMPTY_LEG: Leg = { qty: 0, avg: 0, mark: 0, cost: 0, value: 0, unrealized: 0 };
const HOLD_MS = 5 * 60_000;

export function PositionsByMarket({
  mode,
  className,
}: {
  mode: "paper" | "live";
  className?: string;
}) {
  const isPaper = mode === "paper";
  const q = useQuery<Row[]>({
    queryKey: ["positions-by-market", mode],
    refetchInterval: 10_000,
    staleTime: 5_000,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [];
      const { data: wallets } = await supabase
        .from("wallets")
        .select("id,label")
        .eq("user_id", auth.user.id)
        .eq("paper_mode", isPaper);
      const ids = (wallets ?? []).map((w) => w.id);
      if (ids.length === 0) return [];
      const walletLabel = new Map((wallets ?? []).map((w) => [w.id, w.label]));

      const [posRes, tradeRes] = await Promise.all([
        supabase
          .from("positions")
          .select(
            "wallet_id,market_id,token_id,outcome,quantity,avg_price,last_mark,entry_time,markets(name,clob_token_id_yes,clob_token_id_no)",
          )
          .in("wallet_id", ids)
          .eq("status", "open")
          .gt("quantity", 0),
        isPaper
          ? supabase
              .from("trades")
              .select("wallet_id,market_id,pnl,side")
              .in("wallet_id", ids)
              .eq("side", "SELL")
          : Promise.resolve({
              data: [] as {
                wallet_id: string;
                market_id: string;
                pnl: number | null;
                side: string;
              }[],
            }),
      ]);

      const groups = new Map<
        string,
        {
          walletId: string;
          marketId: string;
          marketName: string;
          yes: Leg | null;
          no: Leg | null;
          entryMs: number | null;
        }
      >();

      for (const p of posRes.data ?? []) {
        const key = `${p.wallet_id}|${p.market_id}`;
        const qty = Number(p.quantity ?? 0);
        const avg = Number(p.avg_price ?? 0);
        const mark = p.last_mark != null ? Number(p.last_mark) : avg;
        const leg: Leg = {
          qty,
          avg,
          mark,
          cost: qty * avg,
          value: qty * mark,
          unrealized: qty * (mark - avg),
        };
        const m = p.markets as {
          name?: string;
          clob_token_id_yes?: string | null;
          clob_token_id_no?: string | null;
        } | null;
        const rawOutcome =
          p.outcome ||
          (p.token_id && m && p.token_id === m.clob_token_id_no ? "NO" : "YES");
        const outcome = (rawOutcome ?? "").toUpperCase();

        const g = groups.get(key) ?? {
          walletId: p.wallet_id,
          marketId: p.market_id ?? "",
          marketName: m?.name ?? "—",
          yes: null,
          no: null,
          entryMs: null,
        };
        if (outcome === "NO") g.no = leg;
        else g.yes = leg;
        const entry = (p as { entry_time?: string | null }).entry_time;
        const ts = entry ? new Date(entry).getTime() : null;
        if (ts != null && (g.entryMs == null || ts < g.entryMs)) g.entryMs = ts;
        groups.set(key, g);
      }

      const realizedByKey = new Map<string, number>();
      for (const t of tradeRes.data ?? []) {
        const key = `${t.wallet_id}|${t.market_id}`;
        realizedByKey.set(key, (realizedByKey.get(key) ?? 0) + Number(t.pnl ?? 0));
      }

      const rows: Row[] = [];
      for (const [key, g] of groups) {
        const y = g.yes ?? EMPTY_LEG;
        const n = g.no ?? EMPTY_LEG;
        rows.push({
          key,
          walletLabel: walletLabel.get(g.walletId) ?? "—",
          marketName: g.marketName,
          yes: g.yes,
          no: g.no,
          realized: realizedByKey.get(key) ?? 0,
          totalCost: y.cost + n.cost,
          totalValue: y.value + n.value,
          totalUnrealized: y.unrealized + n.unrealized,
          entryMs: g.entryMs,
        });
      }
      rows.sort((a, b) => b.totalValue - a.totalValue);
      return rows;
    },
  });

  useRealtimeInvalidate("positions", ["positions-by-market", mode]);
  useRealtimeInvalidate("trades", ["positions-by-market", mode], { enabled: isPaper });

  const rows = q.data ?? [];

  // ALWAYS-ON: the operator's headline number — in how many order books this
  // account is currently providing liquidity (real resting orders from the
  // database), what they honestly earn, and whether every pair is Δ-neutral.
  const liq = useQuery({
    queryKey: ["active-liquidity-bymarket", isPaper],
    queryFn: () => getActiveLiquidity({ data: { paper_mode: isPaper } }),
    refetchInterval: 15_000,
  });
  const liqRows = liq.data?.rows ?? [];
  const liqWallets = new Set(liqRows.map((r) => r.walletId)).size;

  // ONE card per MARKET (matching the headline count) — wallets contributing
  // to the same book are combined, with each wallet's share listed inside.
  // The $1/day floor stays per-wallet: Polymarket pays each ADDRESS separately,
  // so two under-floor wallets never "add up" to a paying position.
  const liqByMarket = useMemo(() => {
    const groups = new Map<string, { name: string; rows: typeof liqRows }>();
    for (const r of liqRows) {
      const g = groups.get(r.marketId) ?? { name: r.marketName, rows: [] };
      g.rows.push(r);
      groups.set(r.marketId, g);
    }
    return [...groups.entries()]
      .map(([marketId, g]) => {
        const yes = +g.rows.reduce((a, r) => a + r.yesResting, 0).toFixed(2);
        const no = +g.rows.reduce((a, r) => a + r.noResting, 0).toFixed(2);
        const imbalance = +Math.abs(yes - no).toFixed(2);
        return {
          marketId,
          name: g.name,
          rows: g.rows,
          yes,
          no,
          imbalance,
          balanced: imbalance < 1e-6,
          restingUsd: g.rows.reduce((a, r) => a + r.restingUsd, 0),
          est: g.rows.reduce((a, r) => a + r.estDailyUsd, 0),
          share: g.rows.reduce((a, r) => a + r.share, 0),
          accrued: g.rows.reduce((a, r) => a + r.accruedTodayUsd, 0),
          underFloor: g.rows.filter((r) => !r.clearsFloor).length,
        };
      })
      .sort((a, b) => b.est - a.est);
  }, [liqRows]);

  const totals = useMemo(() => {
    let yesQty = 0;
    let noQty = 0;
    let yesMarkets = 0;
    let noMarkets = 0;
    let cost = 0;
    let value = 0;
    let unreal = 0;
    let realized = 0;
    let pairs = 0;
    for (const r of rows) {
      if (r.yes && r.yes.qty > 0) {
        yesQty += r.yes.qty;
        yesMarkets += 1;
      }
      if (r.no && r.no.qty > 0) {
        noQty += r.no.qty;
        noMarkets += 1;
      }
      cost += r.totalCost;
      value += r.totalValue;
      unreal += r.totalUnrealized;
      realized += r.realized;
      if ((r.yes?.qty ?? 0) > 0 && (r.no?.qty ?? 0) > 0) pairs += 1;
    }
    return { yesQty, noQty, yesMarkets, noMarkets, cost, value, unreal, realized, pairs };
  }, [rows]);

  return (
    <section
      className={cn(
        "relative isolate z-0 overflow-hidden rounded-2xl border shadow-sm flex flex-col min-h-0",
        "border-border/55 bg-card/90",
        className,
      )}
    >
      <div className="relative p-3 sm:p-3.5 flex flex-col min-h-0 flex-1 h-full max-h-full gap-2.5">
        {/* Header */}
        <header className="flex items-center justify-between gap-2 shrink-0 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
              <Layers className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold tracking-tight font-display truncate">
                By market
              </h2>
              <p className="text-[10px] text-muted-foreground leading-none mt-0.5">
                {isPaper ? "Paper" : "Live"} · positions & resting liquidity by market
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {rows.length > 0 && (
              <span className="hidden sm:inline-flex h-6 items-center rounded-full bg-muted/50 px-2 text-[10px] font-bold uppercase tracking-wide text-muted-foreground ring-1 ring-border/50">
                {rows.length} mkt{rows.length === 1 ? "" : "s"}
              </span>
            )}
            {q.isFetching && !q.isLoading && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
            )}
          </div>
        </header>

        {/* ALWAYS-VISIBLE headline: in how many order books this account is
            providing liquidity right now — the farming number, stated plainly.
            Backed by real resting orders in the DB, never by estimates. */}
        <div
          className={cn(
            "shrink-0 rounded-xl border px-3 py-2",
            (liq.data?.marketsProviding ?? 0) > 0
              ? "border-primary/30 bg-primary/[0.07]"
              : "border-border/50 bg-muted/20",
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="relative flex h-2 w-2 shrink-0">
                {(liq.data?.marketsProviding ?? 0) > 0 && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success/60" />
                )}
                <span
                  className={cn(
                    "relative inline-flex h-2 w-2 rounded-full",
                    (liq.data?.marketsProviding ?? 0) > 0
                      ? "bg-success"
                      : "bg-muted-foreground/40",
                  )}
                />
              </span>
              <p className="min-w-0 text-xs font-body text-foreground/90">
                Providing liquidity in{" "}
                <span className="align-middle font-num text-base font-bold tabular-nums text-primary">
                  {liq.isLoading ? "…" : (liq.data?.marketsProviding ?? 0)}
                </span>{" "}
                order book{(liq.data?.marketsProviding ?? 0) === 1 ? "" : "s"}
                {liqWallets > 0 && (
                  <span className="text-muted-foreground">
                    {" "}
                    · using {liqWallets} wallet{liqWallets === 1 ? "" : "s"}
                  </span>
                )}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-num tabular-nums">
              <span className="text-muted-foreground">
                <strong className="text-foreground">
                  ${(liq.data?.totalRestingUsd ?? 0).toFixed(2)}
                </strong>{" "}
                in order books
              </span>
              <span className="text-muted-foreground">
                est{" "}
                <strong className="text-foreground">
                  ${(liq.data?.totalEstDailyUsd ?? 0).toFixed(2)}/day
                </strong>
              </span>
              <span className="text-muted-foreground">
                earned today{" "}
                <strong className="text-foreground">
                  ${(liq.data?.totalAccruedTodayUsd ?? 0).toFixed(2)}
                </strong>
              </span>
              {liqRows.length > 0 && (
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ring-1",
                    liq.data?.allBalanced
                      ? "bg-success/15 text-success ring-success/30"
                      : "bg-destructive/15 text-destructive ring-destructive/30",
                  )}
                >
                  {liq.data?.allBalanced ? "All Δ-neutral ✓" : "Imbalance"}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2 shrink-0">
          <Kpi
            label="Markets"
            value={String(rows.length)}
            sub={`${totals.pairs} paired`}
          />
          <Kpi
            label="YES legs"
            value={`${totals.yesMarkets}`}
            sub={`${fmtQty(totals.yesQty)} sh`}
            accent="success"
          />
          <Kpi
            label="NO legs"
            value={`${totals.noMarkets}`}
            sub={`${fmtQty(totals.noQty)} sh`}
            accent="danger"
          />
          <Kpi
            label="Unrealized"
            value={fmtSignedUsd(totals.unreal)}
            sub={isPaper ? `Realized ${fmtSignedUsd(totals.realized)}` : `Mark ${fmtUsd(totals.value)}`}
            accent={totals.unreal >= 0 ? "success" : "danger"}
          />
        </div>

        {/* Body */}
        {q.isLoading && rows.length === 0 ? (
          <div className="flex flex-1 min-h-0 items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 bg-background/20 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading positions…
          </div>
        ) : rows.length === 0 ? (
          <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-border/50 bg-background/20 p-2.5">
            {/* No positions yet — show the liquidity ACTIVELY PLACED per market:
                real resting orders from the database, their delta-neutral
                balance, and what each market honestly earns right now. */}
            <div className="mb-2 flex items-center justify-between">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Liquidity actively placed — {liq.data?.marketsProviding ?? 0} market
                {(liq.data?.marketsProviding ?? 0) === 1 ? "" : "s"}
              </p>
              <span className="text-[10px] font-num text-muted-foreground/70">
                est ${(liq.data?.totalEstDailyUsd ?? 0).toFixed(2)}/day
              </span>
            </div>
            {liqRows.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                {liq.isLoading
                  ? "Reading resting orders…"
                  : "No resting liquidity yet — start the engines to place delta-neutral quotes."}
              </p>
            ) : (
              <div className="space-y-1.5">
                {/* One card per MARKET — the same count as the headline. */}
                {liqByMarket.map((g) => (
                  <div
                    key={g.marketId}
                    className="rounded-lg border border-border/40 bg-card/60 px-2.5 py-2"
                    title={g.name}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="min-w-0 truncate text-xs font-medium">{g.name}</p>
                      <span
                        className={cn(
                          "shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ring-1",
                          g.balanced
                            ? "bg-success/15 text-success ring-success/30"
                            : "bg-destructive/15 text-destructive ring-destructive/30",
                        )}
                      >
                        {g.balanced ? "Δ-neutral" : `Δ ${g.imbalance}`}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground font-num tabular-nums">
                      <span>YES <strong className="text-foreground">{fmtQty(g.yes)}</strong></span>
                      <span>NO <strong className="text-foreground">{fmtQty(g.no)}</strong></span>
                      <span><strong className="text-foreground">${g.restingUsd.toFixed(2)}</strong> in book</span>
                      <span>est <strong className="text-foreground">${g.est.toFixed(2)}/day</strong></span>
                      <span>share {(g.share * 100).toFixed(2)}%</span>
                      <span className={g.underFloor === 0 ? "" : "text-destructive"}>
                        {g.underFloor === 0
                          ? "≥$1 floor ✓"
                          : `${g.underFloor} wallet${g.underFloor === 1 ? "" : "s"} under $1 floor`}
                      </span>
                      <span>accrued ${g.accrued.toFixed(4)}</span>
                    </div>
                    {/* Which wallets are providing in this book, each with its
                        own resting YES/NO and its own $1-floor verdict. */}
                    <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[9px] text-muted-foreground/80 font-num tabular-nums">
                      {g.rows.map((r) => (
                        <span
                          key={r.walletId}
                          className="inline-flex items-center gap-1 rounded bg-muted/40 px-1 py-0.5 ring-1 ring-border/40"
                          title={r.violations.join("; ") || undefined}
                        >
                          {r.walletLabel} {fmtQty(r.yesResting)}/{fmtQty(r.noResting)}
                          <span className={r.clearsFloor ? "text-success" : "text-destructive"}>
                            {r.clearsFloor ? "✓" : "✗"}
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 min-h-0 space-y-2 overflow-auto overscroll-contain pr-0.5">
            {rows.map((r) => (
              <MarketCard key={r.key} row={r} isPaper={isPaper} />
            ))}
          </div>
        )}

        {/* Footer totals */}
        {rows.length > 0 && (
          <div className="grid grid-cols-[1fr_auto] items-center gap-3 border-t border-border/45 pt-2 text-[11px] text-muted-foreground shrink-0 min-w-0">
            <span className="min-w-0 truncate font-body">
              Cost{" "}
              <span className="font-num font-semibold text-foreground/90">{fmtUsd(totals.cost)}</span>
              <span className="mx-1.5 text-border">·</span>
              Mark{" "}
              <span className="font-num font-semibold text-foreground/90">{fmtUsd(totals.value)}</span>
            </span>
            <span
              className={cn(
                "inline-flex items-center gap-1 font-num text-right shrink-0 whitespace-nowrap font-semibold tabular-nums",
                tone(totals.unreal),
              )}
            >
              {totals.unreal >= 0 ? (
                <TrendingUp className="h-3 w-3 opacity-80" />
              ) : (
                <TrendingDown className="h-3 w-3 opacity-80" />
              )}
              {fmtSignedUsd(totals.unreal)}
              {isPaper && (
                <span className={cn("ml-1 font-normal", tone(totals.realized))}>
                  · R {fmtSignedUsd(totals.realized)}
                </span>
              )}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

function MarketCard({ row, isPaper }: { row: Row; isPaper: boolean }) {
  const ageMs = row.entryMs != null ? Date.now() - row.entryMs : null;
  const pairQty = Math.min(row.yes?.qty ?? 0, row.no?.qty ?? 0);
  const pairCost = (row.yes?.avg ?? 0) + (row.no?.avg ?? 0);
  const setMark = (row.yes?.mark ?? 0) + (row.no?.mark ?? 0);
  const setProfit = pairQty > 0 ? (setMark - pairCost) * pairQty : 0;
  const sellsIn = ageMs != null ? Math.max(0, HOLD_MS - ageMs) : null;
  const paired = pairQty > 0;
  const yesQ = row.yes?.qty ?? 0;
  const noQ = row.no?.qty ?? 0;
  const balMax = Math.max(yesQ, noQ, 1);
  const yesPct = (yesQ / balMax) * 100;
  const noPct = (noQ / balMax) * 100;
  const up = row.totalUnrealized >= 0;

  return (
    <article className="group rounded-xl border border-border/50 bg-background/35 overflow-hidden transition-colors hover:border-border/70 hover:bg-background/50">
      {/* Accent rail + header */}
      <div className="flex min-w-0">
        <div
          className={cn(
            "w-1 shrink-0 self-stretch",
            up ? "bg-success/70" : row.totalUnrealized < 0 ? "bg-destructive/70" : "bg-border",
          )}
        />
        <div className="min-w-0 flex-1">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-[12px] sm:text-[13px] font-semibold font-display text-foreground leading-snug line-clamp-2 break-words">
                {row.marketName}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                <span className="inline-flex h-5 items-center rounded-md bg-muted/45 px-1.5 font-medium text-foreground/75 truncate max-w-[10rem] ring-1 ring-border/40">
                  {row.walletLabel}
                </span>
                {ageMs != null && (
                  <span className="font-num tabular-nums">Held {ageLabel(ageMs)}</span>
                )}
                {paired && (
                  <span
                    className={cn(
                      "inline-flex h-5 items-center rounded-full px-1.5 text-[9px] font-bold uppercase tracking-wider ring-1 font-display",
                      sellsIn != null && sellsIn > 0
                        ? "bg-muted/50 text-muted-foreground ring-border/60"
                        : "bg-success/12 text-success ring-success/30",
                    )}
                  >
                    {sellsIn != null && sellsIn > 0 ? `Exit ${ageLabel(sellsIn)}` : "Exit ready"}
                  </span>
                )}
                {!paired && (yesQ > 0 || noQ > 0) && (
                  <span className="inline-flex h-5 items-center rounded-full bg-warning/10 text-warning ring-1 ring-warning/25 px-1.5 text-[9px] font-bold uppercase tracking-wider">
                    One-sided
                  </span>
                )}
              </div>
            </div>
            <div className="text-right shrink-0 pt-0.5 min-w-[5rem]">
              <div
                className={cn(
                  "text-base font-num font-bold leading-none tabular-nums",
                  tone(row.totalUnrealized),
                )}
              >
                {fmtSignedUsd(row.totalUnrealized)}
              </div>
              <div className="mt-1 text-[10px] text-muted-foreground font-num tabular-nums">
                Mark {fmtUsd(row.totalValue)}
              </div>
            </div>
          </div>

          {/* Balance bar YES | NO */}
          <div className="px-3 pb-2">
            <div className="flex h-1.5 overflow-hidden rounded-full bg-muted/40 ring-1 ring-border/30">
              <div
                className="h-full bg-success/70 transition-all duration-300"
                style={{ width: `${yesPct}%` }}
                title={`YES ${fmtQty(yesQ)}`}
              />
              <div
                className="h-full bg-destructive/70 transition-all duration-300"
                style={{ width: `${noPct}%` }}
                title={`NO ${fmtQty(noQ)}`}
              />
            </div>
            <div className="mt-1 flex justify-between text-[9px] font-num tabular-nums text-muted-foreground">
              <span className="text-success/90">YES {fmtQty(yesQ)}</span>
              <span className="text-destructive/90">NO {fmtQty(noQ)}</span>
            </div>
          </div>

          {/* YES / NO blotter */}
          <div className="grid grid-cols-2 border-t border-border/40">
            <LegCell label="YES" leg={row.yes} />
            <LegCell label="NO" leg={row.no} borderLeft />
          </div>

          {/* Pair footer */}
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2 text-[10px] text-muted-foreground bg-muted/15 border-t border-border/35">
            <span className="min-w-0 truncate">
              <span className="text-muted-foreground/80">Cost</span>{" "}
              <span className="font-num font-semibold text-foreground/85">{fmtUsd(row.totalCost)}</span>
              {paired && (
                <>
                  <span className="mx-1 text-border">·</span>
                  <span className="text-muted-foreground/80">Set</span>{" "}
                  <span className="font-num tabular-nums">{pairCost.toFixed(3)}</span>
                  <span className="mx-0.5 opacity-50">→</span>
                  <span className="font-num tabular-nums">{setMark.toFixed(3)}</span>
                </>
              )}
            </span>
            <span className="font-num shrink-0 text-right whitespace-nowrap tabular-nums font-semibold">
              {isPaper ? (
                <span className={tone(row.realized)}>R {fmtSignedUsd(row.realized)}</span>
              ) : (
                <span className={tone(setProfit)}>
                  {paired && setProfit !== 0 ? fmtSignedUsd(setProfit) : "—"} set
                </span>
              )}
            </span>
          </div>
        </div>
      </div>
    </article>
  );
}

function LegCell({
  label,
  leg,
  borderLeft,
}: {
  label: "YES" | "NO";
  leg: Leg | null;
  borderLeft?: boolean;
}) {
  const isYes = label === "YES";
  const active = !!leg && leg.qty > 0;

  return (
    <div
      className={cn(
        "flex h-full min-h-[6rem] flex-col px-2.5 sm:px-3 py-2.5",
        borderLeft && "border-l border-border/40",
        active
          ? isYes
            ? "bg-success/[0.04]"
            : "bg-destructive/[0.04]"
          : "bg-card/25",
      )}
    >
      <div className="flex items-center justify-between gap-2 min-w-0">
        <span
          className={cn(
            "inline-flex h-5 items-center rounded-md px-1.5 text-[10px] font-bold uppercase tracking-wider font-display ring-1",
            !active && "opacity-45",
            isYes
              ? "bg-success/12 text-success ring-success/25"
              : "bg-destructive/12 text-destructive ring-destructive/25",
          )}
        >
          {label}
        </span>
        <span
          className={cn(
            "text-[11px] font-num font-semibold tabular-nums truncate min-w-0",
            active ? tone(leg!.unrealized) : "text-muted-foreground/45",
          )}
        >
          {active ? fmtSignedUsd(leg!.unrealized) : "—"}
        </span>
      </div>

      <div className="mt-2 grid grid-cols-3 gap-1.5 min-w-0">
        <Stat label="Qty" value={active ? fmtQty(leg!.qty) : "—"} muted={!active} />
        <Stat
          label="Avg"
          value={active ? `$${leg!.avg.toFixed(3)}` : "—"}
          muted={!active}
        />
        <Stat
          label="Mark"
          value={active ? `$${leg!.mark.toFixed(3)}` : "—"}
          muted={!active}
        />
      </div>

      <div className="mt-auto pt-2 grid grid-cols-2 gap-1.5 border-t border-border/30 min-w-0">
        <Stat label="Cost" value={active ? fmtUsd(leg!.cost) : "—"} muted={!active} />
        <Stat
          label="Value"
          value={active ? fmtUsd(leg!.value) : "—"}
          muted={!active}
          align="right"
        />
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  muted,
  align = "left",
}: {
  label: string;
  value: string;
  muted?: boolean;
  align?: "left" | "right" | "center";
}) {
  return (
    <div
      className={cn(
        "min-w-0",
        align === "right" && "text-right",
        align === "center" && "text-center",
      )}
    >
      <div className="text-[8px] font-display font-semibold uppercase tracking-wider text-muted-foreground/80 leading-none">
        {label}
      </div>
      <div
        className={cn(
          "mt-0.5 text-[11px] font-num leading-tight tabular-nums truncate",
          muted ? "text-muted-foreground/40" : "text-foreground",
        )}
        title={value}
      >
        {value}
      </div>
    </div>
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
  accent?: "success" | "danger";
}) {
  return (
    <div className="rounded-xl border border-border/45 bg-background/40 px-2 sm:px-2.5 py-1.5 min-h-[3.1rem] flex flex-col justify-center min-w-0">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display truncate">
        {label}
      </div>
      <div
        className={cn(
          "mt-0.5 text-sm font-num font-semibold leading-tight tabular-nums truncate",
          accent === "success" && "text-success",
          accent === "danger" && "text-destructive",
          !accent && "text-foreground",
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
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`;
  if (ms < 3_600_000) {
    return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;
  }
  return `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m`;
}

function tone(n: number) {
  return n > 0 ? "text-success" : n < 0 ? "text-destructive" : "text-muted-foreground";
}
