import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  Clock,
  Droplet,
  Loader2,
  RefreshCw,
  Search,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { getPolymarketEventBySlug, type PolymarketEventMarket } from "@/lib/polymarket.functions";
import {
  placeTrade,
  placePaperMarketOrder,
  listMyTradingWallets,
  type TradingWalletRow,
} from "@/lib/trade.functions";
import { ensureMarket } from "@/lib/markets.functions";
import { getMarketDiagnostics } from "@/lib/market-diagnostics.functions";
import { ModeBadge, useTradingMode } from "@/hooks/use-trading-mode";
import { invalidateTradingSurfaces } from "@/hooks/use-mode-wallets";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { SafeImage } from "@/components/safe-image";

export const Route = createFileRoute("/_authenticated/event/$slug")({
  head: () => ({ meta: [{ title: "Event — Polymarket Liquidity Suite" }] }),
  component: EventDetailPage,
});

function compact(n: number) {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return Math.round(n).toString();
}
const cents = (p: number) => `${(p * 100).toFixed(1)}¢`;

/** Image with graceful fallback — broken/missing URLs render the fallback node. */
function Avatar({
  src,
  alt,
  className,
  fallback,
}: {
  src?: string | null;
  alt?: string;
  className?: string;
  fallback: React.ReactNode;
}) {
  return (
    <SafeImage
      src={src}
      alt={alt}
      className={cn("object-cover bg-muted/40 ring-1 ring-border/60", className)}
      fallbackClassName={cn("grid place-items-center bg-muted/40 ring-1 ring-border/60", className)}
      fallback={fallback}
    />
  );
}

type Selection = { marketId: string; outcomeIdx: number; side: "BUY" | "SELL" };

