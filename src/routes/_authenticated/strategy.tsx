import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import {
  Sparkles,
  Zap,
  AlertTriangle,
  Loader2,
  Save,
  Activity,
  Settings2,
  Shield,
  Gauge,
} from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { setStrategyMode, saveStrategySettings } from "@/lib/api.functions";
import { resetPaperState, wipeAndReseedAccount } from "@/lib/paper-trading.functions";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { ModeBadge, useTradingMode } from "@/hooks/use-trading-mode";
import { WorkerStatusPanel } from "@/components/worker-status-panel";
import { PaperSimPanel } from "@/components/paper-sim-panel";

type StrategyRow = {
  mode: "delta_neutral" | "directional";
  engine_running: boolean;
  extreme_odds_override: boolean;
  lambda_dir: number;
  daily_loss_limit: number;
  exposure_limit: number;
  order_cap: number;
  deploy_fraction?: number | null;
  markets_per_tick?: number | null;
  entry_fill_secs?: number | null;
  close_after_secs?: number | null;
};

type WalletRow = {
  id: string;
  label: string;
  paper_mode: boolean;
  status: string;
  strategy_settings: StrategyRow | StrategyRow[] | null;
};

const card =
  "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";

export const Route = createFileRoute("/_authenticated/strategy")({
  head: () => ({ meta: [{ title: "Strategy Control — Polymarket Liquidity Suite" }] }),
  component: StrategyPage,
});

