import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  Clock,
  Droplet,
  ExternalLink,
  Info,
  Loader2,
  TrendingUp,
} from "lucide-react";
import { toast } from "sonner";
import { PanelCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import { cn } from "@/lib/utils";
import { getPolymarketMarkets } from "@/lib/polymarket.functions";
import { placeTrade, placePaperMarketOrder, getMyTradingWallet } from "@/lib/trade.functions";
import { ensureMarket } from "@/lib/markets.functions";
import { useTradingMode } from "@/hooks/use-trading-mode";
import { invalidateTradingSurfaces } from "@/hooks/use-mode-wallets";
import { SafeImage } from "@/components/safe-image";

export const Route = createFileRoute("/_authenticated/market/$id")({
  head: () => ({ meta: [{ title: "Market — Polymarket Liquidity Suite" }] }),
  component: MarketDetailPage,
});

function compact(n: number) {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return Math.round(n).toString();
}
const cents = (p: number) => `${(p * 100).toFixed(1)}¢`;

function MarketDetailPage() {
  const { id } = Route.useParams();
  const { mode, isPaper } = useTradingMode();
  const fetchMarkets = useServerFn(getPolymarketMarkets);
  const resolveMarket = useServerFn(ensureMarket);

  const marketsQ = useQuery({
    queryKey: ["polymarket-markets"],
    queryFn: () => fetchMarkets({ data: { limit: 100 } }),
    refetchInterval: 30_000,
    staleTime: 15_000,
    placeholderData: (prev) => prev,
  });

  const market = useMemo(
    () => marketsQ.data?.markets.find((m) => m.id === id || m.slug === id) ?? null,
    [marketsQ.data, id],
  );

  const outcomes = market?.outcomes ?? [];
  const prices = market?.outcomePrices ?? [];
  const hasPrices = prices.length > 0 && prices.length === outcomes.length;

  const [outcomeIdx, setOutcomeIdx] = useState(0);
  const [tradeSide, setTradeSide] = useState<"BUY" | "SELL">("BUY");
  const [orderMode, setOrderMode] = useState<"market" | "limit">("market");
  const [amount, setAmount] = useState("20");
  const [limitPrice, setLimitPrice] = useState("");

  useEffect(() => {
    if (hasPrices && prices[outcomeIdx] != null) setLimitPrice(prices[outcomeIdx].toFixed(2));
  }, [hasPrices, outcomeIdx, prices]);

  const marketPrice = prices[outcomeIdx] ?? 0;
  const usedPrice =
    orderMode === "limit" && Number(limitPrice) > 0 ? Number(limitPrice) : marketPrice;
  const amt = Number(amount) || 0;
  const shares = usedPrice > 0 ? amt / usedPrice : 0;
  const payout = shares * 1;
  const profit = payout - amt;
  const returnPct = amt > 0 ? (profit / amt) * 100 : 0;

  const qc = useQueryClient();
  const fetchWallet = useServerFn(getMyTradingWallet);
  const walletQ = useQuery({
    queryKey: ["trading-wallet", mode],
    queryFn: () => fetchWallet({ data: { mode } }),
    refetchInterval: 12_000,
    staleTime: 5_000,
    placeholderData: (prev) => prev,
  });
  const balance = Number(walletQ.data?.balance ?? 0);

  const placeLive = useServerFn(placeTrade);
  const placePaper = useServerFn(placePaperMarketOrder);
  const tradeMut = useMutation({
    mutationFn: async () => {
      if (!market || !hasPrices) throw new Error("Market not ready");
      if (amt <= 0) throw new Error("Enter an amount greater than $0.");
      if (!(usedPrice > 0.001 && usedPrice < 0.999)) {
        throw new Error("Price must be between 0.001 and 0.999");
      }
      const tokenId = market.clobTokenIds?.[outcomeIdx];
      if (!tokenId) throw new Error("This market has no CLOB token id — cannot trade.");
      if (!market.conditionId) throw new Error("Missing condition id — cannot resolve market.");
      if (tradeSide === "BUY" && balance < amt) {
        throw new Error(`Wallet has $${balance.toFixed(2)}, need $${amt.toFixed(2)}.`);
      }
      if (!walletQ.data?.id && isPaper) {
        throw new Error("No paper wallet — open Wallets or refresh.");
      }
      if (!walletQ.data?.id && !isPaper) {
        throw new Error("No live trading wallet — import a key wallet on /wallets.");
      }
      if (!isPaper && walletQ.data && !walletQ.data.can_trade) {
        throw new Error("Live wallet is watch-only (no key). Import a signing key on /wallets.");
      }
      if (!isPaper && walletQ.data?.paper_mode) {
        throw new Error("Header is Live — cannot use a paper wallet.");
      }
      if (isPaper && walletQ.data && !walletQ.data.paper_mode) {
        throw new Error("Header is Paper — cannot use a live wallet.");
      }

      // Resolve Gamma market → local UUID (required by placeTrade / paper orders)
      const { market_id } = await resolveMarket({
        data: {
          slug: market.slug || market.id,
          name: market.question,
          condition_id: market.conditionId,
          clob_token_id_yes: market.clobTokenIds[0],
          clob_token_id_no: market.clobTokenIds[1] ?? market.clobTokenIds[0],
          neg_risk: market.negRisk,
          yes_price: market.outcomePrices[0] ?? 0.5,
        },
      });

      const base = {
        market_id,
        market_question: market.question,
        outcome: outcomes[outcomeIdx],
        token_id: tokenId,
        side: tradeSide,
        price: +usedPrice.toFixed(4),
        amount_usdc: amt,
        order_type: (orderMode === "market" ? "FOK" : "GTC") as "FOK" | "GTC",
        wallet_id: walletQ.data?.id,
      };

      // Header mode is absolute
      if (isPaper) {
        return placePaper({ data: base });
      }
      return placeLive({
        data: {
          ...base,
          neg_risk: market.negRisk,
        },
      });
    },
    onSuccess: (res) => {
      if ((res as { rejected?: boolean }).rejected) {
        toast.error((res as { error: string }).error || "Order rejected");
        return;
      }
      if (isPaper && (res as { resting?: boolean }).resting) {
        toast.message("Paper limit resting", {
          description: "Order Open until price crosses the live book.",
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
          `Live ${res.side} ${res.shares} "${res.outcome}" — ${String(res.status)} (CLOB)`,
        );
      }
      invalidateTradingSurfaces(qc);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (marketsQ.isLoading && !marketsQ.data) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground py-20 justify-center">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading market…
      </div>
    );
  }

  if (!market) {
    return (
      <div className="space-y-4">
        <Link
          to="/markets"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Back to markets
        </Link>
        <PanelCard
          title="Market not found"
          subtitle="It may be outside the top-100 by volume or recently closed."
        >
          <div className="text-sm text-muted-foreground">
            Market id <span className="font-mono">{id}</span> isn&apos;t in the current feed.
            Prefer opening markets from the list (event pages support full buy/sell).
          </div>
          <Button asChild className="mt-3" size="sm">
            <Link to="/markets">Browse markets</Link>
          </Button>
        </PanelCard>
      </div>
    );
  }

  const endDate = market.endDate ? new Date(market.endDate) : null;
  const yes = prices[0];
  const canSubmit =
    hasPrices &&
    !market.closed &&
    amt > 0 &&
    usedPrice > 0.001 &&
    usedPrice < 0.999 &&
    !tradeMut.isPending &&
    !(tradeSide === "BUY" && amt > balance);

  return (
    <div className="space-y-6">
      <Link
        to="/markets"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> Back to markets
      </Link>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-6">
          <div className="glass rounded-2xl p-5">
            <div className="flex gap-4">
              <SafeImage
                src={market.image}
                alt=""
                className="h-16 w-16 shrink-0 rounded-xl object-cover ring-1 ring-border/60"
                fallbackClassName="h-16 w-16 shrink-0 rounded-xl ring-1 ring-border/60"
                fallback={<TrendingUp className="h-6 w-6 text-muted-foreground" />}
              />
              <div className="min-w-0 flex-1">
                <h1 className="text-lg font-semibold leading-snug font-display">{market.question}</h1>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                  <Stat
                    icon={<TrendingUp className="h-3 w-3" />}
                    label="Volume"
                    value={`$${compact(market.volume)}`}
                  />
                  <Stat
                    icon={<Droplet className="h-3 w-3" />}
                    label="Liquidity"
                    value={`$${compact(market.liquidity)}`}
                  />
                  <Stat
                    icon={<Clock className="h-3 w-3" />}
                    label="Ends"
                    value={
                      endDate
                        ? endDate.toLocaleDateString(undefined, {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })
                        : "—"
                    }
                  />
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 ring-1 font-display",
                      market.closed
                        ? "bg-destructive/15 text-destructive ring-destructive/30"
                        : "bg-success/15 text-success ring-success/30",
                    )}
                  >
                    {market.closed ? "Closed" : "Active"}
                  </span>
                </div>
              </div>
            </div>

            {yes != null && (
              <div className="mt-5">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-semibold text-success">Yes {Math.round(yes * 100)}%</span>
                  <span className="font-semibold text-destructive">
                    No {Math.round((1 - yes) * 100)}%
                  </span>
                </div>
                <div className="mt-1.5 h-2 rounded-full bg-destructive/25 overflow-hidden">
                  <div
                    className="h-full bg-success transition-all"
                    style={{ width: `${Math.round(yes * 100)}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          <PanelCard
            title="Outcomes"
            subtitle="Price ≈ implied probability. Tap one to trade it."
          >
            {!hasPrices ? (
              <div className="text-sm text-muted-foreground">No live prices for this market.</div>
            ) : (
              <div className="space-y-2">
                {outcomes.map((o, i) => {
                  const p = prices[i] ?? 0;
                  const active = i === outcomeIdx;
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setOutcomeIdx(i);
                        setTradeSide("BUY");
                      }}
                      className={cn(
                        "w-full flex items-center justify-between rounded-xl border px-4 py-3 text-left transition",
                        active
                          ? "border-primary/50 bg-primary/10 ring-1 ring-primary/30"
                          : "border-border/60 hover:bg-accent/30",
                      )}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate font-display">{o}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {Math.round(p * 100)}% implied
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-base font-num">{cents(p)}</div>
                        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                          per share
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </PanelCard>

          <PanelCard title="About this market" subtitle="How it resolves">
            <div className="space-y-3 text-sm text-muted-foreground font-body">
              <p>
                Winning shares redeem for <span className="text-foreground">$1.00</span>; losers go
                to $0.
              </p>
              <a
                href={`https://polymarket.com/market/${market.slug}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                <Info className="h-3.5 w-3.5" /> Rules on Polymarket{" "}
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </PanelCard>
        </div>

        <div className="lg:sticky lg:top-20 h-fit">
          <PanelCard
            title="Trade"
            subtitle={
              market.closed
                ? "Market closed"
                : isPaper
                  ? "Paper · matches live book · ledger cash"
                  : "Live · real Polymarket CLOB"
            }
          >
            {/* Wallet for current header mode */}
            <div
              className={cn(
                "mb-3 flex items-center gap-2.5 rounded-xl border px-3 py-2.5",
                isPaper ? "border-primary/25 bg-primary/5" : "border-warning/30 bg-warning/5",
              )}
            >
              <CustomWalletIcon
                className={cn("h-4 w-4 shrink-0", isPaper ? "text-primary" : "text-warning")}
              />
              <div className="min-w-0 flex-1">
                <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                  {isPaper ? "Paper wallet" : "Live wallet"}
                </div>
                {walletQ.data ? (
                  <div className="text-sm font-semibold truncate">
                    {walletQ.data.label}{" "}
                    <span className="font-num tabular-nums text-muted-foreground font-normal">
                      · ${balance.toFixed(2)}
                    </span>
                  </div>
                ) : (
                  <div className="text-xs text-muted-foreground">
                    {isPaper ? "No paper wallet" : "No live key wallet"} —{" "}
                    <Link to="/wallets" className="text-primary underline font-semibold">
                      Wallets
                    </Link>
                  </div>
                )}
              </div>
              <span
                className={cn(
                  "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ring-1",
                  isPaper
                    ? "bg-primary/12 text-primary ring-primary/25"
                    : "bg-warning/12 text-warning ring-warning/25",
                )}
              >
                {isPaper ? "Paper" : "Live"}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-muted/30 p-1">
              {(["BUY", "SELL"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setTradeSide(s)}
                  className={cn(
                    "rounded-md py-1.5 text-sm font-medium font-display transition",
                    tradeSide === s
                      ? s === "BUY"
                        ? "bg-success/20 text-success"
                        : "bg-destructive/20 text-destructive"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {s === "BUY" ? "Buy" : "Sell"}
                </button>
              ))}
            </div>

            {hasPrices && (
              <div
                className="mt-3 grid gap-1.5"
                style={{
                  gridTemplateColumns: `repeat(${Math.min(outcomes.length, 2)}, minmax(0,1fr))`,
                }}
              >
                {outcomes.map((o, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setOutcomeIdx(i)}
                    className={cn(
                      "rounded-md py-2 text-sm font-medium ring-1 transition font-display",
                      i === outcomeIdx
                        ? "bg-primary/20 text-primary ring-primary/40"
                        : "bg-muted/30 text-muted-foreground ring-border hover:bg-muted/50",
                    )}
                  >
                    {o} {cents(prices[i] ?? 0)}
                  </button>
                ))}
              </div>
            )}

            <div className="mt-3 flex items-center gap-2 text-xs">
              {(["market", "limit"] as const).map((mo) => (
                <button
                  key={mo}
                  type="button"
                  onClick={() => setOrderMode(mo)}
                  className={cn(
                    "rounded-md px-2.5 py-1 ring-1 transition capitalize font-display",
                    orderMode === mo
                      ? "bg-primary/15 text-primary ring-primary/40"
                      : "bg-muted/30 text-muted-foreground ring-border hover:bg-muted/50",
                  )}
                >
                  {mo}
                </button>
              ))}
            </div>

            {orderMode === "limit" && (
              <div className="mt-3 space-y-1.5">
                <Label htmlFor="limit">Limit price (0–1)</Label>
                <Input
                  id="limit"
                  type="number"
                  min="0.01"
                  max="0.99"
                  step="0.01"
                  value={limitPrice}
                  onChange={(e) => setLimitPrice(e.target.value)}
                  className="font-num"
                />
              </div>
            )}

            <div className="mt-3 space-y-1.5">
              <Label htmlFor="amount">
                {tradeSide === "BUY" ? "Amount (pUSD)" : "Sell notional (pUSD)"}
              </Label>
              <Input
                id="amount"
                type="number"
                min="0"
                step="1"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="font-num"
              />
              <div className="flex gap-1.5">
                {[1, 20, 100].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setAmount(String(v))}
                    className="flex-1 rounded-md bg-muted/30 py-1 text-[11px] text-muted-foreground ring-1 ring-border hover:bg-muted/50"
                  >
                    ${v}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between rounded-lg bg-muted/30 px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                <CustomWalletIcon className="h-3.5 w-3.5" /> {walletQ.data?.label ?? "Wallet"}
              </span>
              <span
                className={cn(
                  "font-num font-semibold",
                  balance < amt && tradeSide === "BUY" ? "text-destructive" : "text-foreground",
                )}
              >
                ${balance.toFixed(2)}
              </span>
            </div>

            <div className="mt-3 space-y-1.5 rounded-lg bg-muted/30 px-3 py-2.5 text-xs">
              <Row k="Avg price" v={cents(usedPrice)} />
              <Row k="Shares" v={shares.toFixed(2)} />
              {tradeSide === "BUY" ? (
                <>
                  <Row k="Potential payout" v={`$${payout.toFixed(2)}`} />
                  <Row
                    k="To win"
                    v={`+$${Math.max(0, profit).toFixed(2)} (${returnPct.toFixed(0)}%)`}
                    accent
                  />
                </>
              ) : (
                <Row k="Est. proceeds" v={`$${amt.toFixed(2)}`} accent />
              )}
            </div>

            {tradeSide === "BUY" && amt > balance && (
              <p className="mt-2 text-[11px] text-destructive text-center">
                Insufficient pUSD for this buy.
              </p>
            )}

            <Button
              onClick={() => tradeMut.mutate()}
              disabled={!canSubmit}
              className={cn(
                "mt-3 w-full font-display",
                tradeSide === "BUY"
                  ? "bg-success text-success-foreground hover:bg-success/90"
                  : "bg-destructive text-destructive-foreground hover:bg-destructive/90",
              )}
            >
              {tradeMut.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> Placing…
                </>
              ) : (
                <>
                  {tradeSide === "BUY" ? "Buy" : "Sell"}{" "}
                  {hasPrices ? outcomes[outcomeIdx] : ""}
                </>
              )}
            </Button>
            <p className="mt-2 text-[10px] text-muted-foreground text-center font-body">
              Signed + posted to Polymarket CLOB on Polygon.
              {tradeSide === "SELL" ? " Sell needs open shares on this outcome." : ""}
            </p>
          </PanelCard>
        </div>
      </div>
    </div>
  );
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-muted/30 px-2 py-0.5 text-muted-foreground ring-1 ring-border/60">
      {icon}
      <span className="uppercase tracking-wider text-[10px]">{label}</span>
      <span className="font-medium text-foreground">{value}</span>
    </span>
  );
}

function Row({ k, v, accent }: { k: string; v: string; accent?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{k}</span>
      <span className={cn("font-num", accent ? "text-success font-semibold" : "text-foreground")}>
        {v}
      </span>
    </div>
  );
}
