// Market Intelligence dashboard — the scanner's ranked output, live.
// Every number here is an ANALYZED market object from the engine; this page
// (like the Decision Engine) never touches raw API data.
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { getActiveLiquidity, getMarketIntelligence } from "@/lib/market-intelligence.functions";
import type { MarketIntelligence } from "@/engine/market/scorer";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/market-intelligence")({
  head: () => ({ meta: [{ title: "Market Intelligence — Polymarket Liquidity Suite" }] }),
  component: MarketIntelligencePage,
});

const card = "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";
const INTERVALS = [5, 10, 30, 60] as const;

type SortKey =
  | "marketQualityScore"
  | "rewardScore"
  | "liquidityScore"
  | "competitionScore"
  | "capitalEfficiency"
  | "riskScore"
  | "estDaily"
  | "spread";

function sortValue(m: MarketIntelligence, k: SortKey): number {
  if (k === "estDaily") return m.detail.reward.estDailyUsd;
  if (k === "spread") return m.detail.spread;
  return m[k];
}

function RecBadge({ rec }: { rec: MarketIntelligence["recommendation"] }) {
  const tone =
    rec === "TRADE"
      ? "bg-success/15 text-success ring-success/30"
      : rec === "MONITOR"
        ? "bg-warning/15 text-warning ring-warning/30"
        : "bg-destructive/15 text-destructive ring-destructive/30";
  return (
    <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ring-1", tone)}>
      {rec}
    </span>
  );
}