function EventDetailPage() {
  const { slug } = Route.useParams();
  const { mode, isPaper } = useTradingMode();
  const qc = useQueryClient();
  const fetchEvent = useServerFn(getPolymarketEventBySlug);
  const listWallets = useServerFn(listMyTradingWallets);
  const resolveMarket = useServerFn(ensureMarket);
  const submitLiveTrade = useServerFn(placeTrade);
  const submitPaperTrade = useServerFn(placePaperMarketOrder);
  const fetchDiagnostics = useServerFn(getMarketDiagnostics);

  const eventQ = useQuery({
    queryKey: ["polymarket-event", slug],
    queryFn: async () => {
      const res = await fetchEvent({ data: { slug } });
      if (res?.error) throw new Error(res.error);
      return res;
    },
    refetchInterval: 30_000,
    staleTime: 12_000,
    placeholderData: (prev) => prev,
    retry: 2,
  });
  const event = eventQ.data?.event ?? null;

  // All paper + live wallets — same balance_usdc cash field everywhere
  const walletsQ = useQuery({
    queryKey: ["trading-wallets-all"],
    queryFn: () => listWallets(),
    refetchInterval: 8_000,
    staleTime: 2_000,
    refetchOnWindowFocus: true,
    placeholderData: (prev) => prev,
  });
  useRealtimeInvalidate("wallets", ["trading-wallets-all"], { pollMs: 8_000 });
  const allWallets = (walletsQ.data ?? []) as TradingWalletRow[];

  const [walletId, setWalletId] = useState<string>("");
  const [sel, setSel] = useState<Selection | null>(null);
  const [orderMode, setOrderMode] = useState<"market" | "limit">("market");
  const [amount, setAmount] = useState("20");
  const [limitPrice, setLimitPrice] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [listQ, setListQ] = useState("");

  // Always follow header Paper/Live — re-pick when mode changes (don't keep paper wallet in Live)
  useEffect(() => {
    if (!allWallets.length) return;
    const current = allWallets.find((w) => w.id === walletId);
    if (current && current.paper_mode === isPaper) return;
    const preferred =
      allWallets.find((w) => w.paper_mode === isPaper && w.can_trade) ??
      allWallets.find((w) => w.paper_mode === isPaper) ??
      allWallets.find((w) => w.can_trade) ??
      allWallets[0];
    if (preferred) setWalletId(preferred.id);
  }, [allWallets, walletId, isPaper]);

  // Recent orders for selected wallet (must stay before any early return)
  const recentOrdersQ = useQuery({
    queryKey: ["event-recent-orders", walletId, isPaper],
    enabled: !!walletId,
    staleTime: 3_000,
    refetchInterval: 8_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("orders")
        .select("id,side,status,filled,size,price,outcome,paper,created_at")
        .eq("wallet_id", walletId)
        .eq("paper", isPaper)
        .order("created_at", { ascending: false })
        .limit(6);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  useRealtimeInvalidate("orders", ["event-recent-orders", walletId, isPaper], {
    pollMs: 6_000,
  });

  const wallet = allWallets.find((w) => w.id === walletId) ?? null;
  // Free cash for trading — NOT portfolio equity (which includes positions)
  const balance = Number(wallet?.balance_usdc ?? wallet?.balance ?? 0);
  const walletIsPaper = wallet ? !!wallet.paper_mode : isPaper;

  const isMultiOutcome = useMemo(
    () => !!event && (event.negRisk || (event.markets.length > 1 && event.markets.every((m) => !!m.groupItemTitle))),
    [event],
  );

  const displayMarkets = useMemo(() => {
    if (!event) return [] as PolymarketEventMarket[];
    const list = [...event.markets];
    if (isMultiOutcome) list.sort((a, b) => (b.outcomePrices[0] ?? 0) - (a.outcomePrices[0] ?? 0));
    return list;
  }, [event, isMultiOutcome]);

  useEffect(() => {
    if (!sel && displayMarkets.length > 0) {
      setSel({ marketId: displayMarkets[0].id, outcomeIdx: 0, side: "BUY" });
    }
  }, [displayMarkets, sel]);

  const selMarket = event?.markets.find((m) => m.id === sel?.marketId) ?? null;
  const marketPrice = selMarket?.outcomePrices[sel?.outcomeIdx ?? 0] ?? 0;
  const usedPrice = orderMode === "limit" && Number(limitPrice) > 0 ? Number(limitPrice) : marketPrice;

  const diagQ = useQuery({
    enabled: !!selMarket?.conditionId,
    queryKey: ["market-diagnostics", selMarket?.conditionId],
    queryFn: () => fetchDiagnostics({ data: { condition_id: selMarket!.conditionId } }),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  const diag = diagQ.data;

  useEffect(() => {
    if (marketPrice > 0) setLimitPrice(marketPrice.toFixed(2));
  }, [marketPrice]);

  const amt = Number(amount) || 0;
  const shares = usedPrice > 0 ? amt / usedPrice : 0;
  const payout = shares * 1;
  const profit = payout - amt;

  const needsWallet = !walletsQ.isLoading && !wallet;
  const cannotTradeLive = !!wallet && !walletIsPaper && !wallet.can_trade;
  const insufficient = !!wallet && sel?.side === "BUY" && amt > balance;
  // Only hard-block live when venue says book closed
  const notAccepting = diag?.accepting_orders === false || diag?.active === false;
  const preflightBlocked = !walletIsPaper && notAccepting === true;
  const priceOk = usedPrice > 0.001 && usedPrice < 0.999;
  const tradeReady =
    !!selMarket &&
    !!sel &&
    !!wallet &&
    amt > 0 &&
    priceOk &&
    !!selMarket.clobTokenIds[sel.outcomeIdx] &&
    !!selMarket.conditionId &&
    !preflightBlocked &&
    !needsWallet &&
    !insufficient &&
    !cannotTradeLive;

  function pickWallet(id: string) {
    // Only same-mode wallets are listed; never flip header by picking the other type
    setWalletId(id);
  }

  const modeWallets = useMemo(
    () => allWallets.filter((w) => w.paper_mode === isPaper),
    [allWallets, isPaper],
  );

  async function submit() {
    if (!selMarket || !sel || !event || !wallet) return;
    const tokenId = selMarket.clobTokenIds[sel.outcomeIdx];
    if (!tokenId || !selMarket.conditionId) {
      toast.error("This market is missing trading metadata — refresh and try again.");
      return;
    }
    setSubmitting(true);
    try {
      const { market_id } = await resolveMarket({
        data: {
          slug: selMarket.slug || `${event.slug}-${selMarket.id}`,
          name: selMarket.groupItemTitle ?? selMarket.question,
          condition_id: selMarket.conditionId,
          clob_token_id_yes: selMarket.clobTokenIds[0],
          clob_token_id_no: selMarket.clobTokenIds[1] ?? selMarket.clobTokenIds[0],
          neg_risk: event.negRisk,
          yes_price: selMarket.outcomePrices[0] ?? 0.5,
        },
      });
      const payload = {
        market_id,
        market_question: selMarket.groupItemTitle ?? selMarket.question,
        outcome: selMarket.outcomes[sel.outcomeIdx],
        token_id: tokenId,
        side: sel.side,
        price: +usedPrice.toFixed(4),
        amount_usdc: amt,
        order_type: (orderMode === "market" ? "FOK" : "GTC") as "FOK" | "GTC",
        wallet_id: wallet.id,
      };
      // Header Paper/Live is source of truth (wallet auto-synced to match)
      if (isPaper !== walletIsPaper) {
        throw new Error(
          isPaper
            ? "Header is Paper — select a paper wallet"
            : "Header is Live — select a live key wallet",
        );
      }
      const res = isPaper
        ? await submitPaperTrade({ data: payload })
        : await submitLiveTrade({
            data: {
              ...payload,
              neg_risk: event.negRisk,
            },
          });
      if ((res as { rejected?: boolean }).rejected) {
        toast.error((res as { error: string }).error || "Order rejected");
        return;
      }
      if (isPaper && (res as { resting?: boolean }).resting) {
        toast.message("Paper limit resting", {
          description:
            (res as { message?: string }).message ||
            "Open until price crosses the live book — cash updates on fill.",
        });
      } else if (isPaper) {
        const px = Number((res as { price?: number }).price ?? usedPrice);
        const before = Number((res as { cash_before?: number }).cash_before);
        const after = Number((res as { cash_after?: number }).cash_after);
        const cashMsg =
          Number.isFinite(before) && Number.isFinite(after)
            ? ` · cash $${before.toFixed(2)} → $${after.toFixed(2)}`
            : " · cash updated";
        toast.success(
          `Paper ${res.side} filled · ${Number(res.shares).toFixed(2)} ${res.outcome} @ $${px.toFixed(3)}${cashMsg}`,
        );
      } else {
        toast.success(
          `Live ${res.side} · ${res.status} — ${res.shares} shares of ${res.outcome}`,
        );
      }
      // Immediate wallet balance refresh on this ticket + same surfaces app-wide
      await walletsQ.refetch();
      invalidateTradingSurfaces(qc);
    } catch (e) {
      toast.error((e as Error).message ?? "Order failed");
    } finally {
      setSubmitting(false);
    }
  }

  if (eventQ.isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-20 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading event…
      </div>
    );
  }

  if (!event) {
    return (
      <div className="space-y-4 pb-6">
        <Link
          to="/markets"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Back to markets
        </Link>
        <section className="rounded-2xl border border-border/55 bg-card/90 p-6 shadow-sm">
          <h2 className="text-base font-semibold font-display">Event not found</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            No event for slug <span className="font-mono text-foreground">{slug}</span>. It may be
            closed or outside the current feed.
          </p>
        </section>
      </div>
    );
  }

  const endDate = event.endDate ? new Date(event.endDate) : null;
  const evFallback = <TrendingUp className="h-7 w-7 text-muted-foreground" />;
  const filteredMarkets = displayMarkets.filter((m) => {
    if (!listQ.trim()) return true;
    const label = (m.groupItemTitle ?? m.question).toLowerCase();
    return label.includes(listQ.trim().toLowerCase());
  });

  const balanceLabel = walletsQ.isLoading
    ? "…"
    : wallet
      ? `$${balance.toFixed(2)}`
      : "—";

  return (
    <div className="space-y-2.5 sm:space-y-3 min-w-0 pb-6 max-w-full overflow-x-hidden">
      <Link
        to="/markets"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground min-h-[44px] sm:min-h-0"
      >
        <ArrowLeft className="h-4 w-4" /> Markets
      </Link>

      <div className="grid gap-2.5 sm:gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)] items-start">
        {/* Main column */}
        <div className="space-y-2.5 sm:space-y-3 min-w-0 order-2 lg:order-1">
          {/* Compact hero */}
          <section className="rounded-2xl border border-border/55 bg-card/90 shadow-sm px-3 py-2.5 sm:px-4 sm:py-3.5">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              <Avatar
                src={event.image}
                alt={event.title}
                className="h-11 w-11 sm:h-14 sm:w-14 shrink-0 rounded-xl"
                fallback={evFallback}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                  {event.tags.slice(0, 2).map((t) => (
                    <span
                      key={t.slug}
                      className="rounded-md bg-muted/45 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      {t.label}
                    </span>
                  ))}
                </div>
                <h1 className="text-base sm:text-lg font-semibold font-display leading-snug tracking-tight line-clamp-2">
                  {event.title}
                </h1>
                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <TrendingUp className="h-3 w-3" /> ${compact(event.volume)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Droplet className="h-3 w-3" /> ${compact(event.liquidity)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {endDate
                      ? endDate.toLocaleDateString(undefined, { month: "short", day: "numeric" })
                      : "—"}
                  </span>
                  <span className="font-semibold text-foreground/80">
                    {isMultiOutcome
                      ? `${event.markets.length} outcomes`
                      : `${event.markets.length} mkt`}
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* Outcomes list — pro aligned rows */}
          <section className="rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden">
            <div className="flex flex-col gap-2.5 border-b border-border/40 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-4">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold font-display">
                  {isMultiOutcome ? "Pick an outcome" : "Markets"}
                </h2>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {isMultiOutcome
                    ? "Select Buy Yes / No · loads the trade ticket"
                    : "Each market resolves on its own"}
                </p>
              </div>
              {displayMarkets.length > 6 && (
                <div className="relative w-full sm:w-52 shrink-0">
                  <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    value={listQ}
                    onChange={(e) => setListQ(e.target.value)}
                    placeholder="Filter…"
                    className="h-9 w-full rounded-xl border border-border/50 bg-background/40 pl-8 pr-3 text-xs focus:outline-none focus:ring-2 focus:ring-primary/25"
                  />
                </div>
              )}
            </div>

            {/* Column labels — desktop */}
            <div
              className={cn(
                "hidden sm:grid items-center gap-3 border-b border-border/30 bg-muted/15 px-4 py-2",
                "text-[9px] font-bold uppercase tracking-wider text-muted-foreground",
                isMultiOutcome
                  ? "grid-cols-[1.5rem_2.25rem_minmax(0,1fr)_5.5rem_9.5rem]"
                  : "grid-cols-[2.25rem_minmax(0,1fr)_5.5rem_9.5rem]",
              )}
            >
              {isMultiOutcome && <span className="text-center">#</span>}
              <span />
              <span>Outcome</span>
              <span className="text-right">Chance</span>
              <span className="text-right pr-0.5">Trade</span>
            </div>

            <div className="max-h-[min(70vh,40rem)] overflow-auto">
              {filteredMarkets.length === 0 ? (
                <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                  No outcomes match “{listQ}”
                </p>
              ) : (
                <ul className="divide-y divide-border/35">
                  {filteredMarkets.map((m, rank) => {
                    const label = m.groupItemTitle ?? m.question;
                    const yes = m.outcomePrices[0] ?? 0;
                    const no = m.outcomePrices[1] ?? Math.max(0, 1 - yes);
                    const pct = Math.round(yes * 100);
                    const selected = sel?.marketId === m.id;
                    const globalRank =
                      displayMarkets.findIndex((x) => x.id === m.id) + 1 || rank + 1;

                    return (
                      <li
                        key={m.id}
                        className={cn(
                          "px-3.5 py-2.5 sm:px-4 sm:py-2.5 transition-colors",
                          selected
                            ? "bg-primary/[0.07] ring-1 ring-inset ring-primary/20"
                            : "hover:bg-muted/20",
                        )}
                      >
                        {/* Desktop: single aligned row */}
                        <div
                          className={cn(
                            "hidden sm:grid items-center gap-3",
                            isMultiOutcome
                              ? "grid-cols-[1.5rem_2.25rem_minmax(0,1fr)_5.5rem_9.5rem]"
                              : "grid-cols-[2.25rem_minmax(0,1fr)_5.5rem_9.5rem]",
                          )}
                        >
                          {isMultiOutcome && (
                            <span className="text-center text-[11px] font-bold tabular-nums text-muted-foreground">
                              {globalRank}
                            </span>
                          )}
                          <Avatar
                            src={m.image ?? event.image}
                            alt={label}
                            className="h-9 w-9 shrink-0 rounded-lg"
                            fallback={
                              <span className="text-[10px] font-bold text-muted-foreground">
                                {label.slice(0, 2).toUpperCase()}
                              </span>
                            }
                          />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold leading-tight">
                              {label}
                            </div>
                            <div className="mt-1 flex items-center gap-2">
                              <div className="h-1.5 flex-1 max-w-[12rem] overflow-hidden rounded-full bg-muted/60">
                                <div
                                  className="h-full rounded-full bg-primary/85"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">
                                ${compact(m.volume)}
                              </span>
                            </div>
                          </div>
                          <div className="text-right leading-none">
                            <div className="text-base font-bold font-num tabular-nums">
                              {pct}%
                            </div>
                            <div className="mt-1 text-[10px] text-muted-foreground tabular-nums">
                              {cents(yes)}
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {m.outcomes.slice(0, 2).map((o, i) => {
                              const active =
                                sel?.marketId === m.id &&
                                sel?.outcomeIdx === i &&
                                sel?.side === "BUY";
                              const p = m.outcomePrices[i] ?? (i === 0 ? yes : no);
                              const isYesLike = i === 0 || /^yes$/i.test(o);
                              return (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() =>
                                    setSel({ marketId: m.id, outcomeIdx: i, side: "BUY" })
                                  }
                                  className={cn(
                                    "h-9 rounded-lg text-[11px] font-bold tabular-nums ring-1 transition-colors",
                                    active
                                      ? isYesLike
                                        ? "bg-success text-success-foreground ring-success/40"
                                        : "bg-destructive text-destructive-foreground ring-destructive/40"
                                      : isYesLike
                                        ? "bg-success/12 text-success ring-success/25 hover:bg-success/20"
                                        : "bg-destructive/12 text-destructive ring-destructive/25 hover:bg-destructive/20",
                                  )}
                                >
                                  {isYesLike ? "Yes" : "No"} {cents(p)}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Mobile: stacked but still aligned */}
                        <div className="sm:hidden space-y-2.5">
                          <div className="flex items-center gap-2.5">
                            {isMultiOutcome && (
                              <span className="w-5 shrink-0 text-center text-[11px] font-bold tabular-nums text-muted-foreground">
                                {globalRank}
                              </span>
                            )}
                            <Avatar
                              src={m.image ?? event.image}
                              alt={label}
                              className="h-10 w-10 shrink-0 rounded-xl"
                              fallback={
                                <span className="text-[11px] font-bold text-muted-foreground">
                                  {label.slice(0, 2).toUpperCase()}
                                </span>
                              }
                            />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-semibold">{label}</div>
                              <div className="mt-0.5 text-[10px] text-muted-foreground tabular-nums">
                                Vol ${compact(m.volume)}
                              </div>
                            </div>
                            <div className="shrink-0 text-right">
                              <div className="text-lg font-bold font-num tabular-nums leading-none">
                                {pct}%
                              </div>
                              <div className="mt-0.5 text-[10px] text-muted-foreground tabular-nums">
                                {cents(yes)}
                              </div>
                            </div>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-muted/55">
                            <div
                              className="h-full rounded-full bg-primary/85"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            {m.outcomes.slice(0, 2).map((o, i) => {
                              const active =
                                sel?.marketId === m.id &&
                                sel?.outcomeIdx === i &&
                                sel?.side === "BUY";
                              const p = m.outcomePrices[i] ?? (i === 0 ? yes : no);
                              const isYesLike = i === 0 || /^yes$/i.test(o);
                              return (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() =>
                                    setSel({ marketId: m.id, outcomeIdx: i, side: "BUY" })
                                  }
                                  className={cn(
                                    "h-10 rounded-xl text-xs font-bold tabular-nums ring-1 transition-colors",
                                    active
                                      ? isYesLike
                                        ? "bg-success text-success-foreground ring-success/40"
                                        : "bg-destructive text-destructive-foreground ring-destructive/40"
                                      : isYesLike
                                        ? "bg-success/12 text-success ring-success/25"
                                        : "bg-destructive/12 text-destructive ring-destructive/25",
                                  )}
                                >
                                  Buy {isYesLike ? "Yes" : "No"} · {cents(p)}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>

          {/* About */}
          <section className="rounded-2xl border border-border/55 bg-card/90 shadow-sm p-4 sm:p-5">
            <h2 className="text-sm font-semibold font-display">About this event</h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">Resolution rules</p>
            {event.description ? (
              <p className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap text-sm text-muted-foreground leading-relaxed">
                {event.description}
              </p>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">No description provided.</p>
            )}
          </section>
        </div>

        {/* Trade ticket — first on mobile, sticky on desktop */}
        <div className="order-1 lg:order-2 lg:sticky lg:top-16 lg:self-start min-w-0">
          <section
            className={cn(
              "rounded-2xl border bg-card/95 shadow-md overflow-hidden",
              isPaper
                ? "border-border/55"
                : "border-warning/40 shadow-warning/10 ring-1 ring-warning/15",
            )}
          >
            {/* Header */}
            <div
              className={cn(
                "flex items-center justify-between gap-2 sm:gap-3 border-b px-3 sm:px-4 py-2.5 sm:py-3",
                isPaper ? "border-border/40 bg-background/30" : "border-warning/25 bg-warning/[0.06]",
              )}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="text-sm font-semibold font-display tracking-tight">Trade</h2>
                  <ModeBadge mode={mode} showHeader />
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {isPaper
                    ? "Paper sim · Market fills now · cash & positions update live"
                    : "Live cash · real CLOB · yellow = live"}
                </p>
              </div>
              <div
                className={cn(
                  "shrink-0 rounded-xl border px-3 py-2 text-right min-w-[7rem] shadow-sm",
                  isPaper
                    ? "border-primary/30 bg-primary/5"
                    : "border-warning/35 bg-warning/5",
                )}
              >
                <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                  {isPaper ? "Paper cash" : "Live free cash"}
                </div>
                <div className="mt-1 text-base font-num font-bold tabular-nums leading-none">
                  {balanceLabel}
                </div>
                {wallet && (
                  <div className="mt-1 text-[9px] text-muted-foreground truncate max-w-[8rem]">
                    {wallet.label}
                  </div>
                )}
              </div>
            </div>

            <div className="p-3 sm:p-4 space-y-3 sm:space-y-3.5">
              {/* Choose wallet — dropdown */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    Choose wallet
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      title="Refresh balances"
                      onClick={() => void walletsQ.refetch()}
                      className="grid h-7 w-7 place-items-center rounded-lg text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                    >
                      <RefreshCw
                        className={cn("h-3.5 w-3.5", walletsQ.isFetching && "animate-spin")}
                      />
                    </button>
                    <Link
                      to="/wallets"
                      className="text-[10px] font-semibold text-primary hover:underline"
                    >
                      Manage
                    </Link>
                  </div>
                </div>

                {walletsQ.isLoading ? (
                  <div className="flex h-11 items-center gap-2 rounded-xl border border-border/45 bg-background/30 px-3 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading wallets…
                  </div>
                ) : modeWallets.length === 0 ? (
                  <div className="rounded-xl border border-warning/30 bg-warning/8 px-3 py-2.5 text-[11px] text-warning">
                    {isPaper ? (
                      <>
                        No paper wallet — seed on{" "}
                        <Link to="/wallets" className="font-semibold underline">
                          Wallets
                        </Link>
                        .
                      </>
                    ) : (
                      <>
                        No live key wallet — import one on{" "}
                        <Link to="/wallets" className="font-semibold underline">
                          Wallets
                        </Link>
                        . Header is Live so only live wallets are listed.
                      </>
                    )}
                  </div>
                ) : (
                  <Select value={walletId || undefined} onValueChange={(v) => pickWallet(v)}>
                    <SelectTrigger className="h-11 w-full rounded-xl border-border/50 bg-background/50 text-left">
                      <SelectValue placeholder="Select wallet…" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl max-h-72">
                      {modeWallets.map((w) => (
                        <SelectItem key={w.id} value={w.id} className="py-2.5 cursor-pointer">
                          {`${w.paper_mode ? "Paper" : "Live"} · ${w.label} · $${Number(w.balance_usdc).toFixed(2)}${w.can_trade ? "" : " (no key)"}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>

              {!selMarket || !sel ? (
                <div className="rounded-xl border border-dashed border-border/50 px-3 py-10 text-center text-xs text-muted-foreground">
                  Pick an outcome from the list to trade.
                </div>
              ) : (
                <>
                  {/* Selected market card */}
                  <div className="flex items-center gap-3 rounded-xl border border-border/50 bg-background/40 p-3">
                    <Avatar
                      src={selMarket.image ?? event.image}
                      alt={selMarket.groupItemTitle ?? selMarket.question}
                      className="h-11 w-11 shrink-0 rounded-xl"
                      fallback={
                        <span className="text-[11px] font-bold text-muted-foreground">
                          {(selMarket.groupItemTitle ?? selMarket.question)
                            .slice(0, 2)
                            .toUpperCase()}
                        </span>
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold leading-snug">
                        {selMarket.groupItemTitle ?? selMarket.question}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                        Selected{" "}
                        <span
                          className={cn(
                            "font-bold",
                            sel.outcomeIdx === 0 ? "text-success" : "text-destructive",
                          )}
                        >
                          {selMarket.outcomes[sel.outcomeIdx]}
                        </span>
                        {" · "}
                        {cents(marketPrice)}
                      </div>
                    </div>
                  </div>

                  {/* Side: Buy / Sell — equal cards */}
                  <div className="space-y-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Side
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {(["BUY", "SELL"] as const).map((s) => {
                        const active = sel.side === s;
                        const isBuy = s === "BUY";
                        return (
                          <button
                            key={s}
                            type="button"
                            onClick={() => setSel({ ...sel, side: s })}
                            className={cn(
                              "flex h-12 flex-col items-center justify-center rounded-xl border text-sm font-bold uppercase tracking-wide transition-all",
                              active
                                ? isBuy
                                  ? "border-success/40 bg-success text-success-foreground shadow-sm"
                                  : "border-destructive/40 bg-destructive text-destructive-foreground shadow-sm"
                                : isBuy
                                  ? "border-success/25 bg-success/8 text-success hover:bg-success/14"
                                  : "border-destructive/25 bg-destructive/8 text-destructive hover:bg-destructive/14",
                            )}
                          >
                            {isBuy ? "Buy" : "Sell"}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Outcome Yes / No — equal pro cards */}
                  <div className="space-y-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Outcome
                    </span>
                    <div
                      className="grid gap-2"
                      style={{
                        gridTemplateColumns: `repeat(${Math.min(selMarket.outcomes.length, 2)}, minmax(0,1fr))`,
                      }}
                    >
                      {selMarket.outcomes.map((o, i) => {
                        const active = sel.outcomeIdx === i;
                        const isYesLike = i === 0 || /^yes$/i.test(o);
                        const price = selMarket.outcomePrices[i] ?? 0;
                        const pct = Math.round(price * 100);
                        return (
                          <button
                            key={i}
                            type="button"
                            onClick={() => setSel({ ...sel, outcomeIdx: i })}
                            className={cn(
                              "relative flex min-h-[4.5rem] flex-col items-stretch justify-between rounded-xl border p-3 text-left transition-all",
                              active
                                ? isYesLike
                                  ? "border-success/45 bg-success/12 shadow-sm ring-1 ring-success/25"
                                  : "border-destructive/45 bg-destructive/12 shadow-sm ring-1 ring-destructive/25"
                                : "border-border/50 bg-background/40 hover:bg-muted/25",
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={cn(
                                  "text-xs font-bold uppercase tracking-wide",
                                  active
                                    ? isYesLike
                                      ? "text-success"
                                      : "text-destructive"
                                    : "text-muted-foreground",
                                )}
                              >
                                {isYesLike ? "Yes" : "No"}
                              </span>
                              {active && (
                                <span
                                  className={cn(
                                    "rounded-md px-1.5 py-0.5 text-[9px] font-bold uppercase",
                                    isYesLike
                                      ? "bg-success/20 text-success"
                                      : "bg-destructive/20 text-destructive",
                                  )}
                                >
                                  Selected
                                </span>
                              )}
                            </div>
                            <div className="mt-2 flex items-end justify-between gap-2">
                              <span
                                className={cn(
                                  "text-xl font-bold font-num tabular-nums leading-none",
                                  active
                                    ? isYesLike
                                      ? "text-success"
                                      : "text-destructive"
                                    : "text-foreground",
                                )}
                              >
                                {pct}%
                              </span>
                              <span className="text-[11px] font-num tabular-nums text-muted-foreground">
                                {cents(price)}
                              </span>
                            </div>
                            <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted/60">
                              <div
                                className={cn(
                                  "h-full rounded-full",
                                  isYesLike ? "bg-success/80" : "bg-destructive/80",
                                )}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Order type */}
                  <div className="space-y-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Order type
                    </span>
                    <div className="grid grid-cols-2 gap-2 h-10 p-1 rounded-xl border border-border/50 bg-background/35">
                      {(["market", "limit"] as const).map((mo) => (
                        <button
                          key={mo}
                          type="button"
                          onClick={() => setOrderMode(mo)}
                          className={cn(
                            "rounded-lg text-xs font-bold uppercase tracking-wide transition-colors",
                            orderMode === mo
                              ? "bg-primary/15 text-primary ring-1 ring-primary/30 shadow-sm"
                              : "text-muted-foreground hover:bg-muted/40",
                          )}
                        >
                          {mo}
                        </button>
                      ))}
                    </div>
                  </div>

                  {orderMode === "limit" && (
                    <div className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Limit price
                      </span>
                      <Input
                        id="limit"
                        type="number"
                        min="0.01"
                        max="0.99"
                        step="0.01"
                        value={limitPrice}
                        onChange={(e) => setLimitPrice(e.target.value)}
                        placeholder="0.01 – 0.99"
                        className="h-11 font-num rounded-xl text-sm"
                      />
                    </div>
                  )}

                  {/* Amount */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Amount (pUSD)
                      </span>
                      <button
                        type="button"
                        disabled={!wallet || balance <= 0}
                        onClick={() => setAmount(String(Math.max(0, Math.floor(balance))))}
                        className="text-[10px] font-semibold text-primary hover:underline disabled:opacity-40"
                      >
                        Max ${Math.max(0, Math.floor(balance))}
                      </button>
                    </div>
                    <Input
                      id="amount"
                      type="number"
                      min="0"
                      step="1"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="h-11 font-num rounded-xl text-sm"
                    />
                    <div className="grid grid-cols-4 gap-1.5">
                      {[5, 20, 50, 100].map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => setAmount(String(v))}
                          className={cn(
                            "h-9 rounded-xl text-xs font-semibold ring-1 transition-colors",
                            amount === String(v)
                              ? "bg-primary/15 text-primary ring-primary/30"
                              : "bg-background/35 text-muted-foreground ring-border/45 hover:bg-muted/40",
                          )}
                        >
                          ${v}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Summary strip — aligned 3-col */}
                  <div className="grid grid-cols-3 gap-2 rounded-xl border border-border/45 bg-background/35 p-2.5">
                    <div className="text-center min-w-0">
                      <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                        Price
                      </div>
                      <div className="mt-1 text-sm font-num font-semibold tabular-nums truncate">
                        {cents(usedPrice)}
                      </div>
                    </div>
                    <div className="text-center min-w-0 border-x border-border/40">
                      <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                        Shares
                      </div>
                      <div className="mt-1 text-sm font-num font-semibold tabular-nums truncate">
                        {shares.toFixed(2)}
                      </div>
                    </div>
                    <div className="text-center min-w-0">
                      <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                        {sel.side === "BUY" ? "To win" : "Out"}
                      </div>
                      <div
                        className={cn(
                          "mt-1 text-sm font-num font-semibold tabular-nums truncate",
                          sel.side === "BUY" ? "text-success" : "text-foreground",
                        )}
                      >
                        ${sel.side === "BUY" ? payout.toFixed(2) : amt.toFixed(2)}
                      </div>
                    </div>
                  </div>

                  {needsWallet ? (
                    <div className="space-y-2 rounded-xl border border-warning/35 bg-warning/10 p-3 text-xs text-warning">
                      <div className="font-semibold">No wallet selected</div>
                      <p className="text-warning/85 text-[11px] leading-relaxed">
                        Add a paper wallet or import a live key, then pick it above.
                      </p>
                      <Button asChild className="w-full h-10 rounded-xl" size="sm">
                        <Link to="/wallets">Open wallets</Link>
                      </Button>
                    </div>
                  ) : cannotTradeLive ? (
                    <div className="space-y-2 rounded-xl border border-warning/35 bg-warning/10 p-3 text-xs text-warning">
                      <div className="font-semibold">Live wallet has no key</div>
                      <p className="text-warning/85 text-[11px] leading-relaxed">
                        Re-import with a private key, or use a paper wallet.
                      </p>
                      <Button asChild className="w-full h-10 rounded-xl" size="sm">
                        <Link to="/wallets">Wallets</Link>
                      </Button>
                    </div>
                  ) : preflightBlocked && !walletIsPaper ? (
                    <div className="space-y-1.5 rounded-xl border border-destructive/35 bg-destructive/10 p-3 text-xs">
                      <div className="font-semibold text-destructive">Book closed</div>
                      <Button
                        size="sm"
                        className="w-full h-9 rounded-xl"
                        onClick={() => diagQ.refetch()}
                        disabled={diagQ.isFetching}
                      >
                        {diagQ.isFetching ? "…" : "Retry"}
                      </Button>
                    </div>
                  ) : insufficient ? (
                    <div className="space-y-2 rounded-xl border border-destructive/35 bg-destructive/10 p-3 text-xs">
                      <div className="flex justify-between font-semibold text-destructive">
                        <span>Low balance</span>
                        <span className="font-num">need ${(amt - balance).toFixed(2)}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <Button asChild size="sm" className="h-9 rounded-xl">
                          <Link to="/wallets" hash="deposit">
                            Deposit
                          </Link>
                        </Button>
                        <button
                          type="button"
                          onClick={() => setAmount(String(Math.max(0, Math.floor(balance))))}
                          className="h-9 rounded-xl bg-muted/50 text-[11px] font-semibold ring-1 ring-border"
                        >
                          Use max
                        </button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      onClick={submit}
                      disabled={!tradeReady || submitting}
                      className={cn(
                        "w-full h-12 rounded-xl text-sm font-bold font-display shadow-sm",
                        sel.side === "BUY"
                          ? "bg-success text-success-foreground hover:bg-success/90"
                          : "bg-destructive text-destructive-foreground hover:bg-destructive/90",
                      )}
                    >
                      {submitting ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Loader2 className="h-4 w-4 animate-spin" /> Submitting…
                        </span>
                      ) : (
                        <span className="flex flex-col items-center leading-tight">
                          <span>
                            {sel.side === "BUY" ? "Buy" : "Sell"}{" "}
                            {selMarket.outcomes[sel.outcomeIdx]}
                          </span>
                          <span className="text-[11px] font-medium opacity-90">
                            {shares.toFixed(2)} sh · {cents(usedPrice)} · ${amt.toFixed(2)}
                          </span>
                        </span>
                      )}
                    </Button>
                  )}

                  <p className="text-center text-[10px] text-muted-foreground">
                    Free cash from selected wallet
                    {wallet ? ` · ${walletIsPaper ? "Paper" : "Live"} · ${wallet.label}` : ""}
                    {isPaper
                      ? " · money only moves on this paper wallet (not Live “my wallet”)"
                      : " · real CLOB"}
                  </p>

                  {/* Recent orders for this wallet — proves blotter updates */}
                  <div className="rounded-xl border border-border/45 bg-background/30 p-2.5">
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        Recent {isPaper ? "paper" : "live"} orders
                      </span>
                      <Link
                        to="/engine"
                        className="text-[10px] font-semibold text-primary hover:underline"
                      >
                        All orders →
                      </Link>
                    </div>
                    {(recentOrdersQ.data?.length ?? 0) === 0 ? (
                      <p className="text-[11px] text-muted-foreground py-2 text-center">
                        No orders yet — place a Market buy above.
                      </p>
                    ) : (
                      <div className="space-y-1 max-h-36 overflow-y-auto">
                        {recentOrdersQ.data!.map((o) => (
                          <div
                            key={o.id}
                            className="grid grid-cols-[auto_1fr_auto] gap-2 rounded-lg bg-muted/20 px-2 py-1.5 text-[10px]"
                          >
                            <span
                              className={cn(
                                "font-bold uppercase",
                                o.side === "BUY" ? "text-success" : "text-destructive",
                              )}
                            >
                              {o.side}
                            </span>
                            <span className="truncate text-muted-foreground">
                              {o.outcome ?? "—"} · {Number(o.filled || 0).toFixed(1)}/
                              {Number(o.size).toFixed(1)} @ ${Number(o.price).toFixed(2)}
                            </span>
                            <span
                              className={cn(
                                "font-semibold shrink-0",
                                o.status === "Filled"
                                  ? "text-success"
                                  : o.status === "Cancelled"
                                    ? "text-muted-foreground"
                                    : "text-warning",
                              )}
                            >
                              {o.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
