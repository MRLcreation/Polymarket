import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart,
  Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { PanelCard } from "@/components/stat-card";
import { PageHeader, ChartTip } from "@/components/page-chrome";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { paperTradingTick } from "@/lib/paper-trading.functions";
import { cn } from "@/lib/utils";
import { downloadCsv } from "@/lib/csv";
import { Download, Loader2, Play } from "lucide-react";

export const Route = createFileRoute("/_authenticated/analytics")({
  head: () => ({ meta: [{ title: "Analytics — Polymarket Liquidity Suite" }] }),
  component: AnalyticsPage,
});

function AnalyticsPage() {
  const trades = useQuery({
    queryKey: ["trades", "100"],
    queryFn: async () => {
      const { data, error } = await supabase.from("trades")
        .select("*, markets(name), wallets(label)").order("executed_at", { ascending: false }).limit(100);
      if (error) throw error; return data;
    },
  });
  const rewards30d = useQuery({
    queryKey: ["rewards", "30d"],
    queryFn: async () => {
      const since = new Date(Date.now() - 30 * 86400_000).toISOString();
      const { data, error } = await supabase.from("rewards").select("total, computed_at, market_id, markets(name)")
        .gte("computed_at", since).order("computed_at");
      if (error) throw error; return data;
    },
  });
  const positions = useQuery({
    queryKey: ["positions"],
    queryFn: async () => {
      const { data, error } = await supabase.from("positions").select("*, markets(name)");
      if (error) throw error; return data;
    },
  });

  useRealtimeInvalidate("trades", ["trades", "100"]);
  useRealtimeInvalidate("rewards", ["rewards", "30d"]);
  useRealtimeInvalidate("positions", ["positions"]);

  // Real backend bootstrap: drive the engine on an interval so charts populate from real DB rows.
  // Paper-wallet auto-seeding removed — only real user-added wallets are used.
  const qc = useQueryClient();
  const tickFn = useServerFn(paperTradingTick);
  const tick = useMutation({
    mutationFn: () => tickFn({ data: { ticks: 1 } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["trades"] });
      qc.invalidateQueries({ queryKey: ["rewards"] });
      qc.invalidateQueries({ queryKey: ["positions"] });
    },
  });

  useEffect(() => {
    tick.mutate();
    const timer = setInterval(() => tick.mutate(), 12_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pnl24 = bucketPnl(trades.data ?? []);
  const rewardDaily = bucketRewardsDaily(rewards30d.data ?? []);
  const exposure = computeExposure(positions.data ?? []);
  const perMarket = perMarketStats(trades.data ?? [], rewards30d.data ?? []);

  const [view, setView] = useState<"pnl" | "rewards" | "trades">("pnl");
  const tabs = [
    { id: "pnl" as const, label: "PnL & Exposure" },
    { id: "rewards" as const, label: "Rewards & Markets" },
    { id: "trades" as const, label: "Trade History" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <PageHeader title="Analytics" subtitle="Deep dive on simulated PnL, rewards and market performance" />
        <Button size="sm" variant="outline" onClick={() => tick.mutate()} disabled={tick.isPending}>
          {tick.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          Run engine tick
        </Button>
      </div>

      <div className="inline-flex rounded-lg border border-border/60 bg-card/40 p-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setView(t.id)}
            className={cn(
              "px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors",
              view === t.id
                ? "bg-primary text-primary-foreground shadow"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {view === "pnl" && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <PanelCard className="xl:col-span-2" title="24 Hour PnL" subtitle="Realized cumulative">
            <div className="h-72">
              <ResponsiveContainer>
                <AreaChart data={pnl24} margin={{ left: -10, right: 10 }}>
                  <defs>
                    <linearGradient id="p1" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.6} />
                      <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="oklch(1 0 0 / 0.05)" vertical={false} />
                  <XAxis dataKey="t" tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip content={<ChartTip />} />
                  <Area type="monotone" dataKey="pnl" stroke="var(--chart-1)" strokeWidth={2} fill="url(#p1)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </PanelCard>

          <PanelCard title="Inventory Exposure" subtitle="YES vs NO bias across book">
            <div className="h-56">
              <ResponsiveContainer>
                <PieChart>
                  <Pie data={exposure} dataKey="value" innerRadius={50} outerRadius={85} stroke="none">
                    {exposure.map((_: unknown, i: number) => (
                      <Cell key={i} fill={i === 0 ? "var(--bid)" : "var(--ask)"} />
                    ))}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-2 flex justify-between text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-bid" /> YES {exposure[0]?.value ?? 0}%</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-ask" /> NO {exposure[1]?.value ?? 0}%</span>
            </div>
          </PanelCard>
        </div>
      )}

      {view === "rewards" && (
        <div className="grid gap-4 md:grid-cols-2">
          <PanelCard title="Reward Earnings" subtitle="Daily LP rewards — last 30 days">
            <div className="h-60">
              <ResponsiveContainer>
                <LineChart data={rewardDaily} margin={{ left: -10, right: 10 }}>
                  <CartesianGrid stroke="oklch(1 0 0 / 0.05)" vertical={false} />
                  <XAxis dataKey="t" tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip content={<ChartTip />} />
                  <Line type="monotone" dataKey="v" stroke="var(--chart-2)" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </PanelCard>

          <PanelCard title="Market Performance" subtitle="Rewards vs PnL by market">
            <div className="h-60">
              <ResponsiveContainer>
                <BarChart data={perMarket} margin={{ left: -10, right: 10 }}>
                  <CartesianGrid stroke="oklch(1 0 0 / 0.05)" vertical={false} />
                  <XAxis dataKey="name" tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }} axisLine={false} tickLine={false} />
                  <Tooltip content={<ChartTip />} />
                  <Bar dataKey="rewards" fill="var(--chart-2)" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="pnl" fill="var(--chart-1)" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </PanelCard>
        </div>
      )}

      {view === "trades" && (

      <PanelCard
        title="Trade History"
        subtitle={`${trades.data?.length ?? 0} recent fills`}
        right={
          <Button
            size="sm"
            variant="outline"
            disabled={(trades.data?.length ?? 0) === 0}
            onClick={() =>
              downloadCsv(
                `trades-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}`,
                ["executed_at", "wallet", "market", "side", "price", "size", "fee_usdc", "pnl", "paper"],
                (trades.data ?? []).map((t: any) => [
                  t.executed_at, t.wallets?.label ?? t.wallet_id, t.markets?.name ?? t.market_id,
                  t.side, t.price, t.size, t.fee_usdc ?? 0, t.pnl ?? 0, t.paper ? "yes" : "no",
                ]),
              )
            }
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
        }
      >
        <div className="mobile-table-scroll overflow-x-auto max-w-full" data-mobile-scroll="true">
          <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                <th className="px-3 py-2 font-medium">Time</th>
                <th className="px-3 py-2 font-medium">Wallet</th>
                <th className="px-3 py-2 font-medium">Market</th>
                <th className="px-3 py-2 font-medium">Side</th>
                <th className="px-3 py-2 font-medium text-right">Price</th>
                <th className="px-3 py-2 font-medium text-right">Size</th>
                <th className="px-3 py-2 font-medium text-right">PnL</th>
              </tr>
            </thead>
            <tbody>
              {(trades.data ?? []).slice(0, 20).map((t: any) => (
                <tr key={t.id} className="border-t border-border/60 hover:bg-accent/30">
                  <td className="px-3 py-2 text-xs text-muted-foreground">{new Date(t.executed_at).toLocaleTimeString()}</td>
                  <td className="px-3 py-2 text-xs truncate max-w-[120px]">{t.wallets?.label ?? "—"}</td>
                  <td className="px-3 py-2 truncate max-w-[280px]">{t.markets?.name ?? "—"}</td>
                  <td className="px-3 py-2">
                    <span className={cn("text-[11px] rounded-full px-2 py-0.5 ring-1",
                      t.side === "BUY" ? "bg-success/15 text-success ring-success/30" : "bg-destructive/15 text-destructive ring-destructive/30",
                    )}>{t.side}</span>
                  </td>
                  <td className="px-3 py-2 text-right text-tabular">{Number(t.price).toFixed(4)}</td>
                  <td className="px-3 py-2 text-right text-tabular">{Number(t.size).toLocaleString()}</td>
                  <td className={cn("px-3 py-2 text-right text-tabular", Number(t.pnl) >= 0 ? "text-success" : "text-destructive")}>
                    {Number(t.pnl) >= 0 ? "+" : ""}{Number(t.pnl).toFixed(2)}
                  </td>
                </tr>
              ))}
              {(trades.data?.length ?? 0) === 0 && (
                <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">No trades yet — paper engine will populate soon.</td></tr>
              )}
            </tbody>
          </table></div>
        </div>
      </PanelCard>
      )}
    </div>
  );
}

function bucketPnl(trades: { pnl: number | string; executed_at: string }[]) {
  const buckets = new Map<string, number>();
  const now = Date.now();
  for (let i = 23; i >= 0; i--) {
    const h = new Date(now - i * 3600_000).getUTCHours();
    buckets.set(`${String(h).padStart(2, "0")}:00`, 0);
  }
  const ordered = [...trades].sort((a, b) => +new Date(a.executed_at) - +new Date(b.executed_at));
  let cum = 0;
  for (const t of ordered) {
    const h = new Date(t.executed_at).getUTCHours();
    const k = `${String(h).padStart(2, "0")}:00`;
    if (!buckets.has(k)) continue;
    cum += Number(t.pnl);
    buckets.set(k, Math.round(cum));
  }
  return Array.from(buckets.entries()).map(([t, pnl]) => ({ t, pnl }));
}

function bucketRewardsDaily(rewards: { total: number | string; computed_at: string }[]) {
  const buckets = new Map<string, number>();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400_000);
    buckets.set(d.toISOString().slice(5, 10), 0);
  }
  for (const r of rewards) {
    const k = new Date(r.computed_at).toISOString().slice(5, 10);
    if (!buckets.has(k)) continue;
    buckets.set(k, (buckets.get(k) ?? 0) + Number(r.total));
  }
  return Array.from(buckets.entries()).map(([t, v]) => ({ t, v: Math.round(v * 100) / 100 }));
}