function MarketIntelligencePage() {
  const [intervalSec, setIntervalSec] = useState<(typeof INTERVALS)[number]>(5);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("marketQualityScore");
  const [sortDesc, setSortDesc] = useState(true);

  const q = useQuery({
    queryKey: ["market-intelligence", intervalSec],
    queryFn: () => getMarketIntelligence({ data: { intervalSec } }),
    refetchInterval: intervalSec * 1000,
  });

  // Where we are ACTUALLY resting liquidity right now — real orders, real
  // books, real accruals. The operator's most important panel.
  const liq = useQuery({
    queryKey: ["active-liquidity"],
    queryFn: () => getActiveLiquidity({ data: { paper_mode: true } }),
    refetchInterval: Math.max(10, intervalSec) * 1000,
  });

  const rows = useMemo(() => {
    const all = q.data?.ranked ?? [];
    const filtered = search
      ? all.filter((m) => m.question.toLowerCase().includes(search.toLowerCase()))
      : all;
    return [...filtered].sort(
      (a, b) => (sortValue(b, sortKey) - sortValue(a, sortKey)) * (sortDesc ? 1 : -1),
    );
  }, [q.data, search, sortKey, sortDesc]);

  const clickSort = (k: SortKey) => {
    if (k === sortKey) setSortDesc((d) => !d);
    else {
      setSortKey(k);
      setSortDesc(true);
    }
  };

  const Th = ({ k, label }: { k: SortKey; label: string }) => (
    <th
      className="cursor-pointer select-none whitespace-nowrap px-2 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-muted-foreground hover:text-foreground"
      onClick={() => clickSort(k)}
      title="Click to sort"
    >
      {label}
      {sortKey === k ? (sortDesc ? " ↓" : " ↑") : ""}
    </th>
  );

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      <section className={cn(card, "p-3.5 sm:p-5")}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold font-display">Market Intelligence</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Every reward market analyzed before a single order is considered —{" "}
              {q.data ? `${q.data.analyzedCount} analyzed, ${q.data.skipped.length} skipped` : "scanning…"}
              {q.data ? ` · ${new Date(q.data.scannedAtMs).toLocaleTimeString()}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search markets…"
              className="h-8 w-44 rounded-lg border border-border/60 bg-background/40 px-2.5 text-xs outline-none focus:border-primary/50"
            />
            <select
              value={intervalSec}
              onChange={(e) => setIntervalSec(Number(e.target.value) as (typeof INTERVALS)[number])}
              className="h-8 rounded-lg border border-border/60 bg-background/40 px-2 text-xs"
              title="Auto-refresh interval"
            >
              {INTERVALS.map((s) => (
                <option key={s} value={s}>
                  every {s}s
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* ── ACTIVE LIQUIDITY — where we are actually resting, and what it earns ── */}
      <section className={cn(card, "p-3.5 sm:p-4")}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
          <h2 className="text-sm font-semibold font-display">
            Providing Liquidity —{" "}
            <span className="text-primary">{liq.data?.marketsProviding ?? "…"} market
            {(liq.data?.marketsProviding ?? 0) === 1 ? "" : "s"}</span>
          </h2>
          <div className="flex items-center gap-3 text-xs">
            <span>
              Est <strong className="font-num">${(liq.data?.totalEstDailyUsd ?? 0).toFixed(2)}/day</strong>
            </span>
            <span>
              Accrued today{" "}
              <strong className="font-num">${(liq.data?.totalAccruedTodayUsd ?? 0).toFixed(4)}</strong>
            </span>
            <span
              className={cn(
                "inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ring-1",
                liq.data?.allBalanced !== false
                  ? "bg-success/15 text-success ring-success/30"
                  : "bg-destructive/15 text-destructive ring-destructive/30",
              )}
            >
              {liq.data?.allBalanced !== false ? "Delta-Neutral ✓" : "IMBALANCED"}
            </span>
          </div>
        </div>
        {liq.data && liq.data.rows.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">
            No resting orders right now — the engine places pairs when markets pass the quality
            gate. Start the engines and give it a tick.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="border-b border-border/50">
                <tr className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  <th className="px-2 py-1.5 text-left">Market</th>
                  <th className="px-2 py-1.5 text-left">Wallet</th>
                  <th className="px-2 py-1.5 text-right">YES resting</th>
                  <th className="px-2 py-1.5 text-right">NO resting</th>
                  <th className="px-2 py-1.5 text-center">Δ</th>
                  <th className="px-2 py-1.5 text-right">Share</th>
                  <th className="px-2 py-1.5 text-right">Pool/day</th>
                  <th className="px-2 py-1.5 text-right">Est $/day</th>
                  <th className="px-2 py-1.5 text-center">$1 floor</th>
                  <th className="px-2 py-1.5 text-right">Accrued today</th>
                </tr>
              </thead>
              <tbody>
                {(liq.data?.rows ?? []).map((r) => (
                  <tr key={`${r.walletId}-${r.marketId}`} className="border-b border-border/30">
                    <td className="max-w-55 truncate px-2 py-1.5 font-medium" title={r.violations.join("; ") || r.marketName}>
                      {r.marketName}
                    </td>
                    <td className="px-2 py-1.5 text-muted-foreground">{r.walletLabel}</td>
                    <td className="px-2 py-1.5 text-right font-num tabular-nums">{r.yesResting}</td>
                    <td className="px-2 py-1.5 text-right font-num tabular-nums">{r.noResting}</td>
                    <td className={cn("px-2 py-1.5 text-center font-bold", r.balanced ? "text-success" : "text-destructive")}>
                      {r.balanced ? "✓" : r.imbalance}
                    </td>
                    <td className="px-2 py-1.5 text-right font-num tabular-nums">
                      {(r.share * 100).toFixed(3)}%
                    </td>
                    <td className="px-2 py-1.5 text-right font-num tabular-nums">${r.poolUsdPerDay.toFixed(0)}</td>
                    <td className="px-2 py-1.5 text-right font-num font-semibold tabular-nums">
                      ${r.estDailyUsd.toFixed(2)}
                    </td>
                    <td className={cn("px-2 py-1.5 text-center", r.clearsFloor ? "text-success" : "text-destructive")}>
                      {r.clearsFloor ? "✓" : "✗ pays $0"}
                    </td>
                    <td className="px-2 py-1.5 text-right font-num tabular-nums">
                      ${r.accruedTodayUsd.toFixed(4)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={cn(card)}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="border-b border-border/50 bg-background/30">
              <tr>
                <th className="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Market
                </th>
                <Th k="marketQualityScore" label="Quality" />
                <Th k="rewardScore" label="Reward" />
                <Th k="liquidityScore" label="Liquidity" />
                <Th k="competitionScore" label="Compete" />
                <Th k="capitalEfficiency" label="Cap Eff" />
                <Th k="riskScore" label="Risk" />
                <Th k="spread" label="Spread" />
                <Th k="estDaily" label="Est $/day" />
                <th className="px-2 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Mid · Pool
                </th>
                <th className="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Recommendation
                </th>
              </tr>
            </thead>
            <tbody>
              {q.isLoading && (
                <tr>
                  <td colSpan={11} className="px-3 py-8 text-center text-muted-foreground">
                    Scanning every reward market…
                  </td>
                </tr>
              )}
              {rows.map((m) => (
                <tr key={m.marketId} className="border-b border-border/30 hover:bg-background/30">
                  <td className="max-w-[260px] truncate px-3 py-2 font-medium" title={m.question}>
                    {m.question}
                    <span className="ml-1.5 text-[10px] text-muted-foreground">
                      conf {(m.confidence * 100).toFixed(0)}%
                    </span>
                  </td>
                  <td className="px-2 py-2 text-right font-num font-semibold tabular-nums">
                    {m.marketQualityScore}
                  </td>
                  <td className="px-2 py-2 text-right font-num tabular-nums">{m.rewardScore}</td>
                  <td className="px-2 py-2 text-right font-num tabular-nums">{m.liquidityScore}</td>
                  <td className="px-2 py-2 text-right font-num tabular-nums">{m.competitionScore}</td>
                  <td className="px-2 py-2 text-right font-num tabular-nums">{m.capitalEfficiency}</td>
                  <td
                    className={cn(
                      "px-2 py-2 text-right font-num tabular-nums",
                      m.riskScore >= 60 ? "text-destructive" : m.riskScore >= 40 ? "text-warning" : "text-success",
                    )}
                  >
                    {m.riskScore}
                  </td>
                  <td className="px-2 py-2 text-right font-num tabular-nums">
                    {(m.detail.spread * 100).toFixed(1)}¢
                  </td>
                  <td className="px-2 py-2 text-right font-num tabular-nums">
                    ${m.detail.reward.estDailyUsd.toFixed(2)}
                  </td>
                  <td className="px-2 py-2 text-right font-num tabular-nums text-muted-foreground">
                    {(m.detail.midpoint * 100).toFixed(0)}¢ · ${m.detail.poolUsdPerDay.toFixed(0)}
                  </td>
                  <td className="px-3 py-2" title={m.recommendationReason}>
                    <RecBadge rec={m.recommendation} />
                  </td>
                </tr>
              ))}
              {!q.isLoading && rows.length === 0 && (
                <tr>
                  <td colSpan={11} className="px-3 py-8 text-center text-muted-foreground">
                    No markets match.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