function StrategyPage() {
  const qc = useQueryClient();
  const { mode: tradingMode, isPaper } = useTradingMode();
  const saveMode = useServerFn(setStrategyMode);
  const saveSettings = useServerFn(saveStrategySettings);

  useRealtimeInvalidate("strategy_settings", ["strategy-wallets", tradingMode]);
  useRealtimeInvalidate("risk_events", ["risk-events-24h"]);

  // Same paper/live filter as Dashboard / Engine / Markets
  const { data: wallets = [], isLoading, isError, error } = useQuery({
    queryKey: ["strategy-wallets", tradingMode],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [] as WalletRow[];
      const { data, error } = await supabase
        .from("wallets")
        .select(
          "id,label,paper_mode,status,strategy_settings(mode,engine_running,extreme_odds_override,lambda_dir,daily_loss_limit,exposure_limit,order_cap,deploy_fraction,markets_per_tick,entry_fill_secs,close_after_secs)",
        )
        .eq("user_id", auth.user.id)
        .eq("status", "active")
        .eq("paper_mode", isPaper)
        .order("created_at");
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as WalletRow[];
    },
    staleTime: 5_000,
    placeholderData: (prev) => prev,
  });

  const [walletId, setWalletId] = useState<string | null>(null);
  useEffect(() => {
    setWalletId(null);
  }, [tradingMode]);
  useEffect(() => {
    if (!walletId && wallets.length > 0) setWalletId(wallets[0].id);
    if (walletId && wallets.length > 0 && !wallets.some((w) => w.id === walletId)) {
      setWalletId(wallets[0]?.id ?? null);
    }
  }, [wallets, walletId]);

  const selected = wallets.find((w) => w.id === walletId);
  const rawSettings = selected?.strategy_settings;
  const settings = Array.isArray(rawSettings) ? rawSettings[0] : rawSettings ?? undefined;
  const currentMode = settings?.mode ?? "delta_neutral";
  const engineRunning = settings?.engine_running === true;
  const extremeOdds = settings?.extreme_odds_override ?? true;
  const isPaperWallet = isPaper;

  const { data: events24h = 0 } = useQuery({
    queryKey: ["risk-events-24h", walletId],
    enabled: !!walletId,
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 3600_000).toISOString();
      const { count, error } = await supabase
        .from("risk_events")
        .select("id", { count: "exact", head: true })
        .eq("wallet_id", walletId!)
        .gte("occurred_at", since);
      if (error) throw new Error(error.message);
      return count ?? 0;
    },
    staleTime: 8_000,
    placeholderData: (prev) => prev,
  });

  // Estimated LP rewards (Σ rewards.total) — paper uses score→USD estimate, not venue cash.
  const { data: rewardsInfo } = useQuery({
    queryKey: ["strategy-rewards", walletId],
    enabled: !!walletId,
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 3600_000).toISOString();
      const { data, error } = await supabase
        .from("rewards")
        .select("total")
        .eq("wallet_id", walletId!)
        .gte("computed_at", since)
        .limit(5000);
      if (error) throw new Error(error.message);
      const rows = data ?? [];
      const sum = rows.reduce((a, r) => a + Number(r.total ?? 0), 0);
      return { sum, ticks: rows.length };
    },
    staleTime: 8_000,
    refetchInterval: 12_000,
  });

  const defaultLimits = isPaperWallet
    ? { lambda_dir: 1.5, daily_loss_limit: 500, exposure_limit: 5000, order_cap: 200 }
    : { lambda_dir: 1.5, daily_loss_limit: 50, exposure_limit: 500, order_cap: 50 };

  const [limits, setLimits] = useState(defaultLimits);
  useEffect(() => {
    setLimits({
      lambda_dir: Number.isFinite(Number(settings?.lambda_dir))
        ? Number(settings!.lambda_dir)
        : defaultLimits.lambda_dir,
      daily_loss_limit: Number.isFinite(Number(settings?.daily_loss_limit))
        ? Number(settings!.daily_loss_limit)
        : defaultLimits.daily_loss_limit,
      exposure_limit: Number.isFinite(Number(settings?.exposure_limit))
        ? Number(settings!.exposure_limit)
        : defaultLimits.exposure_limit,
      order_cap: Number.isFinite(Number(settings?.order_cap))
        ? Number(settings!.order_cap)
        : defaultLimits.order_cap,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    walletId,
    settings?.lambda_dir,
    settings?.daily_loss_limit,
    settings?.exposure_limit,
    settings?.order_cap,
    isPaperWallet,
  ]);

  const [knobs, setKnobs] = useState({
    deploy_fraction: 0.65,
    markets_per_tick: 5,
    entry_fill_secs: 30,
    close_after_secs: 15,
  });
  useEffect(() => {
    setKnobs({
      deploy_fraction:
        settings?.deploy_fraction != null ? Number(settings.deploy_fraction) : 0.65,
      markets_per_tick:
        settings?.markets_per_tick != null ? Number(settings.markets_per_tick) : 5,
      entry_fill_secs:
        settings?.entry_fill_secs != null ? Number(settings.entry_fill_secs) : 30,
      close_after_secs:
        settings?.close_after_secs != null ? Number(settings.close_after_secs) : 15,
    });
  }, [
    walletId,
    settings?.deploy_fraction,
    settings?.markets_per_tick,
    settings?.entry_fill_secs,
    settings?.close_after_secs,
  ]);

  const allocation = currentMode === "delta_neutral" ? { yes: 50, no: 50 } : { yes: 100, no: 0 };
  const chartData = useMemo(
    () => [
      { name: "YES", value: allocation.yes },
      { name: "NO", value: allocation.no },
    ],
    [allocation.yes, allocation.no],
  );

  const riskScore = useMemo(() => {
    const modePart = currentMode === "delta_neutral" ? 18 : 50;
    const expoPart = Math.min(25, (limits.exposure_limit / 1000) * 1.2);
    const dailyPart = Math.min(15, (limits.daily_loss_limit / 10000) * 1.5);
    const ordersPart = Math.min(10, limits.order_cap / 40);
    const extremePart = extremeOdds ? 0 : 12;
    const eventsPart = Math.min(20, events24h * 4);
    return Math.round(modePart + expoPart + dailyPart + ordersPart + extremePart + eventsPart);
  }, [currentMode, limits, extremeOdds, events24h]);
  const rewardScore = useMemo(() => {
    const base = currentMode === "delta_neutral" ? 92 : 70;
    const penalty = events24h * 3 + (extremeOdds ? 0 : 8);
    return Math.max(0, Math.min(100, base - penalty));
  }, [currentMode, events24h, extremeOdds]);

  const invalidateStrategy = () => {
    void qc.invalidateQueries({
      predicate: (q) => {
        const k = q.queryKey[0];
        return (
          k === "strategy-wallets" ||
          k === "wallets" ||
          k === "bot-status" ||
          k === "bot-preflight" ||
          k === "live-autopilot-status" ||
          k === "paper-autopilot-status" ||
          k === "live-trading-readiness"
        );
      },
    });
  };

  const modeMut = useMutation({
    mutationFn: (mode: "delta_neutral" | "directional") => {
      if (!walletId) throw new Error("Select a wallet first");
      return saveMode({ data: { walletId, mode } });
    },
    onSuccess: (_r, mode) => {
      toast.success(
        `Mode set: ${mode === "delta_neutral" ? "Delta Neutral 50/50" : "Directional 100/0"}`,
      );
      invalidateStrategy();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateField = useMutation({
    mutationFn: async (patch: Partial<StrategyRow>) => {
      if (!walletId) throw new Error("Select a wallet first");
      return saveSettings({ data: { walletId, ...patch } });
    },
    onSuccess: (_r, patch) => {
      if (patch.engine_running != null) {
        toast.success(patch.engine_running ? "Engine started" : "Engine paused");
      } else if (patch.extreme_odds_override != null) {
        toast.success(
          patch.extreme_odds_override ? "Extreme odds override armed" : "Override disarmed",
        );
      }
      invalidateStrategy();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const saveLimits = useMutation({
    mutationFn: async () => {
      if (!walletId) throw new Error("Select a wallet first");
      const payload = {
        walletId,
        lambda_dir: Number(limits.lambda_dir),
        daily_loss_limit: Number(limits.daily_loss_limit),
        exposure_limit: Number(limits.exposure_limit),
        order_cap: Math.max(1, Math.round(Number(limits.order_cap))),
      };
      if (!Number.isFinite(payload.lambda_dir) || payload.lambda_dir < 0) {
        throw new Error("λ Directional bias must be a number ≥ 0");
      }
      if (!Number.isFinite(payload.daily_loss_limit) || payload.daily_loss_limit < 0) {
        throw new Error("Daily loss limit must be ≥ 0");
      }
      if (!Number.isFinite(payload.exposure_limit) || payload.exposure_limit < 0) {
        throw new Error("Exposure cap must be ≥ 0");
      }
      return saveSettings({ data: payload });
    },
    onSuccess: () => {
      toast.success("Limits saved");
      invalidateStrategy();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const saveKnobs = useMutation({
    mutationFn: async () => {
      if (!walletId) throw new Error("Select a wallet first");
      const payload = {
        walletId,
        deploy_fraction: Number(knobs.deploy_fraction),
        markets_per_tick: Math.round(Number(knobs.markets_per_tick)),
        entry_fill_secs: Math.round(Number(knobs.entry_fill_secs)),
        close_after_secs: Math.round(Number(knobs.close_after_secs)),
      };
      if (
        !Number.isFinite(payload.deploy_fraction) ||
        payload.deploy_fraction < 0.05 ||
        payload.deploy_fraction > 0.99
      ) {
        throw new Error("Max deployed must be between 0.05 and 0.99");
      }
      return saveSettings({ data: payload });
    },
    onSuccess: () => {
      toast.success("Volume settings saved");
      invalidateStrategy();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const runReset = useServerFn(resetPaperState);
  const resetPaper = useMutation({
    mutationFn: async () => runReset({}),
    onSuccess: () => {
      toast.success("Paper trading reset — wallets restored to starting balance");
      setWalletId(null);
      void qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const runWipe = useServerFn(wipeAndReseedAccount);
  const wipeAccount = useMutation({
    mutationFn: async () => runWipe({}),
    onSuccess: (r) => {
      toast.success(
        `Account wiped clean — ${r.wiped} old wallet(s) and ALL their data removed (verified 0 rows left), ` +
          `${r.seeded} fresh starter wallets at $10,000 each, engines off.`,
      );
      setWalletId(null);
      void qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const busy =
    modeMut.isPending ||
    updateField.isPending ||
    saveLimits.isPending ||
    saveKnobs.isPending;

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      {/* Header */}
      <section className={cn(card, "p-3.5 sm:p-5")}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-primary/12 text-primary ring-1 ring-primary/25">
              <Settings2 className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h1 className="text-base sm:text-xl font-semibold font-display tracking-tight">
                Bot Rules
              </h1>
              <p className="mt-0.5 text-[11px] sm:text-xs text-muted-foreground">
                {isPaper
                  ? "Paper wallets only · same mode as header"
                  : "Live wallets only · same mode as header"}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ModeBadge mode={tradingMode} showHeader />
          {selected && (
            <>
              <span
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[10px] font-bold uppercase tracking-wide ring-1",
                  engineRunning
                    ? "bg-success/12 text-success ring-success/30"
                    : "bg-muted/50 text-muted-foreground ring-border/50",
                )}
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    engineRunning ? "bg-success animate-pulse" : "bg-muted-foreground/50",
                  )}
                />
                {engineRunning ? "Running" : "Paused"}
              </span>
            </>
          )}
          </div>
        </div>
      </section>

      {/* 1 · Wallet + engine */}
      <section className={card}>
        <div className="border-b border-border/40 px-3.5 sm:px-4 py-3">
          <h2 className="text-sm font-semibold font-display">1 · Wallet & engine</h2>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            {isPaper ? "Paper wallets only (header = Paper)" : "Live wallets only (header = Live)"}
          </p>
        </div>
        <div className="p-3.5 sm:p-4 space-y-3">
          {isLoading && wallets.length === 0 ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading wallets…
            </div>
          ) : isError ? (
            <div className="text-sm text-destructive py-2">
              {error instanceof Error ? error.message : "Unable to load wallets."}
            </div>
          ) : wallets.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border/50 px-3 py-6 text-center text-sm text-muted-foreground">
              No {isPaper ? "paper" : "live"} wallets —{" "}
              <Link to="/wallets" className="text-primary font-semibold hover:underline">
                open Wallets
              </Link>
              {isPaper ? " or switch header to Live." : " or switch header to Paper."}
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Wallet · {isPaper ? "Paper only" : "Live only"}
                </Label>
                <Select value={walletId ?? undefined} onValueChange={(v) => setWalletId(v)}>
                  <SelectTrigger className="h-11 w-full rounded-xl border-border/50 bg-background/45">
                    <SelectValue placeholder="Select wallet" />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl">
                    {wallets.map((w) => (
                      <SelectItem key={w.id} value={w.id} className="py-2.5">
                        {`${w.paper_mode ? "Paper" : "Live"} · ${w.label}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div
                className={cn(
                  "flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl border p-3.5",
                  engineRunning
                    ? "border-success/30 bg-success/5"
                    : "border-border/50 bg-background/30",
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={cn(
                      "grid h-10 w-10 place-items-center rounded-xl shrink-0",
                      engineRunning ? "bg-success/15 text-success" : "bg-muted/50 text-muted-foreground",
                    )}
                  >
                    <Activity className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">
                      Engine{" "}
                      <span className={engineRunning ? "text-success" : "text-muted-foreground"}>
                        {engineRunning ? "Running" : "Paused"}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      Start / pause quoting for this wallet (same as Dashboard Start/Pause)
                    </p>
                  </div>
                </div>
                <Toggle
                  value={engineRunning}
                  disabled={!walletId || updateField.isPending}
                  onChange={(v) => updateField.mutate({ engine_running: v })}
                />
              </div>
            </>
          )}
        </div>
      </section>

      {/* 2 · Mode */}
      <section className={card}>
        <div className="border-b border-border/40 px-3.5 sm:px-4 py-3">
          <h2 className="text-sm font-semibold font-display">2 · Strategy mode</h2>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Paper phase focus: <strong className="text-foreground">Delta Neutral</strong> —
            two-sided maker limits on reward markets, always hedged, farm daily rewards.
            Directional is secondary (later).
          </p>
        </div>
        <div className="p-3.5 sm:p-4 space-y-4">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ModeCard
              active={currentMode === "delta_neutral"}
              disabled={!walletId || modeMut.isPending}
              onClick={() => modeMut.mutate("delta_neutral")}
              title="Delta Neutral"
              subtitle="Quote both sides · 50/50 · reward farming"
              tag="50 / 50"
              icon={<Sparkles className="h-4 w-4" />}
            />
            <ModeCard
              active={currentMode === "directional"}
              disabled={!walletId || modeMut.isPending}
              onClick={() => modeMut.mutate("directional")}
              title="Directional"
              subtitle="Lean one side · 100/0 · conviction trades"
              tag="100 / 0"
              icon={<Zap className="h-4 w-4" />}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-border/45 bg-background/30 p-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Inventory
              </div>
              <div className="mt-2 h-36 relative">
                <ResponsiveContainer>
                  <PieChart>
                    <Pie
                      data={chartData}
                      dataKey="value"
                      innerRadius={42}
                      outerRadius={62}
                      startAngle={90}
                      endAngle={-270}
                      stroke="none"
                    >
                      <Cell fill="var(--bid)" />
                      <Cell fill="var(--ask)" />
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 grid place-items-center pointer-events-none">
                  <div className="text-center">
                    <div className="text-[10px] text-muted-foreground">YES / NO</div>
                    <div className="text-lg font-bold font-num">
                      {allocation.yes}/{allocation.no}
                    </div>
                  </div>
                </div>
              </div>
              <div className="flex justify-between text-[11px] mt-1">
                <span className="inline-flex items-center gap-1.5 text-bid font-semibold">
                  <span className="h-2 w-2 rounded-sm bg-bid" /> YES {allocation.yes}%
                </span>
                <span className="inline-flex items-center gap-1.5 text-ask font-semibold">
                  <span className="h-2 w-2 rounded-sm bg-ask" /> NO {allocation.no}%
                </span>
              </div>
            </div>

            <div className="space-y-2.5">
              <ScoreRow label="Reward score" value={rewardScore} tone="success" />
              <ScoreRow
                label="Risk score"
                value={riskScore}
                tone={riskScore < 35 ? "success" : "warning"}
              />
              <div className="rounded-xl border border-success/25 bg-success/5 p-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  LP Rewards (24h est.)
                </div>
                <div
                  className={cn(
                    "mt-1 text-xl font-num font-bold",
                    (rewardsInfo?.sum ?? 0) > 0 ? "text-success" : "text-muted-foreground",
                  )}
                >
                  ${(rewardsInfo?.sum ?? 0).toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 4,
                  })}
                </div>
                <p className="text-[10px] text-muted-foreground mt-1">
                  {rewardsInfo?.ticks ?? 0} scored ticks · estimated share of market{" "}
                  <span className="font-mono">rate_per_day</span> (not Polymarket USDC payout
                  until live). DN paper accrues while two-sided limits rest.
                </p>
              </div>
              <div className="rounded-xl border border-border/45 bg-background/30 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">Extreme odds override</div>
                    <p className="text-[10px] text-muted-foreground mt-0.5">
                      Engine skips mids outside 0.15–0.85 · events 24h: {events24h}
                    </p>
                  </div>
                  <Toggle
                    value={extremeOdds}
                    disabled={!walletId || updateField.isPending}
                    onChange={(v) => updateField.mutate({ extreme_odds_override: v })}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3 · Risk limits */}
      <section className={card}>
        <div className="border-b border-border/40 px-3.5 sm:px-4 py-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold font-display flex items-center gap-2">
              <Shield className="h-4 w-4 text-muted-foreground" /> 3 · Risk limits
            </h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Max loss ${Number(limits.daily_loss_limit).toLocaleString()}/day · exposure $
              {Number(limits.exposure_limit).toLocaleString()}
            </p>
          </div>
          <Button
            size="sm"
            className="h-9 rounded-xl"
            disabled={!walletId || saveLimits.isPending || busy}
            onClick={() => saveLimits.mutate()}
          >
            {saveLimits.isPending ? (
              <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
            ) : (
              <Save className="h-4 w-4 mr-1.5" />
            )}
            Save limits
          </Button>
        </div>
        <div className="p-3.5 sm:p-4">
          <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
            <LimitField
              label="λ Directional bias"
              value={limits.lambda_dir}
              step={0.1}
              min={0}
              max={5}
              onChange={(v) => setLimits((s) => ({ ...s, lambda_dir: v }))}
            />
            <LimitField
              label="Daily loss limit ($)"
              value={limits.daily_loss_limit}
              step={isPaperWallet ? 50 : 10}
              min={0}
              onChange={(v) => setLimits((s) => ({ ...s, daily_loss_limit: v }))}
            />
            <LimitField
              label="Exposure cap ($)"
              value={limits.exposure_limit}
              step={isPaperWallet ? 100 : 50}
              min={0}
              onChange={(v) => setLimits((s) => ({ ...s, exposure_limit: v }))}
            />
            <LimitField
              label="Open orders cap"
              value={limits.order_cap}
              step={10}
              min={1}
              onChange={(v) => setLimits((s) => ({ ...s, order_cap: v }))}
            />
          </div>
        </div>
      </section>

      {/* 4 · Volume / timing */}
      <section className={card}>
        <div className="border-b border-border/40 px-3.5 sm:px-4 py-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold font-display flex items-center gap-2">
              <Gauge className="h-4 w-4 text-muted-foreground" /> 4 · Volume engine
            </h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Capital recycling · applies next paper/live tick
            </p>
          </div>
          <Button
            size="sm"
            className="h-9 rounded-xl"
            disabled={!walletId || saveKnobs.isPending || busy}
            onClick={() => saveKnobs.mutate()}
          >
            {saveKnobs.isPending ? (
              <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
            ) : (
              <Save className="h-4 w-4 mr-1.5" />
            )}
            Save volume
          </Button>
        </div>
        <div className="p-3.5 sm:p-4 space-y-3">
          <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
            <LimitField
              label="Max deployed (0–1)"
              value={knobs.deploy_fraction}
              step={0.05}
              min={0.1}
              max={0.95}
              onChange={(v) => setKnobs((s) => ({ ...s, deploy_fraction: v }))}
            />
            <LimitField
              label="Markets per tick"
              value={knobs.markets_per_tick}
              step={1}
              min={1}
              max={20}
              onChange={(v) => setKnobs((s) => ({ ...s, markets_per_tick: v }))}
            />
            <LimitField
              label="Entry fill (sec)"
              value={knobs.entry_fill_secs}
              step={5}
              min={3}
              max={300}
              onChange={(v) => setKnobs((s) => ({ ...s, entry_fill_secs: v }))}
            />
            <LimitField
              label="Close after (sec)"
              value={knobs.close_after_secs}
              step={5}
              min={3}
              max={300}
              onChange={(v) => setKnobs((s) => ({ ...s, close_after_secs: v }))}
            />
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            Lower <span className="font-semibold text-foreground">Max deployed</span> keeps free
            cash. Shorter entry/close → more cycles (more volume).
          </p>
        </div>
      </section>

      {/* Risk meter strip */}
      <section className={cn(card, "p-3.5 sm:p-4")}>
        <div className="flex items-center gap-2 mb-3">
          <AlertTriangle className="h-4 w-4 text-warning" />
          <h2 className="text-sm font-semibold font-display">Live risk score</h2>
        </div>
        <RiskMeter value={riskScore} />
        <p className="mt-2 text-[11px] text-muted-foreground">
          From mode, limits, and last-24h risk events ({events24h}).
        </p>
      </section>

      {/* Danger zone */}
      <section className={cn(card, "border-destructive/25")}>
        <div className="border-b border-destructive/20 px-3.5 sm:px-4 py-3 bg-destructive/5">
          <h2 className="text-sm font-semibold font-display text-destructive">Clean benchmark</h2>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Paper only · live wallets & login are not touched
          </p>
        </div>
        <div className="p-3.5 sm:p-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
          <Button
            variant="destructive"
            size="sm"
            className="h-10 rounded-xl w-full sm:w-auto"
            disabled={resetPaper.isPending || wipeAccount.isPending}
            onClick={() => {
              if (
                confirm(
                  "Reset ALL paper trading data? Wipes trades, orders, positions and restores starting balances. Cannot be undone.",
                )
              ) {
                resetPaper.mutate();
              }
            }}
          >
            {resetPaper.isPending ? (
              <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
            ) : (
              <AlertTriangle className="h-4 w-4 mr-1.5" />
            )}
            Reset paper balances
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-10 rounded-xl w-full sm:w-auto"
            disabled={resetPaper.isPending || wipeAccount.isPending}
            onClick={() => {
              if (
                confirm(
                  "WIPE entire paper account? Deletes paper wallets/trades/orders then reseeds starters. Live wallets safe. Cannot be undone.",
                )
              ) {
                wipeAccount.mutate();
              }
            }}
          >
            {wipeAccount.isPending ? (
              <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
            ) : (
              <AlertTriangle className="h-4 w-4 mr-1.5" />
            )}
            Wipe account & start fresh
          </Button>
        </div>
      </section>

      <PaperSimPanel />
      <WorkerStatusPanel />
    </div>
  );
}

function LimitField({
  label,
  value,
  step,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  step: number;
  min?: number;
  max?: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1.5 min-w-0">
      <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
        {label}
      </Label>
      <Input
        type="number"
        step={step}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-10 rounded-xl font-num"
      />
    </div>
  );
}

function ModeCard({
  active,
  disabled,
  onClick,
  title,
  subtitle,
  tag,
  icon,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  title: string;
  subtitle: string;
  tag: string;
  icon: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "text-left rounded-xl border p-3.5 sm:p-4 transition-all disabled:opacity-55 disabled:cursor-not-allowed min-h-[5.5rem]",
        active
          ? "border-primary/40 bg-primary/10 ring-1 ring-primary/25 shadow-sm"
          : "border-border/50 bg-background/30 hover:bg-muted/25",
      )}
    >
      <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
        <span className={cn(active && "text-primary")}>{icon}</span>
        <span>{tag}</span>
        {active && (
          <span className="ml-auto rounded-md bg-primary/15 text-primary px-1.5 py-0.5 text-[9px]">
            Active
          </span>
        )}
      </div>
      <div className="mt-2 text-sm sm:text-base font-semibold font-display">{title}</div>
      <div className="text-[11px] sm:text-xs text-muted-foreground mt-1 leading-snug">{subtitle}</div>
    </button>
  );
}

function ScoreRow({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "success" | "warning";
}) {
  return (
    <div className="rounded-xl border border-border/45 bg-background/30 p-3">
      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="mt-2 flex items-center gap-3">
        <div className="text-xl font-bold font-num tabular-nums">{value}</div>
        <div className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden">
          <div
            className={cn("h-full rounded-full", tone === "success" ? "bg-success" : "bg-warning")}
            style={{ width: `${value}%` }}
          />
        </div>
      </div>
    </div>
  );
}

function Toggle({
  value,
  disabled,
  onChange,
}: {
  value: boolean;
  disabled?: boolean;
  onChange?: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange?.(!value)}
      disabled={disabled}
      aria-pressed={value}
      className={cn(
        "relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60",
        value ? "bg-primary" : "bg-muted",
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 h-6 w-6 rounded-full bg-background shadow transition-all",
          value ? "left-5" : "left-0.5",
        )}
      />
    </button>
  );
}

function RiskMeter({ value }: { value: number }) {
  return (
    <div>
      <div className="flex items-end justify-between mb-2">
        <div className="text-2xl sm:text-3xl font-bold font-num tabular-nums">
          {value}
          <span className="text-sm text-muted-foreground font-medium">/100</span>
        </div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          {value < 35 ? "Low" : value < 65 ? "Moderate" : "Elevated"}
        </div>
      </div>
      <div className="h-2 rounded-full overflow-hidden bg-muted relative">
        <div className="absolute inset-0 bg-gradient-to-r from-success via-warning to-destructive opacity-30" />
        <div
          className="absolute top-0 bottom-0 w-1 bg-foreground rounded"
          style={{ left: `${Math.min(100, Math.max(0, value))}%` }}
        />
      </div>
      <div className="flex justify-between text-[10px] uppercase tracking-wider text-muted-foreground mt-1">
        <span>Safe</span>
        <span>Caution</span>
        <span>Critical</span>
      </div>
    </div>
  );
}