function computeExposure(positions: { side: string; quantity: number | string }[]) {
  const yes = positions.filter((p) => p.side === "BUY").reduce((a, p) => a + Number(p.quantity), 0);
  const no  = positions.filter((p) => p.side === "SELL").reduce((a, p) => a + Number(p.quantity), 0);
  const total = yes + no || 1;
  return [
    { name: "YES exposure", value: Math.round((yes / total) * 100) },
    { name: "NO exposure", value: Math.round((no / total) * 100) },
  ];
}

function perMarketStats(
  trades: any[],
  rewards: { total: number | string; market_id: string | null; markets?: { name: string } | null }[],
) {
  const map = new Map<string, { name: string; pnl: number; rewards: number }>();
  for (const t of trades) {
    const key = t.market_id; const name = t.markets?.name?.split(" ").slice(0, 2).join(" ") ?? "—";
    const e = map.get(key) ?? { name, pnl: 0, rewards: 0 };
    e.pnl += Number(t.pnl); map.set(key, e);
  }
  for (const r of rewards) {
    const key = r.market_id; if (!key) continue;
    const name = r.markets?.name?.split(" ").slice(0, 2).join(" ") ?? "—";
    const e = map.get(key) ?? { name, pnl: 0, rewards: 0 };
    e.rewards += Number(r.total); map.set(key, e);
  }
  return Array.from(map.values()).slice(0, 6).map((e) => ({
    name: e.name, pnl: Math.round(e.pnl), rewards: Math.round(e.rewards),
  }));
}
