import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Plus,
  Trash2,
  RefreshCw,
  Loader2,
  Power,
  PowerOff,
  ExternalLink,
  Ban,
  Copy as CopyIcon,
  CheckCircle2,
  AlertTriangle,
  Users,
  ListOrdered,
  History,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import {
  addCopyTarget,
  cancelCopyQueueItem,
  copyTradeNow,
  getCopyFeed,
  getCopyTradingStatus,
  listCopyTargets,
  queueCopyTrade,
  queueTestCopyTrade,
  removeCopyTarget,
  toggleCopyTarget,
} from "@/lib/copy-trading.functions";

export const Route = createFileRoute("/_authenticated/copy-trading")({
  head: () => ({ meta: [{ title: "Copy Trading — Polymarket Liquidity Suite" }] }),
  component: CopyTradingPage,
});

const card = "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";

function fmtMoney(n: number) {
  if (!Number.isFinite(n)) return "$0";
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}
function fmtAddr(a: string) {
  if (!a || a.length < 10) return a ?? "—";
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}
function fmtTimeAgo(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function CopyTradingPage() {
  const qc = useQueryClient();
  const addFn = useServerFn(addCopyTarget);
  const listFn = useServerFn(listCopyTargets);
  const toggleFn = useServerFn(toggleCopyTarget);
  const removeFn = useServerFn(removeCopyTarget);
  const feedFn = useServerFn(getCopyFeed);
  const queueFn = useServerFn(queueCopyTrade);
  const copyNowFn = useServerFn(copyTradeNow);
  const cancelFn = useServerFn(cancelCopyQueueItem);
  const testFn = useServerFn(queueTestCopyTrade);
  const statusFn = useServerFn(getCopyTradingStatus);

  useRealtimeInvalidate("copy_targets", ["copy-targets"]);
  useRealtimeInvalidate("copy_queue", ["copy-queue"]);

  const [tab, setTab] = useState("1");

  const statusQ = useQuery({
    queryKey: ["copy-status"],
    queryFn: () => statusFn(),
    refetchInterval: 20_000,
    staleTime: 8_000,
  });

  const { data: targets = [], isLoading: targetsLoading } = useQuery({
    queryKey: ["copy-targets"],
    queryFn: () => listFn(),
    staleTime: 5_000,
    placeholderData: (p) => p,
  });

  const enabledCount = targets.filter((t) => t.enabled).length;

  const {
    data: feed = { feed: [], error: null as string | null },
    refetch: refetchFeed,
    isFetching: feedLoading,
  } = useQuery({
    queryKey: ["copy-feed"],
    queryFn: () => feedFn({ data: { limitPerTarget: 20 } }),
    refetchInterval: 25_000,
    enabled: enabledCount > 0 && (tab === "2" || tab === "1"),
    staleTime: 10_000,
    placeholderData: (p) => p,
  });

  const { data: queue = [], isLoading: queueLoading } = useQuery({
    queryKey: ["copy-queue"],
    refetchInterval: 8_000,
    staleTime: 3_000,
    placeholderData: (p) => p,
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [];
      const { data, error } = await supabase
        .from("copy_queue")
        .select("*")
        .eq("user_id", auth.user.id)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const queuedTxKey = useMemo(() => {
    const s = new Set<string>();
    for (const q of queue) if (q.source_tx) s.add(`${q.source_tx}:${q.side}`);
    return s;
  }, [queue]);

  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [maxNotional, setMaxNotional] = useState("25");

  const invalidateAll = () => {
    void qc.invalidateQueries({
      predicate: (q) => {
        const k = q.queryKey[0];
        return (
          k === "copy-targets" ||
          k === "copy-feed" ||
          k === "copy-queue" ||
          k === "copy-status" ||
          k === "trading-wallet" ||
          k === "wallets"
        );
      },
    });
  };

  const addMut = useMutation({
    mutationFn: () =>
      addFn({
        data: {
          address: address.trim(),
          label: label.trim() || undefined,
          maxNotional: Math.max(1, Number(maxNotional) || 25),
        },
      }),
    onSuccess: () => {
      toast.success("Trader added — open “Their trades” and turn Watching ON");
      setAddress("");
      setLabel("");
      invalidateAll();
      setTab("2");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleMut = useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) => toggleFn({ data: v }),
    onSuccess: (_r, v) => {
      toast.success(v.enabled ? "Watching ON — loading their trades…" : "Watching paused");
      invalidateAll();
      if (v.enabled) {
        setTab("2");
        void refetchFeed();
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const removeMut = useMutation({
    mutationFn: (id: string) => removeFn({ data: { id } }),
    onSuccess: () => {
      toast.success("Trader removed");
      invalidateAll();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const copyMut = useMutation({
    mutationFn: async (v: {
      targetId: string;
      sourceAddress: string;
      sourceTx: string;
      side: "BUY" | "SELL";
      size: number;
      price: number | null;
      marketQuestion: string;
      marketSlug?: string;
      assetId: string | null;
      conditionId: string | null;
      outcome: string | null;
      sourceTs: string;
    }) => {
      const cap = Math.max(1, Number(maxNotional) || 25);
      if (!v.assetId || !v.conditionId || v.price == null || !(v.price > 0)) {
        return await queueFn({
          data: {
            targetId: v.targetId,
            sourceAddress: v.sourceAddress,
            sourceTx: v.sourceTx,
            side: v.side,
            size: v.size,
            price: v.price,
            marketQuestion: v.marketQuestion,
            marketSlug: v.marketSlug,
            assetId: v.assetId,
            conditionId: v.conditionId,
            outcome: v.outcome,
            sourceTs: v.sourceTs,
          },
        }).then((r) => ({ mode: "queue" as const, ...r }));
      }
      return await copyNowFn({
        data: {
          targetId: v.targetId,
          sourceAddress: v.sourceAddress,
          sourceTx: v.sourceTx,
          side: v.side,
          size: v.size,
          price: v.price,
          marketQuestion: v.marketQuestion,
          marketSlug: v.marketSlug,
          assetId: v.assetId,
          conditionId: v.conditionId,
          outcome: v.outcome ?? undefined,
          sourceTs: v.sourceTs,
          maxNotionalUsd: cap,
        },
      }).then((r) => ({ mode: "live" as const, ...r }));
    },
    onSuccess: (r) => {
      if (r.mode === "queue") {
        if ((r as { duplicate?: boolean }).duplicate) toast.message("Already in your history");
        else toast.success("Queued — see Your copy history");
      } else if ((r as { rejected?: boolean }).rejected) {
        toast.error((r as { error?: string }).error || "Copy rejected by CLOB");
      } else {
        toast.success(
          `Copied · ${(r as { shares?: number }).shares ?? "?"} shares · order ${(String((r as { orderId?: string }).orderId ?? "")).slice(0, 10)}…`,
        );
      }
      invalidateAll();
      setTab("3");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancelMut = useMutation({
    mutationFn: (id: string) => cancelFn({ data: { id } }),
    onSuccess: () => {
      toast.success("Cancelled");
      invalidateAll();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const [testId, setTestId] = useState<string | null>(null);
  const testMut = useMutation({
    mutationFn: () => testFn(),
    onSuccess: (r) => {
      setTestId(r.id);
      toast.success("Test item added to history (not a real CLOB order)");
      invalidateAll();
      setTab("3");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  useEffect(() => {
    if (enabledCount > 0 && tab === "2") void refetchFeed();
  }, [enabledCount, refetchFeed, tab]);

  const st = statusQ.data;
  const pendingCount = queue.filter((q) => q.status === "pending" || q.status === "claimed").length;
  const doneCount = queue.filter((q) => q.status === "done" || q.status === "completed").length;
  const failedCount = queue.filter((q) => q.status === "failed" || q.status === "cancelled").length;
  const step1 = (st?.targets ?? targets.length) > 0;
  const step2 = (st?.enabled ?? enabledCount) > 0;
  const step3 = (st?.canCopyInApp ?? false) || queue.length > 0;
  const addrOk = /^0x[a-fA-F0-9]{40}$/.test(address.trim());
  const canCopyLive = st?.canCopyInApp ?? false;

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      {/* Hero */}
      <section className={cn(card, "relative p-4 sm:p-6 border-primary/20 ring-1 ring-primary/10")}>
        <div className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-primary/55 to-transparent" />
        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <span className="grid h-12 w-12 sm:h-14 sm:w-14 shrink-0 place-items-center rounded-2xl bg-primary/15 text-primary ring-1 ring-primary/30 shadow-sm">
              <CopyIcon className="h-6 w-6 sm:h-7 sm:w-7" />
            </span>
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-semibold font-display tracking-tight">
                Copy Trading
              </h1>
              <p className="mt-1 text-xs sm:text-sm text-muted-foreground max-w-lg">
                Three steps: add a trader → watch their trades → copy into your history / CLOB
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 w-full lg:w-auto lg:min-w-[20rem]">
            <StatChip label="Traders" value={String(st?.targets ?? targets.length)} ok={step1} />
            <StatChip label="Watching" value={String(st?.enabled ?? enabledCount)} ok={step2} />
            <StatChip
              label="Live wallet"
              value={canCopyLive ? `$${Number(st?.bestBal ?? 0).toFixed(0)}` : "Need key"}
              ok={canCopyLive}
            />
            <StatChip label="History" value={String(queue.length)} ok={queue.length > 0} />
          </div>
        </div>
        {!canCopyLive && (
          <div className="relative mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2.5 text-[11px] text-warning">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="flex-1 min-w-0">
              Real Copy needs a <strong>live wallet + private key</strong> and pUSD. You can still add
              traders and view their feed.
            </span>
            <Link
              to="/wallets"
              preload="intent"
              className="shrink-0 rounded-lg bg-warning/20 px-2.5 py-1.5 font-semibold ring-1 ring-warning/40"
            >
              Open wallets
            </Link>
          </div>
        )}
      </section>

      {/* Top 3 options */}
      <Tabs value={tab} onValueChange={setTab} className="space-y-3">
        <TabsList
          className={cn(
            "grid w-full grid-cols-3 gap-1.5 sm:gap-2 h-auto p-0 bg-transparent border-0",
          )}
        >
          <StepTab
            value="1"
            n={1}
            title="Add trader"
            sub="Paste wallet 0x…"
            icon={Users}
            done={step1}
            active={tab === "1"}
          />
          <StepTab
            value="2"
            n={2}
            title="Their trades"
            sub="Watch & copy"
            icon={ListOrdered}
            done={step2}
            active={tab === "2"}
          />
          <StepTab
            value="3"
            n={3}
            title="Your copy history"
            sub="Queue & results"
            icon={History}
            done={step3}
            active={tab === "3"}
          />
        </TabsList>

        {/* ═══ 1 · Add trader ═══ */}
        <TabsContent value="1" className="mt-0 space-y-3">
          <section className={card}>
            <div className="border-b border-border/40 px-4 py-3.5 flex items-center gap-2.5">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
                <Users className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold font-display">1 · Add trader</h2>
                <p className="text-[11px] text-muted-foreground">
                  Public address only — we never need their private key
                </p>
              </div>
            </div>
            <div className="p-4 space-y-4">
              <form
                className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.4fr_0.8fr_0.6fr_auto]"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!addMut.isPending && addrOk) addMut.mutate();
                }}
              >
                <div className="space-y-1.5 min-w-0">
                  <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Wallet address
                  </Label>
                  <Input
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="0x…"
                    className="font-mono text-sm h-11 rounded-xl"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {address && !addrOk && (
                    <p className="text-[10px] text-destructive">Must be 0x + 40 hex characters</p>
                  )}
                </div>
                <div className="space-y-1.5 min-w-0">
                  <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Name (optional)
                  </Label>
                  <Input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="Whale"
                    className="h-11 rounded-xl"
                  />
                </div>
                <div className="space-y-1.5 min-w-0">
                  <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Max $ / copy
                  </Label>
                  <Input
                    value={maxNotional}
                    onChange={(e) => setMaxNotional(e.target.value)}
                    type="number"
                    min={1}
                    max={10000}
                    className="h-11 rounded-xl font-num"
                  />
                </div>
                <div className="flex items-end">
                  <Button
                    type="submit"
                    disabled={!addrOk || addMut.isPending}
                    className="w-full h-11 rounded-xl px-6 font-semibold"
                  >
                    {addMut.isPending ? (
                      <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    ) : (
                      <Plus className="h-4 w-4 mr-1.5" />
                    )}
                    Add trader
                  </Button>
                </div>
              </form>

              <div className="space-y-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Your traders ({targets.length})
                </div>
                {targetsLoading && targets.length === 0 && (
                  <div className="text-xs text-muted-foreground flex items-center gap-2 py-6">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
                  </div>
                )}
                {targets.length === 0 && !targetsLoading && (
                  <div className="rounded-xl border border-dashed border-border/50 px-3 py-10 text-center text-xs text-muted-foreground">
                    No traders yet — paste a Polymarket wallet address above.
                  </div>
                )}
                {targets.map((t) => (
                  <div
                    key={t.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/50 bg-background/30 px-3 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold truncate">
                          {t.label || fmtAddr(t.address)}
                        </span>
                        <span
                          className={cn(
                            "rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ring-1",
                            t.enabled
                              ? "bg-success/12 text-success ring-success/30"
                              : "bg-muted text-muted-foreground ring-border/50",
                          )}
                        >
                          {t.enabled ? "Watching" : "Paused"}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-muted-foreground mt-0.5">
                        {fmtAddr(t.address)}
                        {(t as { max_notional?: number }).max_notional != null
                          ? ` · max $${Number((t as any).max_notional).toFixed(0)}`
                          : ""}
                        {t.last_polled_at ? ` · polled ${fmtTimeAgo(t.last_polled_at)}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-9 gap-1 rounded-xl text-[11px]"
                        onClick={() => toggleMut.mutate({ id: t.id, enabled: !t.enabled })}
                        disabled={toggleMut.isPending}
                      >
                        {t.enabled ? (
                          <>
                            <Power className="h-3.5 w-3.5 text-success" /> Pause
                          </>
                        ) : (
                          <>
                            <PowerOff className="h-3.5 w-3.5" /> Watch
                          </>
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-9 rounded-xl text-[11px]"
                        onClick={() => {
                          setTab("2");
                          if (!t.enabled) toggleMut.mutate({ id: t.id, enabled: true });
                          else void refetchFeed();
                        }}
                      >
                        See trades
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-9 w-9 rounded-xl"
                        aria-label="Remove"
                        onClick={() => {
                          if (confirm("Remove this trader?")) removeMut.mutate(t.id);
                        }}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </TabsContent>

        {/* ═══ 2 · Their trades ═══ */}
        <TabsContent value="2" className="mt-0 space-y-3">
          <section className={card}>
            <div className="border-b border-border/40 px-4 py-3.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="grid h-9 w-9 place-items-center rounded-xl bg-warning/12 text-warning ring-1 ring-warning/25">
                    <ListOrdered className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold font-display">2 · Their trades</h2>
                    <p className="text-[11px] text-muted-foreground">
                      {enabledCount === 0
                        ? "Turn Watching ON for a trader in step 1 first"
                        : `${feed.feed.length} recent fills · tap Copy to mirror (max $${maxNotional || 25})`}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <Label className="text-muted-foreground whitespace-nowrap">Max $ / copy</Label>
                    <Input
                      value={maxNotional}
                      onChange={(e) => setMaxNotional(e.target.value)}
                      className="h-9 w-20 font-num text-xs rounded-xl"
                      type="number"
                      min={1}
                      max={10000}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={feedLoading || enabledCount === 0}
                    onClick={() => refetchFeed()}
                    className="h-9 rounded-xl"
                  >
                    <RefreshCw className={cn("h-3.5 w-3.5 mr-1.5", feedLoading && "animate-spin")} />
                    Refresh
                  </Button>
                </div>
              </div>
            </div>

            <div className="p-3 sm:p-4">
              {enabledCount === 0 ? (
                <div className="rounded-xl border border-dashed border-border/50 px-3 py-12 text-center space-y-3">
                  <p className="text-xs text-muted-foreground">
                    Go to <strong className="text-foreground">1 · Add trader</strong>, add an address,
                    then press <strong className="text-foreground">Watch</strong>.
                  </p>
                  <Button size="sm" className="rounded-xl" onClick={() => setTab("1")}>
                    Go to Add trader
                  </Button>
                </div>
              ) : feed.feed.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border/50 px-3 py-12 text-center text-xs text-muted-foreground">
                  {feedLoading ? (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading trades from Polymarket…
                    </span>
                  ) : (
                    feed.error || "No recent trades from watching traders. Try Refresh."
                  )}
                </div>
              ) : (
                <div className="space-y-1.5 max-h-[min(32rem,60vh)] overflow-auto">
                  {feed.feed.map((t) => {
                    const already = queuedTxKey.has(`${t.txHash}:${t.side}`);
                    const canLive = !!(
                      t.assetId &&
                      t.conditionId &&
                      t.price != null &&
                      t.price > 0
                    );
                    return (
                      <div
                        key={`${t.txHash}-${t.side}-${t.targetId}`}
                        className="rounded-xl border border-border/45 bg-background/30 px-3 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2.5"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cn(
                                "rounded-md px-1.5 py-0.5 text-[10px] font-bold",
                                t.side === "BUY"
                                  ? "bg-success/15 text-success"
                                  : "bg-destructive/15 text-destructive",
                              )}
                            >
                              {t.side}
                            </span>
                            {t.outcome && (
                              <span className="text-[10px] font-semibold text-muted-foreground">
                                {t.outcome}
                              </span>
                            )}
                            <span className="text-[11px] text-muted-foreground truncate max-w-[14rem] sm:max-w-md">
                              {t.label || fmtAddr(t.address)}
                            </span>
                            <span className="text-[10px] text-muted-foreground ml-auto sm:ml-0">
                              {fmtTimeAgo(t.ts)}
                            </span>
                          </div>
                          <div className="text-sm font-medium leading-snug line-clamp-2">
                            {t.marketQuestion}
                          </div>
                          <div className="text-[11px] font-num text-muted-foreground">
                            {t.size.toFixed(2)} sh
                            {t.price != null ? ` @ $${t.price.toFixed(3)}` : ""}
                            {t.usdcSize > 0 ? ` · ${fmtMoney(t.usdcSize)}` : ""}
                            {!canLive ? " · incomplete data → queue only" : ""}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {t.eventSlug || t.marketSlug ? (
                            <a
                              href={`https://polymarket.com/event/${t.eventSlug || t.marketSlug}`}
                              target="_blank"
                              rel="noreferrer"
                              className="grid h-9 w-9 place-items-center rounded-xl border border-border/50 text-muted-foreground hover:text-foreground"
                              title="Open on Polymarket"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          ) : null}
                          <Button
                            size="sm"
                            className="h-9 rounded-xl gap-1 font-semibold"
                            disabled={already || copyMut.isPending}
                            onClick={() =>
                              copyMut.mutate({
                                targetId: t.targetId,
                                sourceAddress: t.address,
                                sourceTx: t.txHash,
                                side: t.side,
                                size: t.size,
                                price: t.price,
                                marketQuestion: t.marketQuestion,
                                marketSlug: t.marketSlug || undefined,
                                assetId: t.assetId,
                                conditionId: t.conditionId,
                                outcome: t.outcome,
                                sourceTs: t.ts,
                              })
                            }
                          >
                            {already ? (
                              <>
                                <CheckCircle2 className="h-3.5 w-3.5" /> Copied
                              </>
                            ) : (
                              <>
                                <CopyIcon className="h-3.5 w-3.5" />{" "}
                                {canLive && canCopyLive ? "Copy now" : "Queue"}
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </TabsContent>

        {/* ═══ 3 · History ═══ */}
        <TabsContent value="3" className="mt-0 space-y-3">
          <section className={card}>
            <div className="border-b border-border/40 px-4 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-500/12 text-emerald-400 ring-1 ring-emerald-500/30">
                    <History className="h-4 w-4" />
                  </span>
                  <div>
                    <h2 className="text-sm font-semibold font-display">3 · Your copy history</h2>
                    <p className="text-[11px] text-muted-foreground">
                      Pending {pendingCount} · Done {doneCount} · Failed/cancelled {failedCount}
                    </p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9 rounded-xl text-[11px]"
                    disabled={testMut.isPending}
                    onClick={() => testMut.mutate()}
                  >
                    {testMut.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                    ) : (
                      <CustomWalletIcon className="h-3.5 w-3.5 mr-1" />
                    )}
                    Queue test
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-9 rounded-xl"
                    onClick={invalidateAll}
                  >
                    <RefreshCw className="h-3.5 w-3.5 mr-1" />
                    Refresh
                  </Button>
                </div>
              </div>
            </div>

            <div className="p-3 sm:p-4">
              {queueLoading && queue.length === 0 ? (
                <div className="text-xs text-muted-foreground flex items-center gap-2 py-8">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading history…
                </div>
              ) : queue.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border/50 px-3 py-12 text-center space-y-3">
                  <p className="text-xs text-muted-foreground">
                    No copies yet. Open <strong className="text-foreground">Their trades</strong> and
                    tap Copy / Queue.
                  </p>
                  <Button size="sm" className="rounded-xl" onClick={() => setTab("2")}>
                    Go to Their trades
                  </Button>
                </div>
              ) : (
                <div className="space-y-1.5 max-h-[min(32rem,60vh)] overflow-auto">
                  {queue.map((q) => {
                    const stq = String(q.status ?? "pending");
                    const isPending = stq === "pending" || stq === "claimed";
                    const isDone = stq === "done" || stq === "completed";
                    const isFail = stq === "failed" || stq === "cancelled";
                    return (
                      <div
                        key={q.id}
                        className="rounded-xl border border-border/45 bg-background/30 px-3 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cn(
                                "rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase ring-1",
                                isDone && "bg-success/12 text-success ring-success/30",
                                isPending && "bg-warning/12 text-warning ring-warning/30",
                                isFail && "bg-destructive/12 text-destructive ring-destructive/30",
                                !isDone &&
                                  !isPending &&
                                  !isFail &&
                                  "bg-muted text-muted-foreground ring-border/50",
                              )}
                            >
                              {stq}
                            </span>
                            <span
                              className={cn(
                                "text-[10px] font-bold",
                                q.side === "BUY" ? "text-success" : "text-destructive",
                              )}
                            >
                              {q.side}
                            </span>
                            <span className="text-[10px] text-muted-foreground font-num">
                              {q.created_at ? fmtTimeAgo(q.created_at) : ""}
                            </span>
                          </div>
                          <div className="text-sm font-medium line-clamp-2">
                            {q.market_question || "Market"}
                          </div>
                          <div className="text-[11px] font-num text-muted-foreground">
                            size {Number(q.size ?? 0).toFixed(2)}
                            {q.price != null ? ` @ $${Number(q.price).toFixed(3)}` : ""}
                            {q.source_tx
                              ? ` · tx ${String(q.source_tx).slice(0, 10)}…`
                              : ""}
                            {q.error ? ` · ${q.error}` : ""}
                          </div>
                        </div>
                        {isPending && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-9 rounded-xl text-destructive shrink-0"
                            onClick={() => cancelMut.mutate(q.id)}
                            disabled={cancelMut.isPending}
                          >
                            <Ban className="h-3.5 w-3.5 mr-1" />
                            Cancel
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {testId && (
                <p className="mt-3 text-[10px] text-muted-foreground">
                  Last test id: <code className="font-mono">{testId.slice(0, 8)}…</code>
                </p>
              )}
            </div>
          </section>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function StepTab({
  value,
  n,
  title,
  sub,
  icon: Icon,
  done,
  active,
}: {
  value: string;
  n: number;
  title: string;
  sub: string;
  icon: React.ComponentType<{ className?: string }>;
  done: boolean;
  active: boolean;
}) {
  return (
    <TabsTrigger
      value={value}
      className={cn(
        "group h-auto min-h-[4.25rem] sm:min-h-[4.75rem] w-full whitespace-normal justify-start gap-2 sm:gap-3 rounded-xl sm:rounded-2xl border border-border/50 bg-card/80 p-2.5 sm:p-3.5 text-left shadow-sm",
        "transition-all hover:bg-card hover:border-border data-[state=inactive]:text-muted-foreground",
        "data-[state=active]:border-primary/40 data-[state=active]:bg-primary/10 data-[state=active]:shadow-md data-[state=active]:text-foreground",
      )}
    >
      <span
        className={cn(
          "grid h-9 w-9 sm:h-10 sm:w-10 shrink-0 place-items-center rounded-xl ring-1 transition-colors",
          active
            ? "bg-primary/15 text-primary ring-primary/30"
            : done
              ? "bg-success/12 text-success ring-success/25"
              : "bg-muted/40 text-muted-foreground ring-border/40",
        )}
      >
        {done && !active ? <CheckCircle2 className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
      </span>
      <span className="min-w-0 flex flex-col items-start gap-0.5">
        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          Step {n}
        </span>
        <span className="text-[11px] sm:text-sm font-semibold font-display text-foreground leading-tight">
          {title}
        </span>
        <span className="hidden sm:block text-[10px] font-normal text-muted-foreground">{sub}</span>
      </span>
    </TabsTrigger>
  );
}

function StatChip({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div
      className={cn(
        "rounded-xl border px-2.5 py-2 min-w-0",
        ok ? "border-success/25 bg-success/5" : "border-border/50 bg-muted/20",
      )}
    >
      <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div
        className={cn(
          "text-sm font-semibold font-num tabular-nums truncate",
          ok ? "text-success" : "text-foreground",
        )}
      >
        {value}
      </div>
    </div>
  );
}
