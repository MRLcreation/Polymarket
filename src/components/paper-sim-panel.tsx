import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Play, Pause, RotateCcw, Activity } from "lucide-react";
import { toast } from "sonner";
import { PanelCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  paperTradingTick,
  resetPaperState,
} from "@/lib/paper-trading.functions";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";

export function PaperSimPanel() {
  const qc = useQueryClient();
  const tickFn = useServerFn(paperTradingTick);
  const resetFn = useServerFn(resetPaperState);

  const [auto, setAuto] = useState(false);
  const [intervalSec, setIntervalSec] = useState(5);
  const [ticksPerCycle, setTicksPerCycle] = useState(1);
  const [lastResult, setLastResult] = useState<{ fills: number; rewards: number; at: number } | null>(null);
  const timerRef = useRef<number | null>(null);

  useRealtimeInvalidate("trades", ["paper-sim-stats"]);
  useRealtimeInvalidate("rewards", ["paper-sim-stats"]);

  // Paper-wallet auto-seeding removed — users now bring their own real Polygon wallets.

  const { data: stats } = useQuery({
    queryKey: ["paper-sim-stats"],
    refetchInterval: 5000,
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 3600_000).toISOString();
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return null;
      // Signed-in user's paper wallets only — matches the dashboard's other panels
      // Do NOT select rewards_usdc from the browser client — that column is not
      // granted to authenticated (added after column-level lockdown) and causes
      // the entire wallets query to fail → Paper panel shows $0.
      const walletsRes = await supabase
        .from("wallets")
        .select("id,balance_usdc,balance")
        .eq("user_id", auth.user.id)
        .eq("paper_mode", true);
      const walletIds = (walletsRes.data ?? []).map((w) => w.id);
      // Everything else in parallel, scoped to this user's wallets
      const [tradesRes, rewardsRes, ordersRes, positionsRes] = await Promise.all([
        walletIds.length > 0
          ? supabase.from("trades").select("pnl,executed_at", { count: "exact" }).in("wallet_id", walletIds).gte("executed_at", since)
          : Promise.resolve({ data: [] as { pnl: number; executed_at: string }[], count: 0 }),
        walletIds.length > 0
          ? supabase.from("rewards").select("total,sigma,loss,objective", { count: "exact" }).in("wallet_id", walletIds).gte("computed_at", since)
          : Promise.resolve({ data: [] as { total: number; sigma: number; loss: number; objective: number }[], count: 0 }),
        walletIds.length > 0
          ? supabase.from("orders").select("id", { count: "exact", head: true }).in("wallet_id", walletIds).gte("created_at", since)
          : Promise.resolve({ count: 0 }),
        walletIds.length > 0
          ? supabase.from("positions").select("quantity,avg_price,last_mark").in("wallet_id", walletIds).eq("status","open").gt("quantity", 0)
          : Promise.resolve({ data: [] as { quantity: number; avg_price: number; last_mark: number | null }[] }),
      ]);
      const pnl24h = (tradesRes.data ?? []).reduce((a, t) => a + Number(t.pnl ?? 0), 0);
      const rewardRows = rewardsRes.data ?? [];
      const rewardSum = rewardRows.reduce((a, r) => a + Number(r.total ?? 0), 0);
      const sigmaRows = rewardRows.filter((r) => Number(r.sigma ?? 0) > 0);
      const avgSigma = sigmaRows.length
        ? sigmaRows.reduce((a, r) => a + Number(r.sigma), 0) / sigmaRows.length
        : 0;
      const avgObjective = rewardRows.length
        ? rewardRows.reduce((a, r) => a + Number(r.objective ?? 0), 0) / rewardRows.length
        : 0;
      // Equity = free cash + estimated LP rewards (Σ rewards.total) + open marks.
      // rewards_usdc column is not granted to browser client — use rewards table sum.
      const cashBalance = (walletsRes.data ?? []).reduce((a, w) => a + Number(w.balance_usdc ?? 0), 0);
      const rewardsBalance = rewardSum;
      const seedBalance = (walletsRes.data ?? []).reduce((a, w) => a + Number(w.balance ?? 0), 0);
      const positionValue = (positionsRes.data ?? []).reduce((a, p) => a + Number(p.quantity) * Number(p.last_mark ?? p.avg_price), 0);
      const totalValue = cashBalance + rewardsBalance + positionValue;
      return {
        trades24h: tradesRes.count ?? 0,
        orders24h: ordersRes.count ?? 0,
        rewards24h: rewardsRes.count ?? 0,
        pnl24h,
        rewardSum,
        cashBalance,
        rewardsBalance,
        positionValue,
        totalValue,
        seedBalance,
        avgSigma,
        avgObjective,
      };
    },

  });

  // Per-wallet liveness: last fill at + orders/fills counts in last hour
  const { data: liveness } = useQuery({
    queryKey: ["paper-wallet-liveness"],
    refetchInterval: 8000,
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [];
      const { data: ws } = await supabase
        .from("wallets").select("id,label,role,balance_usdc")
        .eq("user_id", auth.user.id).eq("paper_mode", true);
      if (!ws?.length) return [];
      const hourAgo = new Date(Date.now() - 3600_000).toISOString();
      const ids = ws.map((w) => w.id);
      const [ordersRes, fillsRes, lastFillRes] = await Promise.all([
        supabase.from("orders").select("wallet_id").in("wallet_id", ids).eq("paper", true).gte("created_at", hourAgo),
        supabase.from("trades").select("wallet_id").in("wallet_id", ids).eq("paper", true).gte("executed_at", hourAgo),
        supabase.from("trades").select("wallet_id,executed_at").in("wallet_id", ids).eq("paper", true).order("executed_at", { ascending: false }).limit(50),
      ]);
      const orderCount = new Map<string, number>();
      const fillCount = new Map<string, number>();
      const lastFill = new Map<string, string>();
      for (const o of ordersRes.data ?? []) orderCount.set(o.wallet_id, (orderCount.get(o.wallet_id) ?? 0) + 1);
      for (const t of fillsRes.data ?? []) fillCount.set(t.wallet_id, (fillCount.get(t.wallet_id) ?? 0) + 1);
      for (const t of lastFillRes.data ?? []) if (!lastFill.has(t.wallet_id)) lastFill.set(t.wallet_id, t.executed_at as string);
      return ws.map((w) => ({
        id: w.id, label: w.label, role: w.role,
        balance: Number(w.balance_usdc ?? 0),
        orders1h: orderCount.get(w.id) ?? 0,
        fills1h: fillCount.get(w.id) ?? 0,
        lastFillAt: lastFill.get(w.id) ?? null,
      }));
    },
  });

  const tickMut = useMutation({
    mutationFn: () => tickFn({ data: { ticks: ticksPerCycle } }),
    onSuccess: (r) => {
      setLastResult({ fills: r.fills, rewards: r.rewards, at: Date.now() });
      qc.invalidateQueries({ queryKey: ["paper-sim-stats"] });
      qc.invalidateQueries({ queryKey: ["wallets"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const resetMut = useMutation({
    mutationFn: () => resetFn({}),
    onSuccess: () => {
      toast.success("Paper state reset");
      setLastResult(null);
      qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  useEffect(() => {
    if (!auto) {
      if (timerRef.current) window.clearInterval(timerRef.current);
      timerRef.current = null;
      return;
    }
    const ms = Math.max(2, intervalSec) * 1000;
    timerRef.current = window.setInterval(() => {
      if (!tickMut.isPending) tickMut.mutate();
    }, ms);
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [auto, intervalSec, tickMut]);

  return (
    <PanelCard
      title="Paper Trading Simulator"
      subtitle="Synthetic execution against live midpoints — no real orders"
    >
      {/* ── Account balance section ─────────────────────────────────── */}
      <div className="rounded-xl border border-border bg-muted/30 p-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1">Equity (Paper)</div>
            <div className="text-2xl font-num">
              ${(stats?.totalValue ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div className="text-[11px] text-muted-foreground mt-1">
              Free pUSD + LP Rewards + Positions at mark · seed ${(stats?.seedBalance ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} pUSD
            </div>
          </div>
          <div className="flex flex-wrap gap-8">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Free pUSD</div>
              <div className="text-lg font-num">
                ${(stats?.cashBalance ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <div className="text-[10px] text-muted-foreground">available to quote</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">LP Rewards (est.)</div>
              <div className={cn("text-lg font-num", (stats?.rewardsBalance ?? 0) > 0 ? "text-success" : "text-muted-foreground")}>
                ${(stats?.rewardsBalance ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <div className="text-[10px] text-muted-foreground">Σ reward ticks · paper estimate, not venue cash</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">In Open Positions</div>
              <div className={cn("text-lg font-num", (stats?.positionValue ?? 0) > 0 ? "text-warning" : "text-muted-foreground")}>
                ${(stats?.positionValue ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <div className="text-[10px] text-muted-foreground">pUSD parked until SELL fills</div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Performance stats grid ───────────────────────────────────── */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Realized PnL 24h" value={`${(stats?.pnl24h ?? 0) >= 0 ? "+" : ""}$${(stats?.pnl24h ?? 0).toFixed(2)}`} tone={(stats?.pnl24h ?? 0) >= 0 ? "success" : "warning"} hint="From closed SELL fills" />
        <Stat label="Fills (24h)" value={String(stats?.trades24h ?? 0)} />
        <Stat label="Reward score (sum)" value={(stats?.rewardSum ?? 0).toFixed(2)} />
      </div>

      {/* M6b: volatility + objective row */}
      <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Stat
          label="Avg volatility σ"
          value={(stats?.avgSigma ?? 0) === 0 ? "—" : (stats!.avgSigma * 100).toFixed(3) + "%"}
          hint="Std-dev of price returns (warming up until ~12 ticks)"
        />
        <Stat
          label="Avg objective (R−L)"
          value={(stats?.avgObjective ?? 0).toFixed(4)}
          tone={(stats?.avgObjective ?? 0) >= 0 ? "success" : "warning"}
          hint="Reward minus adverse-selection loss per tick"
        />
        <Stat label="Reward rows (24h)" value={String(stats?.rewards24h ?? 0)} />
      </div>

      <div className="mt-5 grid gap-4 md:grid-cols-3">
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">Auto-tick interval (s)</Label>
          <Input type="number" min={2} max={300} step={1} value={intervalSec}
            onChange={(e) => setIntervalSec(Math.max(2, Number(e.target.value) || 5))} />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">Ticks per cycle</Label>
          <Input type="number" min={1} max={10} step={1} value={ticksPerCycle}
            onChange={(e) => setTicksPerCycle(Math.min(10, Math.max(1, Number(e.target.value) || 1)))} />
        </div>
        <div className="flex items-end gap-2">
          <Button
            className="flex-1"
            variant={auto ? "secondary" : "default"}
            onClick={() => setAuto((v) => !v)}
          >
            {auto ? <Pause className="h-4 w-4 mr-2" /> : <Play className="h-4 w-4 mr-2" />}
            {auto ? "Stop auto" : "Start auto"}
          </Button>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Activity className={cn("h-3.5 w-3.5", auto ? "text-success animate-pulse" : "text-muted-foreground")} />
          {auto ? `Auto-ticking every ${intervalSec}s` : "Idle — run a cycle manually or start auto"}
          {lastResult && (
            <span className="ml-2">· last: {lastResult.fills} fills, {lastResult.rewards} reward rows</span>
          )}
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={resetMut.isPending} onClick={() => resetMut.mutate()}>
            {resetMut.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RotateCcw className="h-4 w-4 mr-2" />}
            Reset state
          </Button>
          <Button size="sm" disabled={tickMut.isPending} onClick={() => tickMut.mutate()}>
            {tickMut.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Play className="h-4 w-4 mr-2" />}
            Run cycle
          </Button>
        </div>
      </div>



      {liveness && liveness.length > 0 && (
        <div className="mt-5">
          <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2">Per-wallet activity (last hour)</div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {liveness.map((w) => {
              const ageMs = w.lastFillAt ? Date.now() - new Date(w.lastFillAt).getTime() : null;
              const stuck = ageMs === null || ageMs > 5 * 60_000;
              return (
                <div key={w.id} className="rounded-lg border border-border/60 p-3">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-medium">{w.label}</div>
                    <span className={cn("text-[10px] px-1.5 py-0.5 rounded", stuck ? "bg-warning/15 text-warning" : "bg-success/15 text-success")}>
                      {stuck ? "stuck" : "live"}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {w.role} · ${w.balance.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                  </div>
                  <div className="mt-1 text-xs text-tabular">
                    {w.orders1h} orders · <span className={w.fills1h > 0 ? "text-success" : "text-muted-foreground"}>{w.fills1h} fills</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    last fill: {w.lastFillAt ? `${Math.floor((ageMs ?? 0) / 60000)}m ago` : "—"}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </PanelCard>
  );
}

function Stat({ label, value, tone, hint }: { label: string; value: string; tone?: "success" | "warning"; hint?: string }) {
  return (
    <div className="rounded-lg border border-border/60 p-3">
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={cn("mt-1 text-xl font-semibold text-tabular", tone === "success" && "text-success", tone === "warning" && "text-warning")}>{value}</div>
      {hint && <div className="mt-0.5 text-[10px] text-muted-foreground/70 leading-tight">{hint}</div>}
    </div>
  );
}
