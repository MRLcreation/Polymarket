import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  CircleStop,
  Gift,
  Loader2,
  Radio,
  Save,
  Sparkles,
  Target,
  TrendingUp,
  Zap,
} from "lucide-react";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ChartTip } from "@/components/page-chrome";
import { MarketPicker } from "@/components/market-picker";
import { SafeImage } from "@/components/safe-image";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { getPolymarketMarkets } from "@/lib/polymarket.functions";
import {
  logRewardTick,
  listRecentRewards,
  summarizeWalletRewards,
  getStrategySettings,
  saveStrategySettings,
  getMarketMidpoint,
  listRecentCancelledOrders,
} from "@/lib/reward-engine.functions";
import {
  scoreTwoSidedQuote,
  shouldRebalance,
  suggestQuotes,
  MIN_DAILY_PAYOUT_USD,
} from "@/lib/reward-engine";
type EngineMode = "delta_neutral" | "directional";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { ModeBadge, useTradingMode } from "@/hooks/use-trading-mode";

export const Route = createFileRoute("/_authenticated/reward-engine")({
  head: () => ({ meta: [{ title: "Reward Engine — Polymarket Liquidity Suite" }] }),
  component: RewardEnginePage,
});

const card =
  "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";

function RewardEnginePage() {
  const queryClient = useQueryClient();
  const { mode: tradingMode, isPaper } = useTradingMode();
  const fetchMarkets = useServerFn(getPolymarketMarkets);
  const persistTick = useServerFn(logRewardTick);
  const fetchRecent = useServerFn(listRecentRewards);
  const fetchSummary = useServerFn(summarizeWalletRewards);
  const fetchStrategy = useServerFn(getStrategySettings);
  const persistStrategy = useServerFn(saveStrategySettings);
  const fetchMidpoint = useServerFn(getMarketMidpoint);
  const fetchCancels = useServerFn(listRecentCancelledOrders);

  const markets = useQuery({
    queryKey: ["polymarket-markets-engine"],
    queryFn: async () => {
      const res = await fetchMarkets({ data: { limit: 50 } });
      if (res?.error) throw new Error(res.error);
      return res;
    },
    refetchInterval: 60_000,
    staleTime: 20_000,
    placeholderData: (p) => p,
    retry: 2,
  });

  // Same paper/live scope as Dashboard / Engine / Markets
  const wallets = useQuery({
    queryKey: ["reward-engine-wallets", tradingMode],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [] as { id: string; label: string; paper_mode: boolean }[];
      const { data, error } = await supabase
        .from("wallets")
        .select("id,label,paper_mode,status")
        .eq("user_id", auth.user.id)
        .eq("status", "active")
        .eq("paper_mode", isPaper)
        .order("created_at");
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 8_000,
    placeholderData: (p) => p,
  });

  const [walletId, setWalletId] = useState<string | null>(null);
  useEffect(() => {
    setWalletId(null);
  }, [tradingMode]);
  useEffect(() => {
    if (!walletId && wallets.data?.[0]) setWalletId(wallets.data[0].id);
    if (walletId && wallets.data && !wallets.data.some((w) => w.id === walletId)) {
      setWalletId(wallets.data[0]?.id ?? null);
    }
  }, [wallets.data, walletId]);

  const [marketId, setMarketId] = useState<string | null>(null);
  useEffect(() => {
    if (!marketId && markets.data?.markets?.[0]) setMarketId(markets.data.markets[0].id);
  }, [markets.data, marketId]);

  const selected = markets.data?.markets.find((m) => m.id === marketId);
  const selectedWallet = wallets.data?.find((w) => w.id === walletId);

  const [persisting, setPersisting] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const lastSaveRef = useRef(0);

  const recent = useQuery({
    queryKey: ["reward-ticks", walletId],
    queryFn: () => fetchRecent({ data: { wallet_id: walletId!, limit: 20 } }),
    enabled: !!walletId,
    refetchInterval: 15_000,
  });
  const summary = useQuery({
    queryKey: ["reward-summary", walletId],
    queryFn: () => fetchSummary({ data: { wallet_id: walletId! } }),
    enabled: !!walletId,
    refetchInterval: 30_000,
  });

  // Live midpoint tracking via short-poll on the selected market.
  const [tick, setTick] = useState<{ t: number; p: number } | null>(null);
  const [history, setHistory] = useState<{ t: string; R: number; p: number; objective: number }[]>(
    [],
  );
  const prevPriceRef = useRef<number | null>(null);
  const sigmaRef = useRef(0.02);

  useEffect(() => {
    if (!marketId) return;
    let alive = true;
    const tickFn = async () => {
      try {
        const { midpoint } = await fetchMidpoint({ data: { external_market_id: marketId } });
        if (!alive || midpoint == null) return;
        if (prevPriceRef.current != null) {
          const move = Math.abs(midpoint - prevPriceRef.current);
          sigmaRef.current = sigmaRef.current * 0.9 + move * 0.1;
        }
        prevPriceRef.current = midpoint;
        setTick({ t: Date.now(), p: midpoint });
      } catch {
        /* poll best-effort */
      }
    };
    tickFn();
    const id = setInterval(tickFn, 3000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [marketId, fetchMidpoint]);

  // Strategy controls (loaded from strategy_settings, debounced upsert on change)
  const [mode, setMode] = useState<EngineMode>("delta_neutral");
  const [sMax, setSMax] = useState(0.03);
  const [qMin, setQMin] = useState(100);
  const [qBid, setQBid] = useState(250);
  const [qAsk, setQAsk] = useState(250);
  const [w, setW] = useState(0.5);
  const [lambdaDir, setLambdaDir] = useState(1.5);
  const [halfSpread, setHalfSpread] = useState(0.005);
  const [strategyLoaded, setStrategyLoaded] = useState(false);

  useEffect(() => {
    if (!walletId) return;
    setStrategyLoaded(false);
    fetchStrategy({ data: { wallet_id: walletId } })
      .then((res) => {
        const s = res.settings;
        const num = (v: unknown, fallback: number) => {
          const n = Number(v);
          return Number.isFinite(n) ? n : fallback;
        };
        if (s) {
          setMode(s.mode === "directional" ? "directional" : "delta_neutral");
          setLambdaDir(Math.min(5, Math.max(1, num(s.lambda_dir, 1.5))));
          setSMax(Math.min(0.5, Math.max(0.005, num(s.s_max, 0.03))));
          setHalfSpread(Math.min(0.5, Math.max(0.0005, num(s.half_spread, 0.005))));
          setQMin(Math.max(0, num(s.q_min, 100)));
          setQBid(Math.max(0, num(s.q_bid, 250)));
          setQAsk(Math.max(0, num(s.q_ask, 250)));
          setW(Math.min(1, Math.max(0, num(s.w_yes, 0.5))));
        } else {
          setMode("delta_neutral");
          setLambdaDir(1.5);
          setSMax(0.03);
          setHalfSpread(0.005);
          setQMin(100);
          setQBid(250);
          setQAsk(250);
          setW(0.5);
        }
        setStrategyLoaded(true);
      })
      .catch((e) => {
        toast.error(`Could not load strategy: ${(e as Error).message ?? e}`);
        setStrategyLoaded(true);
      });
  }, [walletId, fetchStrategy]);

  // Debounced persist on any slider change
  useEffect(() => {
    if (!walletId || !strategyLoaded) return;
    const id = setTimeout(() => {
      persistStrategy({
        data: {
          wallet_id: walletId,
          mode,
          lambda_dir: lambdaDir,
          s_max: sMax,
          half_spread: halfSpread,
          q_min: qMin,
          q_bid: qBid,
          q_ask: qAsk,
          w_yes: w,
        },
      }).catch((e) => toast.error(`Save failed: ${(e as Error).message ?? e}`));
    }, 700);
    return () => clearTimeout(id);
  }, [
    walletId,
    strategyLoaded,
    mode,
    lambdaDir,
    sMax,
    halfSpread,
    qMin,
    qBid,
    qAsk,
    w,
    persistStrategy,
  ]);

  const cancels = useQuery({
    queryKey: ["reward-cancels", walletId],
    queryFn: () => fetchCancels({ data: { wallet_id: walletId!, limit: 8 } }),
    enabled: !!walletId,
    refetchInterval: 10_000,
  });

  const quotes = useMemo(
    () =>
      tick
        ? suggestQuotes(tick.p, halfSpread)
        : { bid: 0.5, ask: 0.5, twoSidedRequired: false },
    [tick, halfSpread],
  );

  const orderCenterRef = useRef<number | null>(null);
  useEffect(() => {
    if (!tick) return;
    const center = orderCenterRef.current;
    if (center == null || shouldRebalance(tick.p, center, halfSpread, 1)) {
      orderCenterRef.current = tick.p;
    }
  }, [tick, halfSpread]);

  // In the tails Polymarket requires two-sided liquidity, and Q_min = min(Q_one,
  // Q_two) — so a lopsided book is scored on its weaker leg and the extra size on
  // the heavy leg earns exactly nothing. Quote both sides equally.
  const effectiveQBid = quotes.twoSidedRequired ? Math.min(qBid, qAsk) : qBid;
  const effectiveQAsk = quotes.twoSidedRequired ? Math.min(qBid, qAsk) : qAsk;

  const breakdown = useMemo(() => {
    if (!tick) return null;
    return scoreTwoSidedQuote({
      midpoint: tick.p,
      bidPrice: quotes.bid,
      askPrice: quotes.ask,
      bidSize: effectiveQBid,
      askSize: effectiveQAsk,
      maxSpread: sMax,
      minSize: qMin,
    });
  }, [tick, quotes, effectiveQBid, effectiveQAsk, sMax, qMin]);

  useEffect(() => {
    if (!tick || !breakdown) return;
    setHistory((h) => {
      const next = [
        ...h,
        {
          t: new Date(tick.t).toLocaleTimeString(),
          R: Math.round(breakdown.qMin * 10000) / 10000,
          p: tick.p,
          objective: Math.round(breakdown.qMin * 10000) / 10000,
        },
      ];
      return next.slice(-60);
    });
  }, [tick, breakdown]);

  useEffect(() => {
    if (!persisting || !tick || !breakdown || !walletId || !marketId) return;
    if (Date.now() - lastSaveRef.current < 5000) return;
    lastSaveRef.current = Date.now();
    // Legacy `rewards` columns now carry the official spec's terms — same mapping
    // as reward-accrual.server.ts, so both writers stay consistent.
    persistTick({
      data: {
        wallet_id: walletId,
        external_market_id: marketId,
        spread_score: breakdown.qOne,
        size_score: breakdown.qTwo,
        mid_score: breakdown.qMin,
        inv_score: breakdown.share ?? 0,
        lambda: 1,
        total: breakdown.qMin,
        objective: breakdown.qMin,
        loss: 0,
        midpoint: tick.p,
        mode,
        paper: !!selectedWallet?.paper_mode,
      },
    })
      .then(() => {
        setSavedCount((n) => n + 1);
        void queryClient.invalidateQueries({ queryKey: ["reward-ticks", walletId] });
        void queryClient.invalidateQueries({ queryKey: ["reward-summary", walletId] });
      })
      .catch((e) => {
        toast.error(`Persist failed: ${(e as Error).message ?? e}`);
        setPersisting(false);
      });
  }, [tick, breakdown, persisting, walletId, marketId, selectedWallet, mode, persistTick, queryClient]);

  const midError = !tick && !!marketId;
  // Quote quality = the average order-position score of the two legs (0..1).
  // Q_min is size-weighted and unbounded, so it is NOT a percentage.
  const scorePct = breakdown
    ? Math.round(Math.min(100, Math.max(0, ((breakdown.sBid + breakdown.sAsk) / 2) * 100)))
    : null;

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      {/* Header */}
      <section className={cn(card, "p-3.5 sm:p-5")}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-primary/12 text-primary ring-1 ring-primary/25">
              <Gift className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h1 className="text-base sm:text-xl font-semibold font-display tracking-tight">
                Reward Score
              </h1>
              <p className="mt-0.5 text-[11px] sm:text-xs text-muted-foreground">
                {isPaper
                  ? "Paper wallets only · same header mode as rest of app"
                  : "Live wallets only · same header mode as rest of app"}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ModeBadge mode={tradingMode} showHeader />
            <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-success/12 text-success ring-1 ring-success/30 px-2.5 text-[10px] font-bold uppercase tracking-wide">
              <Radio className="h-3 w-3 animate-pulse" />
              Mid · 3s
            </span>
            {persisting && (
              <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-destructive/12 text-destructive ring-1 ring-destructive/30 px-2.5 text-[10px] font-bold uppercase tracking-wide">
                <span className="h-1.5 w-1.5 rounded-full bg-destructive animate-pulse" />
                Recording
              </span>
            )}
          </div>
        </div>
        <p className="mt-3 text-[11px] sm:text-xs text-muted-foreground leading-relaxed rounded-xl border border-border/40 bg-muted/20 px-3 py-2.5">
          <strong className="text-foreground">What this page does:</strong> scores your bid/ask
          quotes against Polymarket’s mid price. It does{" "}
          <strong className="text-foreground">not</strong> place orders — only measures reward
          quality. Use{" "}
          <Link to="/strategy" className="text-primary font-semibold hover:underline">
            Bot Rules
          </Link>{" "}
          to run the engine.
        </p>
      </section>

      {/* 1 · Setup */}
      <section className={card}>
        <div className="border-b border-border/40 px-3.5 sm:px-4 py-3">
          <h2 className="text-sm font-semibold font-display">1 · Pick wallet & market</h2>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Scores and saved ticks are tied to this wallet
          </p>
        </div>
        <div className="p-3.5 sm:p-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Wallet
              </Label>
              {wallets.isLoading && !wallets.data ? (
                <div className="flex h-11 items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                </div>
              ) : wallets.isError ? (
                <div className="text-sm text-destructive">
                  {(wallets.error as Error)?.message ?? "Failed to load wallets"}
                </div>
              ) : (wallets.data?.length ?? 0) === 0 ? (
                <div className="rounded-xl border border-dashed border-border/50 px-3 py-4 text-center text-sm text-muted-foreground">
                  No wallets —{" "}
                  <Link to="/wallets" className="text-primary font-semibold hover:underline">
                    create one
                  </Link>
                </div>
              ) : (
                <Select value={walletId ?? undefined} onValueChange={setWalletId}>
                  <SelectTrigger className="h-11 w-full rounded-xl border-border/50 bg-background/45">
                    <SelectValue placeholder="Select wallet" />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl">
                    {wallets.data?.map((w) => (
                      <SelectItem key={w.id} value={w.id} className="py-2.5">
                        {`${w.paper_mode ? "Paper" : "Live"} · ${w.label}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <div
              className={cn(
                "rounded-xl border p-3 flex flex-col justify-center gap-1.5",
                persisting
                  ? "border-destructive/30 bg-destructive/5"
                  : "border-border/50 bg-background/30",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={cn(
                      "grid h-9 w-9 place-items-center rounded-xl shrink-0",
                      persisting
                        ? "bg-destructive/15 text-destructive"
                        : "bg-muted/50 text-muted-foreground",
                    )}
                  >
                    {persisting ? (
                      <CircleStop className="h-4 w-4" />
                    ) : (
                      <Save className="h-4 w-4" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">
                      {persisting ? "Recording ticks" : "Not recording"}
                    </div>
                    <p className="text-[10px] text-muted-foreground">
                      Saves score every 5s while on
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={persisting ? "destructive" : "default"}
                  disabled={!walletId || !marketId || !tick}
                  onClick={() => {
                    const next = !persisting;
                    setPersisting(next);
                    toast.success(next ? "Recording reward ticks" : "Stopped recording");
                  }}
                  className="h-9 rounded-xl font-display shrink-0"
                >
                  {persisting ? "Stop" : "Start"}
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1 text-[10px]">
                <MiniStat label="Session" value={String(savedCount)} />
                <MiniStat label="24h ticks" value={String(summary.data?.ticks ?? 0)} />
                <MiniStat
                  label="24h score"
                  value={(summary.data?.totalReward ?? 0).toFixed(3)}
                />
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Market
            </Label>
            {markets.isError && (
              <div className="mb-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {(markets.error as Error)?.message ?? "Failed to load markets"}
              </div>
            )}
            <MarketPicker
              markets={markets.data?.markets ?? []}
              value={marketId}
              loading={markets.isLoading && !markets.data}
              onChange={(v) => {
                setMarketId(v);
                setHistory([]);
                prevPriceRef.current = null;
                setTick(null);
              }}
            />
            {selected && (
              <div className="mt-2 flex flex-wrap items-center gap-3 rounded-xl border border-border/40 bg-background/30 p-3">
                <SafeImage
                  src={selected.image}
                  alt=""
                  className="h-12 w-12 rounded-xl object-cover ring-1 ring-border/60 shrink-0"
                  fallbackClassName="h-12 w-12 rounded-xl ring-1 ring-border/60 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground line-clamp-2 font-display">
                    {selected.question}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground font-num">
                    Liq ${Math.round(selected.liquidity).toLocaleString()} · Vol $
                    {Math.round(selected.volume).toLocaleString()}
                  </div>
                </div>
                {tick && (
                  <div className="text-right shrink-0">
                    <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-bold">
                      Mid (YES)
                    </div>
                    <div className="text-lg font-bold font-num tabular-nums">
                      {(tick.p * 100).toFixed(1)}¢
                    </div>
                  </div>
                )}
              </div>
            )}
            {midError && (
              <p className="text-[11px] text-warning">
                Waiting for midpoint… try another market if this sticks.
              </p>
            )}
          </div>
        </div>
      </section>

      {/* 2 · Live score */}
      <section className={card}>
        <div className="border-b border-border/40 px-3.5 sm:px-4 py-3 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold font-display">2 · Live reward score</h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Higher is better · updates every few seconds
            </p>
          </div>
          {breakdown && (
            <span
              className={cn(
                "inline-flex h-7 items-center rounded-full px-2.5 text-[10px] font-bold uppercase ring-1",
                breakdown.eligible
                  ? "bg-success/12 text-success ring-success/30"
                  : "bg-destructive/12 text-destructive ring-destructive/30",
              )}
            >
              {breakdown.eligible ? "Eligible" : "Not eligible"}
            </span>
          )}
        </div>
        <div className="p-3.5 sm:p-4 space-y-3">
          <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-4">
            <BigStat
              label="Market mid"
              value={tick ? `${(tick.p * 100).toFixed(1)}¢` : "—"}
              hint="YES price"
              icon={Target}
            />
            <BigStat
              label="Q_min"
              value={breakdown ? breakdown.qMin.toFixed(2) : "—"}
              hint={breakdown ? `Q₁ ${breakdown.qOne.toFixed(1)} · Q₂ ${breakdown.qTwo.toFixed(1)}` : "Waiting…"}
              icon={Gift}
              tone="success"
              accent={scorePct != null ? `${scorePct}%` : undefined}
            />
            <BigStat
              label="Quote quality"
              value={breakdown ? `${scorePct}%` : "—"}
              hint="Avg order score S = ((v−s)/v)²"
              icon={TrendingUp}
              tone={breakdown?.eligible ? "success" : "danger"}
            />
            <BigStat
              label="Your quote"
              value={
                breakdown
                  ? `${(quotes.bid * 100).toFixed(1)}–${(quotes.ask * 100).toFixed(1)}¢`
                  : "—"
              }
              hint={
                breakdown
                  ? `${((breakdown.midpoint - quotes.bid) * 100).toFixed(2)}¢ from mid`
                  : "Set half-spread below"
              }
              icon={Activity}
            />
          </div>

          {breakdown?.twoSidedRequired && (
            <div className="rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-3 text-sm text-warning">
              <strong className="font-display">Extreme odds</strong> — mid is outside 10¢–90¢.
              Polymarket requires two-sided liquidity here: Q_min = min(Q₁, Q₂), so a one-sided
              book scores exactly <strong>zero</strong>. Quote both sides with equal size.
            </div>
          )}
          {breakdown && !breakdown.eligible && (
            <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-3 text-sm text-destructive">
              <strong className="font-display">Score is 0</strong> — these quotes earn nothing:
              <ul className="mt-1.5 list-disc pl-5 text-xs space-y-0.5">
                {breakdown.violations.map((v, i) => (
                  <li key={i}>{v}</li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] opacity-90">
                Orders must sit inside the max spread and meet the market's min size.
              </p>
            </div>
          )}

          {/* Official Polymarket scoring — docs.polymarket.com/market-makers/liquidity-rewards */}
          {breakdown && (
            <div className="rounded-xl border border-border/45 bg-background/30 p-3 sm:p-3.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-2.5">
                Polymarket scoring · S(v,s) = ((v−s)/v)² × size
              </div>
              <div className="space-y-2">
                <ScoreBar
                  label="Bid leg score"
                  short="S"
                  value={breakdown.sBid}
                  tip="Quadratic decay with distance from the midpoint — zero past max spread"
                />
                <ScoreBar
                  label="Ask leg score"
                  short="S"
                  value={breakdown.sAsk}
                  tip="Quadratic decay with distance from the midpoint — zero past max spread"
                />
                <div className="flex items-center justify-between gap-3 pt-1 border-t border-border/40 text-xs">
                  <span className="text-muted-foreground">
                    Q₁ = bids(YES) + asks(NO) · Q₂ = asks(YES) + bids(NO)
                  </span>
                  <span className="font-num tabular-nums font-semibold">
                    Q_min {breakdown.qMin.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-muted-foreground">
                    Paid pro-rata; a day under ${MIN_DAILY_PAYOUT_USD} pays nothing
                  </span>
                  <span className="font-num tabular-nums font-semibold">
                    {breakdown.share != null ? `${(breakdown.share * 100).toFixed(3)}%` : "—"}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 3 · Tune */}
      <section className={card}>
        <div className="border-b border-border/40 px-3.5 sm:px-4 py-3">
          <h2 className="text-sm font-semibold font-display">3 · Tune quote knobs</h2>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Changes apply on the next tick · auto-saves to this wallet
            {strategyLoaded ? "" : " · loading…"}
          </p>
        </div>
        <div className="p-3.5 sm:p-4 space-y-4">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ModeCard
              active={mode === "delta_neutral"}
              onClick={() => setMode("delta_neutral")}
              title="Delta Neutral"
              subtitle="Balanced 50/50 · best for reward farming"
              tag="50 / 50"
              icon={<Sparkles className="h-4 w-4" />}
            />
            <ModeCard
              active={mode === "directional"}
              onClick={() => setMode("directional")}
              title="Directional"
              subtitle="Lean one side · higher λ boost"
              tag="Boost λ"
              icon={<Zap className="h-4 w-4" />}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <FriendlySlider
              label="Max allowed spread"
              hint="Wider max = easier eligibility, lower S score"
              value={sMax}
              min={0.005}
              max={0.1}
              step={0.001}
              display={`${(sMax * 100).toFixed(1)}¢`}
              onChange={setSMax}
            />
            <FriendlySlider
              label="Quote tightness"
              hint="Half-spread from mid for bid & ask"
              value={halfSpread}
              min={0.0005}
              max={0.05}
              step={0.0005}
              display={`${(halfSpread * 100).toFixed(2)}¢ each side`}
              onChange={setHalfSpread}
            />
            <FriendlySlider
              label="Minimum size"
              hint="Both sides need at least this many shares"
              value={qMin}
              min={10}
              max={1000}
              step={10}
              display={`${qMin.toFixed(0)} shares`}
              onChange={setQMin}
            />
            <FriendlySlider
              label="Bid size"
              hint="How many shares on the buy side"
              value={qBid}
              min={0}
              max={2000}
              step={10}
              display={`${qBid.toFixed(0)} shares`}
              onChange={setQBid}
            />
            <FriendlySlider
              label="Ask size"
              hint="How many shares on the sell side"
              value={qAsk}
              min={0}
              max={2000}
              step={10}
              display={`${qAsk.toFixed(0)} shares`}
              onChange={setQAsk}
            />
            <FriendlySlider
              label="YES inventory weight"
              hint="0.5 = balanced · far from 0.5 hurts farming score"
              value={w}
              min={0}
              max={1}
              step={0.01}
              display={`${(w * 100).toFixed(0)}% YES`}
              onChange={setW}
            />
            {mode === "directional" && (
              <FriendlySlider
                label="Directional boost (λ)"
                hint="Multiplies reward in directional mode"
                value={lambdaDir}
                min={1}
                max={3}
                step={0.05}
                display={`${lambdaDir.toFixed(2)}×`}
                onChange={setLambdaDir}
              />
            )}
          </div>

          <div className="rounded-xl border border-border/40 bg-muted/15 px-3 py-2.5 text-[11px] text-muted-foreground flex items-start gap-2">
            <CustomWalletIcon className="h-3.5 w-3.5 mt-0.5 shrink-0 text-primary" />
            <span>
              Knobs auto-save for{" "}
              <strong className="text-foreground">
                {selectedWallet
                  ? `${isPaper ? "Paper" : "Live"} · ${selectedWallet.label}`
                  : "selected wallet"}
              </strong>
              . Effective sizes now: bid {effectiveQBid} / ask {effectiveQAsk}
              {quotes.twoSidedRequired ? " (forced equal — extreme odds)" : ""}.
            </span>
          </div>
        </div>
      </section>

      {/* 4 · Chart */}
      <section className={card}>
        <div className="border-b border-border/40 px-3.5 sm:px-4 py-3">
          <h2 className="text-sm font-semibold font-display">4 · Score over time</h2>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Solid = reward R · line = net score (R − L)
          </p>
        </div>
        <div className="p-3.5 sm:p-4">
          {history.length === 0 ? (
            <div className="h-48 grid place-items-center rounded-xl border border-dashed border-border/50 text-sm text-muted-foreground">
              Waiting for first midpoint tick…
            </div>
          ) : (
            <div className="h-56 sm:h-72">
              <ResponsiveContainer>
                <AreaChart data={history} margin={{ left: -10, right: 10, top: 10 }}>
                  <defs>
                    <linearGradient id="rgrad" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.55} />
                      <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="oklch(1 0 0 / 0.05)" vertical={false} />
                  <XAxis
                    dataKey="t"
                    tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip content={<ChartTip />} />
                  <Area
                    type="monotone"
                    dataKey="R"
                    stroke="var(--chart-1)"
                    strokeWidth={2}
                    fill="url(#rgrad)"
                    name="Reward R"
                  />
                  <Area
                    type="monotone"
                    dataKey="objective"
                    stroke="var(--chart-2)"
                    strokeWidth={1.5}
                    fill="transparent"
                    name="Net (R−L)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </section>

      {/* 5 · Activity */}
      <section className={card}>
        <div className="border-b border-border/40 px-3.5 sm:px-4 py-3">
          <h2 className="text-sm font-semibold font-display">5 · Activity & history</h2>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Cancels for this wallet · saved reward ticks
          </p>
        </div>
        <div className="p-3.5 sm:p-4 grid gap-4 lg:grid-cols-2">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
              Recent cancels
            </div>
            {!walletId ? (
              <EmptyNote>Select a wallet first.</EmptyNote>
            ) : (cancels.data?.orders.length ?? 0) === 0 ? (
              <EmptyNote>
                No recent cancels. Quote center at{" "}
                {orderCenterRef.current != null
                  ? `${(orderCenterRef.current * 100).toFixed(1)}¢`
                  : "—"}
                .
              </EmptyNote>
            ) : (
              <div className="space-y-1 max-h-56 overflow-y-auto">
                {cancels.data!.orders.map((o) => (
                  <div
                    key={o.id}
                    className="grid grid-cols-[4.5rem_1fr_auto] gap-2 rounded-lg bg-muted/20 px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="text-muted-foreground font-num">
                      {new Date(o.updated_at).toLocaleTimeString()}
                    </span>
                    <span className="truncate min-w-0">
                      {o.market_name}
                      {o.outcome ? ` · ${o.outcome}` : ""}
                    </span>
                    <span
                      className={cn(
                        "font-num tabular-nums shrink-0",
                        o.side === "BUY" ? "text-success" : "text-destructive",
                      )}
                    >
                      {o.side} {o.size.toFixed(0)}@{o.price.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
              Saved ticks
            </div>
            {!walletId ? (
              <EmptyNote>Select a wallet first.</EmptyNote>
            ) : (recent.data?.rewards.length ?? 0) === 0 ? (
              <EmptyNote>
                No ticks yet. Press <strong className="text-foreground">Start</strong> in step 1
                to record.
              </EmptyNote>
            ) : (
              <div className="space-y-1 max-h-56 overflow-y-auto">
                {recent.data!.rewards.map((r) => (
                  <div
                    key={r.id}
                    className="grid grid-cols-[4.5rem_1fr_auto] gap-2 rounded-lg bg-muted/20 px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="text-muted-foreground font-num">
                      {new Date(r.computed_at).toLocaleTimeString()}
                    </span>
                    <span className="font-num tabular-nums text-muted-foreground">
                      mid {(Number(r.midpoint) * 100).toFixed(1)}¢
                    </span>
                    <span
                      className={cn(
                        "font-num tabular-nums font-semibold shrink-0",
                        Number(r.objective) >= 0 ? "text-success" : "text-destructive",
                      )}
                    >
                      R {Number(r.total).toFixed(3)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {(recent.data?.rewards.length ?? 0) > 0 && (
              <div className="mt-2">
                <Link
                  to="/rewards"
                  className="text-[11px] text-primary font-semibold hover:underline"
                >
                  View full reward audit →
                </Link>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

/* ─── UI helpers ─── */

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-background/40 px-2 py-1.5 text-center">
      <div className="text-muted-foreground">{label}</div>
      <div className="font-num font-semibold tabular-nums text-foreground">{value}</div>
    </div>
  );
}

function BigStat({
  label,
  value,
  hint,
  icon: Icon,
  tone,
  accent,
}: {
  label: string;
  value: string;
  hint?: string;
  icon: React.ComponentType<{ className?: string }>;
  tone?: "success" | "danger";
  accent?: string;
}) {
  return (
    <div className="rounded-xl border border-border/45 bg-background/30 p-3 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground truncate">
          {label}
        </span>
        <Icon
          className={cn(
            "h-3.5 w-3.5 shrink-0",
            tone === "success"
              ? "text-success"
              : tone === "danger"
                ? "text-destructive"
                : "text-muted-foreground",
          )}
        />
      </div>
      <div
        className={cn(
          "mt-1.5 text-lg sm:text-xl font-bold font-num tabular-nums truncate",
          tone === "success" && "text-success",
          tone === "danger" && "text-destructive",
        )}
      >
        {value}
      </div>
      <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
        <span className="truncate">{hint}</span>
        {accent && (
          <span className="font-num font-semibold text-foreground shrink-0">{accent}</span>
        )}
      </div>
    </div>
  );
}

function ScoreBar({
  label,
  short,
  value,
  tip,
}: {
  label: string;
  short: string;
  value: number;
  tip: string;
}) {
  const pct = Math.round(Math.min(100, Math.max(0, value * 100)));
  return (
    <div>
      <div className="flex items-center justify-between gap-2 text-xs mb-1">
        <span className="text-muted-foreground">
          <span className="font-semibold text-foreground font-num mr-1.5">{short}</span>
          {label}
        </span>
        <span className="font-num tabular-nums font-semibold">{value.toFixed(3)}</span>
      </div>
      <div className="h-1.5 rounded-full bg-muted/50 overflow-hidden">
        <div
          className={cn(
            "h-full rounded-full transition-all duration-300",
            pct >= 70 ? "bg-success" : pct >= 40 ? "bg-primary" : "bg-warning",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="text-[10px] text-muted-foreground mt-0.5">{tip}</p>
    </div>
  );
}

function FriendlySlider({
  label,
  hint,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (n: number) => void;
}) {
  return (
    <label className="block rounded-xl border border-border/45 bg-background/25 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{label}</span>
        <span className="text-xs font-num tabular-nums font-bold text-primary shrink-0">
          {display}
        </span>
      </div>
      <p className="text-[10px] text-muted-foreground mt-0.5 mb-2">{hint}</p>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-primary h-2 cursor-pointer"
      />
    </label>
  );
}

function ModeCard({
  active,
  onClick,
  title,
  subtitle,
  tag,
  icon,
}: {
  active: boolean;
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
      className={cn(
        "text-left rounded-xl border p-3.5 transition-colors",
        active
          ? "border-primary/40 bg-primary/10 ring-1 ring-primary/25"
          : "border-border/50 bg-background/30 hover:bg-muted/30",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span
          className={cn(
            "grid h-9 w-9 place-items-center rounded-xl",
            active ? "bg-primary/15 text-primary" : "bg-muted/50 text-muted-foreground",
          )}
        >
          {icon}
        </span>
        <span
          className={cn(
            "text-[10px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 ring-1",
            active
              ? "bg-primary/15 text-primary ring-primary/30"
              : "bg-muted/40 text-muted-foreground ring-border/40",
          )}
        >
          {tag}
        </span>
      </div>
      <div className="mt-2.5 text-sm font-semibold font-display">{title}</div>
      <p className="mt-0.5 text-[11px] text-muted-foreground leading-snug">{subtitle}</p>
    </button>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-border/50 px-3 py-5 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}
