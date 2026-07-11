import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Octagon,
  Square,
  Send,
  X,
  Activity,
  AlertTriangle,
  Eye,
  Loader2,
  Radio,
  ListOrdered,
  BookOpen,
  ExternalLink,
} from "lucide-react";
import { CustomWalletIcon, CustomWalletIconImg } from "@/components/icons/wallet-icon";
import { Bar, BarChart, ResponsiveContainer, YAxis } from "recharts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BotActivityPanel } from "@/components/bot-activity-panel";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { useOrderBookLive } from "@/hooks/use-orderbook-live";
import { ModeBadge, useTradingMode } from "@/hooks/use-trading-mode";
import { invalidateTradingSurfaces } from "@/hooks/use-mode-wallets";
import { cancelAllOrders, emergencyStop } from "@/lib/api.functions";
import { placeTrade, placePaperMarketOrder } from "@/lib/trade.functions";
import {
  placeOrder as placePaperOrderFn,
  cancelOrder as cancelOrderFn,
} from "@/lib/engine.functions";
import { getOrderBook } from "@/lib/polymarket.functions";
import { DeltaNeutralQuotesPanel } from "@/components/dn-quotes-panel";
import { cn } from "@/lib/utils";

/** Shared surface for Live Engine cards — keeps header / Watching / Ticket / Book / Orders aligned. */
const engineCard =
  "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";
const engineCardPad = "p-4 sm:p-5";
const engineSeg =
  "grid grid-cols-2 gap-1.5 h-11 p-1 rounded-xl border border-border/50 bg-background/35";
const engineSegBtn =
  "rounded-lg text-xs font-bold uppercase tracking-wider font-display transition-colors disabled:opacity-40";
const engineField =
  "h-11 rounded-xl border-border/50 bg-background/40 font-display";
const engineLabel =
  "text-[10px] font-semibold uppercase tracking-wider text-muted-foreground font-display";

export const Route = createFileRoute("/_authenticated/engine")({
  head: () => ({ meta: [{ title: "Trading Engine — Polymarket Liquidity Suite" }] }),
  component: EnginePage,
});

function EnginePage() {
  const qc = useQueryClient();
  /** Header Paper/Live — source of truth for ticket wallet + place path */
  const { mode, isPaper } = useTradingMode();
  const cancelAll = useServerFn(cancelAllOrders);
  const stop = useServerFn(emergencyStop);
  const placeLive = useServerFn(placeTrade);
  const placePaperEngine = useServerFn(placePaperOrderFn);
  const placePaperMarket = useServerFn(placePaperMarketOrder);
  const cancelOrder = useServerFn(cancelOrderFn);

  const markets = useQuery({
    queryKey: ["markets-all"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("markets")
        .select(
          "id,name,midpoint,spread,volume_24h,status,clob_token_id_yes,clob_token_id_no,neg_risk",
        )
        .eq("status", "Active")
        .order("volume_24h", { ascending: false, nullsFirst: false })
        .limit(80);
      if (error) throw error;
      return data;
    },
    staleTime: 20_000,
    placeholderData: (prev) => prev,
  });
  const wallets = useQuery({
    queryKey: ["wallets-active", mode],
    queryFn: async () => {
      // Scope to the signed-in user explicitly — never rely on RLS alone to
      // keep another account's wallet out of this picker (see RLS fix in
      // scripts/fix-wallets-rls-leak.sql; this is defense-in-depth).
      //
      // NEVER select encrypted_private_key from the browser client — column is
      // revoked for authenticated and the whole wallets query fails with
      // "permission denied", which looked like "no live wallet".
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [];
      const { data, error } = await supabase
        .from("wallets")
        .select("id,label,status,balance_usdc,address,paper_mode")
        .eq("user_id", auth.user.id)
        .eq("status", "active")
        .eq("paper_mode", isPaper)
        .order("created_at");
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 10_000,
    placeholderData: (prev) => prev,
  });

  // Wallets for current header mode only (paper vs live)
  const modeWallets = wallets.data ?? [];

  // Paper market buys fill instantly (status=Filled). Listing only Open/Partial
  // made successful paper trades look "missing". Show resting + recent history.
  const orders = useQuery({
    queryKey: ["orders", "active", mode],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("orders")
        .select("*, markets(name), wallets(label,paper_mode)")
        .eq("paper", isPaper)
        .in("status", ["Pending", "Open", "PartiallyFilled", "Filled", "Cancelled"])
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 4_000,
    placeholderData: (prev) => prev,
  });
  useRealtimeInvalidate("orders", ["orders", "active", mode]);
  useRealtimeInvalidate("trades", ["orders", "active", mode]);
  const restingOrders = useMemo(
    () =>
      (orders.data ?? []).filter((o: { status?: string }) =>
        ["Pending", "Open", "PartiallyFilled"].includes(String(o.status)),
      ),
    [orders.data],
  );
  const recentOrders = useMemo(
    () =>
      (orders.data ?? []).filter((o: { status?: string }) =>
        ["Filled", "Cancelled"].includes(String(o.status)),
      ),
    [orders.data],
  );
  useRealtimeInvalidate("wallets", ["wallets-active", mode]);

  // Order ticket state
  const [marketId, setMarketId] = useState<string>("");
  const [walletId, setWalletId] = useState<string>("");
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [outcome, setOutcome] = useState<"YES" | "NO">("YES");
  const [price, setPrice] = useState("0.50");
  const [size, setSize] = useState("100");
  /** When true, live book may overwrite price (marketable defaults). */
  const priceTouchedRef = useRef(false);

  useEffect(() => {
    if (!marketId && markets.data?.[0]) setMarketId(markets.data[0].id);
  }, [markets.data, marketId]);

  // Always bind ticket wallet to header Paper/Live mode
  useEffect(() => {
    if (!modeWallets.length) {
      setWalletId("");
      return;
    }
    const stillValid = modeWallets.some((w) => w.id === walletId);
    if (stillValid) return;
    // Prefer funded live wallet when available
    const preferred =
      !isPaper
        ? [...modeWallets].sort(
            (a, b) => Number(b.balance_usdc ?? 0) - Number(a.balance_usdc ?? 0),
          )[0]
        : modeWallets[0];
    setWalletId(preferred.id);
  }, [mode, modeWallets, walletId, isPaper]);

  // Changing market / side / outcome → allow auto price from book again
  useEffect(() => {
    priceTouchedRef.current = false;
  }, [marketId, side, outcome]);

  const selectedMarket = markets.data?.find((m) => m.id === marketId);
  const selectedWallet = modeWallets.find((w) => w.id === walletId);
  // Ticket mode follows HEADER toggle, not a stale wallet from the other mode
  const isPaperWallet = isPaper;

  const strategy = useQuery({
    queryKey: ["strategy-settings", walletId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("strategy_settings")
        .select("engine_running")
        .eq("wallet_id", walletId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!walletId,
    refetchInterval: 15_000,
  });
  const engineRunning = strategy.data?.engine_running ?? false;
  const walletBalance = Number(selectedWallet?.balance_usdc ?? 0);

  const placeMut = useMutation({
    mutationFn: async () => {
      if (!selectedMarket) throw new Error("Select a market");
      if (!walletId) throw new Error("Select a wallet");
      const tokenId =
        outcome === "YES" ? selectedMarket.clob_token_id_yes : selectedMarket.clob_token_id_no;
      if (!tokenId)
        throw new Error(`Market is missing ${outcome} Polymarket token id — cannot place order`);
      const px = Number(price);
      const sz = Number(size);
      if (!(px > 0 && px < 1)) throw new Error("Price must be between 0 and 1");
      if (!(sz > 0)) throw new Error("Size must be > 0");
      const amount_usdc = +(px * sz).toFixed(4);

      // Header mode is absolute: Live never paper-fills, Paper never hits CLOB
      if (isPaper) {
        if (!selectedWallet?.paper_mode) {
          throw new Error("Select a paper wallet (header is Paper mode).");
        }
        try {
          return await placePaperEngine({
            data: {
              wallet_id: walletId,
              market_id: marketId,
              side,
              price: px,
              size: sz,
              outcome,
            },
          });
        } catch (e) {
          console.warn("[engine manual] paper placeOrder failed, trying placePaperMarketOrder", e);
          return placePaperMarket({
            data: {
              market_id: marketId,
              market_question: selectedMarket.name,
              outcome,
              token_id: tokenId,
              side,
              price: px,
              amount_usdc,
              order_type: "GTC",
              wallet_id: walletId,
            },
          });
        }
      }

      if (selectedWallet?.paper_mode) {
        throw new Error("Live mode requires a live key wallet — switch wallet or header mode.");
      }
      return placeLive({
        data: {
          market_id: marketId,
          market_question: selectedMarket.name,
          outcome,
          token_id: tokenId,
          neg_risk: !!selectedMarket.neg_risk,
          side,
          price: px,
          amount_usdc,
          order_type: "GTC",
          wallet_id: walletId,
        },
      });
    },
    onSuccess: (res) => {
      if ((res as { rejected?: boolean }).rejected) {
        toast.error((res as { error: string }).error || "Order rejected");
        return;
      }
      const paper = isPaper || !!(res as { paper?: boolean }).paper;
      const status = String((res as { status?: string }).status ?? "Open");
      const filled = Number(
        (res as { filled?: number; filled_size?: number }).filled ??
          (res as { filled_size?: number }).filled_size ??
          0,
      );
      if (paper) {
        const hint = (res as { book_hint?: string | null }).book_hint;
        const cashMoved = (res as { cash_moved?: boolean }).cash_moved;
        const before = Number((res as { cash_before?: number }).cash_before);
        const after = Number((res as { cash_after?: number }).cash_after);
        const cashMsg =
          Number.isFinite(before) && Number.isFinite(after)
            ? ` · cash $${before.toFixed(2)} → $${after.toFixed(2)}`
            : " · fake cash updated";
        if (status === "Filled" || status === "PartiallyFilled" || cashMoved) {
          toast.success(
            status === "PartiallyFilled"
              ? `Paper partial ${filled}/${size}${cashMsg}`
              : `Paper filled ${filled || Number(size)} shares${cashMsg}`,
          );
        } else if (hint) {
          toast.message("Paper order resting (no cash yet)", { description: hint });
        } else {
          toast.message("Paper limit Open — cash only when it fills against the live book", {
            description: "Raise BUY price to best ask (auto-filled for you) to trade now.",
          });
        }
      } else {
        toast.success("Order placed on Polymarket CLOB");
      }
      invalidateTradingSurfaces(qc);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancelOneMut = useMutation({
    mutationFn: (id: string) => cancelOrder({ data: { order_id: id } }),
    onSuccess: () => {
      toast.success("Order cancelled");
      invalidateTradingSurfaces(qc);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancelMut = useMutation({
    // Cancel only wallets in the current header mode (Live cancel ≠ paper orders)
    mutationFn: async () => {
      if (walletId) {
        return cancelAll({ data: { walletId } });
      }
      let cancelled = 0;
      for (const w of modeWallets) {
        const r = await cancelAll({ data: { walletId: w.id } });
        cancelled += Number(r?.cancelled ?? 0);
      }
      return { ok: true, cancelled };
    },
    onSuccess: (r: any) => {
      toast.success(
        `Cancelled ${r?.cancelled ?? 0} ${isPaper ? "paper" : "live"} orders`,
      );
      invalidateTradingSurfaces(qc);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const stopMut = useMutation({
    mutationFn: () => stop(),
    onSuccess: (r: any) => {
      toast.success(`Emergency stop — ${r?.cancelled ?? 0} orders cancelled`);
      invalidateTradingSurfaces(qc);
      void qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const tokenId =
    outcome === "YES"
      ? (selectedMarket?.clob_token_id_yes ?? "")
      : (selectedMarket?.clob_token_id_no ?? "");
  const fallbackMid = selectedMarket ? Number(selectedMarket.midpoint) : 0.5;
  const bookQ = useQuery({
    queryKey: ["orderbook", tokenId],
    queryFn: () => getOrderBook({ data: { token_id: tokenId, fallback_mid: fallbackMid } }),
    enabled: !!tokenId,
    refetchInterval: 4000,
    refetchIntervalInBackground: false,
    staleTime: 2_000,
    placeholderData: (prev) => prev,
  });
  const live = useOrderBookLive(tokenId || null);
  const book = bookQ.data ?? {
    bids: [],
    asks: [],
    midpoint: fallbackMid,
    spread: 0,
    ts: 0,
    error: null,
    source: "none" as const,
  };
  const mid = book.midpoint || fallbackMid;
  const spread =
    book.spread > 0
      ? book.spread
      : book.bids[0] && book.asks[0]
        ? book.asks[0].price - book.bids[0].price
        : Number(selectedMarket?.spread ?? 0);
  const maxSize = Math.max(1, ...book.bids.map((b) => b.size), ...book.asks.map((a) => a.size));

  // Paper-friendly: auto-set limit to live best ask (BUY) / best bid (SELL)
  // so a normal click fills against real book and deducts fake cash.
  // User can still edit price; after edit we stop overwriting until market/side changes.
  useEffect(() => {
    if (priceTouchedRef.current) return;
    if (side === "BUY" && book.asks[0]?.price > 0) {
      setPrice(book.asks[0].price.toFixed(4));
    } else if (side === "SELL" && book.bids[0]?.price > 0) {
      setPrice(book.bids[0].price.toFixed(4));
    } else if (mid > 0) {
      setPrice(mid.toFixed(4));
    }
  }, [side, outcome, marketId, book.asks[0]?.price, book.bids[0]?.price, mid]);
  const BOOK_LEVELS = 10;
  /** Ticket tab book shows a deeper list for manual booking. */
  const TICKET_BOOK_LEVELS = 13;
  const depthData = useMemo(() => {
    const bids = book.bids.slice(0, BOOK_LEVELS).slice().reverse();
    const asks = book.asks.slice(0, BOOK_LEVELS);
    return [
      ...bids.map((row, i) => ({ i, bid: row.size, ask: 0 })),
      ...asks.map((row, i) => ({ i: bids.length + i, bid: 0, ask: row.size })),
    ];
  }, [book.bids, book.asks]);

  const canSubmit =
    !!marketId && !!walletId && Number(price) > 0 && Number(size) > 0 && !placeMut.isPending;
  const feedLive = live.connected && !book.error && book.source !== "synthetic";
  const bookLoading = bookQ.isLoading && !bookQ.data;

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      {/* Top command card */}
      <section
        className={cn(
          engineCard,
          "p-3 sm:p-5 relative",
          !isPaper && "border-warning/40 shadow-warning/10 ring-1 ring-warning/15",
        )}
      >
        {!isPaper && (
          <div className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-warning/80 to-transparent" />
        )}
        <div className="flex flex-col gap-3 sm:gap-4 lg:flex-row lg:items-center lg:justify-between lg:gap-6">
          {/* Title block */}
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <span
              className={cn(
                "grid h-10 w-10 sm:h-12 sm:w-12 shrink-0 place-items-center rounded-xl sm:rounded-2xl ring-1",
                engineRunning
                  ? "bg-success/12 text-success ring-success/30"
                  : isPaper
                    ? "bg-primary/12 text-primary ring-primary/25"
                    : "bg-warning/15 text-warning ring-warning/35",
              )}
            >
              <Activity className={cn("h-5 w-5", engineRunning && "animate-pulse")} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <h1 className="text-base sm:text-xl font-semibold font-display tracking-tight">
                  Live Engine
                </h1>
                <span
                  className={cn(
                    "inline-flex h-6 items-center rounded-full px-2.5 text-[10px] font-bold uppercase tracking-wider ring-1",
                    engineRunning
                      ? "bg-success/12 text-success ring-success/30"
                      : "bg-muted/50 text-muted-foreground ring-border/50",
                  )}
                >
                  {engineRunning ? "Running" : "Stopped"}
                </span>
                <ModeBadge mode={mode} showHeader />
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {isPaper
                  ? "Paper ticket · fake cash · real book"
                  : "Live ticket · real CLOB · key wallet · yellow = live"}
              </p>
            </div>
          </div>

          {/* Actions — full width on mobile */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3 w-full lg:w-auto">
            <button
              type="button"
              onClick={() => cancelMut.mutate()}
              disabled={cancelMut.isPending}
              title="Cancel open orders for this mode"
              aria-label="Cancel orders"
              className="inline-flex h-10 sm:h-11 flex-1 sm:flex-none min-w-[5.5rem] items-center justify-center gap-1.5 sm:gap-2 rounded-xl sm:rounded-2xl border border-warning/30 bg-warning/10 px-3 sm:px-4 text-[11px] sm:text-xs font-semibold text-warning shadow-sm transition-colors hover:bg-warning/18 disabled:opacity-50"
            >
              <Square className="h-3.5 w-3.5" />
              {cancelMut.isPending ? "…" : "Cancel"}
            </button>

            <button
              type="button"
              onClick={() => {
                if (
                  typeof window !== "undefined" &&
                  !window.confirm("Kill switch: pause engines and cancel open orders?")
                ) {
                  return;
                }
                stopMut.mutate();
              }}
              disabled={stopMut.isPending}
              title="Emergency stop — engines off + cancel orders"
              aria-label="Kill switch"
              className="inline-flex h-10 sm:h-11 flex-1 sm:flex-none min-w-[5rem] items-center justify-center gap-1.5 sm:gap-2 rounded-xl sm:rounded-2xl border border-destructive/30 bg-destructive/10 px-3 sm:px-4 text-[11px] sm:text-xs font-bold uppercase tracking-wide text-destructive shadow-sm transition-colors hover:bg-destructive/18 disabled:opacity-50"
            >
              <Octagon className="h-3.5 w-3.5" />
              {stopMut.isPending ? "…" : "Kill"}
            </button>
          </div>
        </div>

        {/* Edge · Liquidity balance card */}
        <div className="mt-3 sm:mt-4">
          <Link
            to="/wallets"
            preload="intent"
            className={cn(
              "group relative flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4 overflow-hidden rounded-2xl border p-3.5 sm:p-4 shadow-sm transition-all",
              "hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              isPaper
                ? "border-primary/35 bg-gradient-to-br from-primary/[0.12] via-card/95 to-card/90 ring-1 ring-primary/15 hover:border-primary/50"
                : "border-warning/40 bg-gradient-to-br from-warning/[0.14] via-card/95 to-card/90 ring-1 ring-warning/20 hover:border-warning/55 shadow-warning/10",
            )}
          >
            <div
              className={cn(
                "pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent to-transparent",
                isPaper ? "via-primary/60" : "via-warning/70",
              )}
            />
            <div
              className={cn(
                "pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full blur-3xl opacity-50",
                isPaper ? "bg-primary/25" : "bg-warning/25",
              )}
            />

            <div className="relative flex items-center gap-3 min-w-0 flex-1">
              <span
                className={cn(
                  "grid h-12 w-12 sm:h-14 sm:w-14 shrink-0 place-items-center rounded-2xl shadow-md ring-1",
                  isPaper
                    ? "bg-primary text-primary-foreground ring-primary/40 shadow-primary/30"
                    : "bg-warning text-warning-foreground ring-warning/40 shadow-warning/30",
                )}
              >
                <CustomWalletIconImg className="h-6 w-6 sm:h-7 sm:w-7" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      "text-[10px] font-bold uppercase tracking-[0.14em] font-display",
                      isPaper ? "text-primary" : "text-warning",
                    )}
                  >
                    Liquidity
                  </span>
                  <span
                    className={cn(
                      "inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ring-1",
                      isPaper
                        ? "bg-primary/15 text-primary ring-primary/30"
                        : "bg-warning/15 text-warning ring-warning/35",
                    )}
                  >
                    {isPaper ? "Paper" : "Live"}
                  </span>
                  {selectedWallet?.status && (
                    <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                      · {selectedWallet.status}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-sm sm:text-base font-semibold font-display tracking-tight truncate">
                  {selectedWallet?.label ?? (isPaper ? "No paper wallet" : "No live wallet")}
                </div>
                {selectedWallet?.address ? (
                  <div className="mt-0.5 text-[11px] font-mono text-muted-foreground truncate">
                    {shortAddr(selectedWallet.address)}
                  </div>
                ) : (
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    Open Wallets to add one
                  </div>
                )}
              </div>
            </div>

            <div className="relative flex items-end sm:items-center justify-between sm:justify-end gap-3 sm:gap-4 sm:pl-2 border-t sm:border-t-0 border-border/30 pt-3 sm:pt-0">
              <div className="text-left sm:text-right min-w-0">
                <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
                  Available
                </div>
                <div
                  className={cn(
                    "mt-0.5 text-xl sm:text-2xl font-bold font-num tabular-nums tracking-tight leading-none",
                    isPaper ? "text-primary" : "text-warning",
                  )}
                >
                  $
                  {walletBalance.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </div>
                <div className="mt-1 text-[10px] text-muted-foreground font-medium">
                  pUSD · ticket balance
                </div>
              </div>
              <span
                className={cn(
                  "grid h-9 w-9 shrink-0 place-items-center rounded-xl border transition-colors",
                  isPaper
                    ? "border-primary/25 bg-primary/10 text-primary group-hover:bg-primary/20"
                    : "border-warning/30 bg-warning/10 text-warning group-hover:bg-warning/20",
                )}
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </span>
            </div>
          </Link>
        </div>
      </section>

      <Tabs defaultValue="live" className="space-y-4">
        {/* Choose section — large card menu (not small pills) */}
        <TabsList
          className={cn(
            "grid w-full grid-cols-3 gap-1.5 sm:gap-3 h-auto p-0 bg-transparent border-0",
            "rounded-none",
          )}
        >
          <TabsTrigger
            value="live"
            className={cn(
              "group h-auto min-h-[3.25rem] sm:min-h-[4.5rem] w-full whitespace-normal justify-center sm:justify-start gap-1.5 sm:gap-3 rounded-xl sm:rounded-2xl border border-border/50 bg-card/80 p-2 sm:p-4 text-left shadow-sm",
              "transition-all hover:bg-card hover:border-border",
              "data-[state=active]:border-warning/40 data-[state=active]:bg-warning/10 data-[state=active]:shadow-md data-[state=active]:text-foreground",
              "data-[state=inactive]:text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "grid h-8 w-8 sm:h-11 sm:w-11 shrink-0 place-items-center rounded-lg sm:rounded-xl ring-1 transition-colors",
                "bg-muted/40 text-muted-foreground ring-border/40",
                "group-data-[state=active]:bg-warning/15 group-data-[state=active]:text-warning group-data-[state=active]:ring-warning/30",
              )}
            >
              <Eye className="h-4 w-4 sm:h-5 sm:w-5" />
            </span>
            <span className="min-w-0 flex flex-col items-center sm:items-start gap-0.5">
              <span className="text-[11px] sm:text-sm font-semibold font-display text-foreground">Watching</span>
              <span className="hidden sm:block text-[11px] font-normal text-muted-foreground leading-snug">
                Live book · mid · depth
              </span>
            </span>
          </TabsTrigger>

          <TabsTrigger
            value="manual"
            className={cn(
              "group h-auto min-h-[3.25rem] sm:min-h-[4.5rem] w-full whitespace-normal justify-center sm:justify-start gap-1.5 sm:gap-3 rounded-xl sm:rounded-2xl border border-border/50 bg-card/80 p-2 sm:p-4 text-left shadow-sm",
              "transition-all hover:bg-card hover:border-border",
              "data-[state=active]:border-success/40 data-[state=active]:bg-success/10 data-[state=active]:shadow-md data-[state=active]:text-foreground",
              "data-[state=inactive]:text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "grid h-8 w-8 sm:h-11 sm:w-11 shrink-0 place-items-center rounded-lg sm:rounded-xl ring-1 transition-colors",
                "bg-muted/40 text-muted-foreground ring-border/40",
                "group-data-[state=active]:bg-success/15 group-data-[state=active]:text-success group-data-[state=active]:ring-success/30",
              )}
            >
              <Send className="h-4 w-4 sm:h-5 sm:w-5" />
            </span>
            <span className="min-w-0 flex flex-col items-center sm:items-start gap-0.5">
              <span className="text-[11px] sm:text-sm font-semibold font-display text-foreground">Ticket</span>
              <span className="hidden sm:block text-[11px] font-normal text-muted-foreground leading-snug">
                {isPaper ? "Paper limit · real book" : "Live CLOB · real money"}
              </span>
            </span>
          </TabsTrigger>

          <TabsTrigger
            value="orders"
            className={cn(
              "group h-auto min-h-[3.25rem] sm:min-h-[4.5rem] w-full whitespace-normal justify-center sm:justify-start gap-1.5 sm:gap-3 rounded-xl sm:rounded-2xl border border-border/50 bg-card/80 p-2 sm:p-4 text-left shadow-sm",
              "transition-all hover:bg-card hover:border-border",
              "data-[state=active]:border-primary/40 data-[state=active]:bg-primary/10 data-[state=active]:shadow-md data-[state=active]:text-foreground",
              "data-[state=inactive]:text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "grid h-8 w-8 sm:h-11 sm:w-11 shrink-0 place-items-center rounded-lg sm:rounded-xl ring-1 transition-colors",
                "bg-muted/40 text-muted-foreground ring-border/40",
                "group-data-[state=active]:bg-primary/15 group-data-[state=active]:text-primary group-data-[state=active]:ring-primary/30",
              )}
            >
              <ListOrdered className="h-4 w-4 sm:h-5 sm:w-5" />
            </span>
            <span className="min-w-0 flex flex-col items-center sm:items-start gap-0.5">
              <span className="text-[11px] sm:text-sm font-semibold font-display text-foreground">Orders</span>
              <span className="hidden sm:block text-[11px] font-normal text-muted-foreground leading-snug">
                {isPaper ? "Paper orders only" : "Live CLOB orders only"}
              </span>
            </span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="live" className="space-y-3 sm:space-y-4 mt-0">
          {/* Watching card */}
          <section className={engineCard}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/40 px-4 py-3.5 sm:px-5">
              <div className="flex items-center gap-3 min-w-0">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-warning/12 text-warning ring-1 ring-warning/25">
                  <Eye className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold font-display tracking-tight">
                      Watching
                    </h2>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ring-1",
                        feedLive
                          ? "bg-success/12 text-success ring-success/25"
                          : book.source === "synthetic"
                            ? "bg-warning/12 text-warning ring-warning/25"
                            : book.error
                              ? "bg-destructive/12 text-destructive ring-destructive/25"
                              : "bg-muted/40 text-muted-foreground ring-border/40",
                      )}
                    >
                      <Radio className={cn("h-2.5 w-2.5", feedLive && "animate-pulse")} />
                      {feedLive
                        ? "Live"
                        : book.source === "synthetic"
                          ? "Simulated"
                          : book.error
                            ? "Error"
                            : "Polling"}
                    </span>
                    {(bookQ.isFetching || bookLoading) && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground line-clamp-1">
                    {selectedMarket?.name ?? "Select a market to watch the book"}
                  </p>
                </div>
              </div>

              {/* KPI tiles with breathing room */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 w-full sm:w-auto">
                <WatchStat label="Mid" value={`$${mid.toFixed(3)}`} accent="warning" />
                <WatchStat
                  label="Spread"
                  value={spread > 0 ? spread.toFixed(3) : "—"}
                />
                <WatchStat
                  label="Bid"
                  value={book.bids[0] ? `$${book.bids[0].price.toFixed(3)}` : "—"}
                  accent="bid"
                />
                <WatchStat
                  label="Ask"
                  value={book.asks[0] ? `$${book.asks[0].price.toFixed(3)}` : "—"}
                  accent="ask"
                />
              </div>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {/* Market + YES/NO with nice spacing */}
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <div className="min-w-0 space-y-1.5">
                  <Label className={engineLabel}>Market</Label>
                  <Select value={marketId} onValueChange={setMarketId}>
                    <SelectTrigger className="h-11 rounded-xl border-border/50 bg-background/45 font-display">
                      <SelectValue placeholder="Select market…" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl max-h-80">
                      {(markets.data ?? []).map((m) => (
                        <SelectItem key={m.id} value={m.id} className="py-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm truncate">{m.name}</span>
                            <span className="ml-auto shrink-0 text-[10px] font-num text-muted-foreground">
                              ${Number(m.midpoint ?? 0).toFixed(2)}
                            </span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className={engineLabel}>Outcome</Label>
                  <div className="flex h-11 items-stretch gap-2">
                    {(["YES", "NO"] as const).map((o) => {
                      const active = outcome === o;
                      const disabled =
                        o === "YES"
                          ? !selectedMarket?.clob_token_id_yes
                          : !selectedMarket?.clob_token_id_no;
                      return (
                        <button
                          key={o}
                          type="button"
                          disabled={disabled}
                          onClick={() => setOutcome(o)}
                          className={cn(
                            "h-11 min-w-[5.25rem] flex-1 sm:flex-none rounded-xl px-5 text-xs font-bold uppercase tracking-wider font-display transition-colors disabled:opacity-40 border",
                            active
                              ? o === "YES"
                                ? "bg-success/18 text-success border-success/35 shadow-sm"
                                : "bg-destructive/18 text-destructive border-destructive/35 shadow-sm"
                              : "border-border/50 bg-background/40 text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                          )}
                        >
                          {o}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {book.source === "synthetic" && (
                <div className="flex items-start gap-2.5 rounded-xl border border-warning/25 bg-warning/8 px-3.5 py-2.5 text-[11px] text-warning/90">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>
                    Simulated book (CLOB geo-blocked). Paper fills OK · live needs real venue.
                  </span>
                </div>
              )}
              {book.error && (
                <div className="rounded-xl border border-destructive/25 bg-destructive/8 px-3.5 py-2.5 text-[11px] text-destructive">
                  Book: {book.error}
                </div>
              )}

              {bookLoading ? (
                <div className="flex h-40 items-center justify-center gap-2 rounded-2xl border border-dashed border-border/45 bg-background/20 text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading book…
                </div>
              ) : book.bids.length === 0 && book.asks.length === 0 ? (
                <div className="flex h-40 items-center justify-center rounded-2xl border border-dashed border-border/45 bg-background/20 px-4 text-center text-xs text-muted-foreground">
                  No depth — pick a market with a CLOB token
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <BookSide rows={book.bids.slice(0, BOOK_LEVELS)} side="bid" maxSize={maxSize} />
                  <BookSide rows={book.asks.slice(0, BOOK_LEVELS)} side="ask" maxSize={maxSize} />
                </div>
              )}

              <div className="flex justify-between pt-0.5 text-[10px] text-muted-foreground font-num tabular-nums">
                <span>
                  {book.bids.length} bids · {book.asks.length} asks
                </span>
                <span>{book.ts ? new Date(book.ts).toLocaleTimeString() : ""}</span>
              </div>
            </div>
          </section>

          {/* Depth + real bot activity */}
          <div className="grid gap-3 lg:grid-cols-5 items-stretch">
            <section className={cn(engineCard, "lg:col-span-2", engineCardPad)}>
              <div className="flex items-center justify-between gap-2 mb-2">
                <h3 className="text-sm font-semibold font-display">Depth</h3>
                <div className="flex gap-3 text-[11px] font-num tabular-nums">
                  <span className="text-bid">Bid {book.bids[0]?.price?.toFixed(3) ?? "—"}</span>
                  <span className="text-ask">Ask {book.asks[0]?.price?.toFixed(3) ?? "—"}</span>
                </div>
              </div>
              <div className="h-44 sm:h-52">
                <ResponsiveContainer>
                  <BarChart data={depthData} margin={{ left: -20, right: 4, top: 4, bottom: 0 }}>
                    <YAxis
                      tick={{ fill: "oklch(0.7 0.02 260)", fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                      width={36}
                    />
                    <Bar dataKey="bid" fill="var(--bid)" opacity={0.9} radius={[2, 2, 0, 0]} />
                    <Bar dataKey="ask" fill="var(--ask)" opacity={0.9} radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
            <div className="lg:col-span-3 min-h-[22rem] flex flex-col">
              <BotActivityPanel
                limit={28}
                className="h-full min-h-[22rem]"
                mode={mode}
                walletId={walletId || null}
              />
            </div>
          </div>

          <DeltaNeutralQuotesPanel
            marketId={marketId || null}
            midpoint={mid}
            bestBid={book.bids[0]?.price}
            bestAsk={book.asks[0]?.price}
            mode={mode}
          />
        </TabsContent>

        <TabsContent value="manual" className="space-y-3 mt-0">
          <div className="grid gap-3 lg:grid-cols-2 items-start">
            {/* Ticket card */}
            <section className={engineCard}>
              <div className="flex items-center justify-between gap-2 border-b border-border/40 px-3.5 py-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-success/12 text-success ring-1 ring-success/25">
                    <Send className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold font-display">Ticket</h2>
                    <p className="text-[11px] text-muted-foreground mt-0.5">Manual limit order</p>
                  </div>
                </div>
                <span className="rounded-md bg-muted/50 text-muted-foreground px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide">
                  Manual
                </span>
              </div>

              <div className={cn(engineCardPad, "space-y-2.5")}>
                {wallets.isError ? (
                  <p className="text-sm text-destructive py-8 text-center leading-relaxed px-2">
                    Could not load wallets: {(wallets.error as Error)?.message ?? "unknown error"}
                  </p>
                ) : wallets.isLoading && modeWallets.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">
                    <Loader2 className="inline h-4 w-4 animate-spin mr-1.5" />
                    Loading wallets…
                  </p>
                ) : modeWallets.length === 0 ? (
                  <div className="text-sm text-muted-foreground py-8 text-center leading-relaxed px-2 space-y-2">
                    {isPaper ? (
                      <p>No paper wallet — open Wallets or switch to Paper after seeding.</p>
                    ) : (
                      <>
                        <p>
                          No <strong className="text-foreground">live</strong> wallet with status
                          active. Paper wallets are hidden in Live mode.
                        </p>
                        <p className="text-xs">
                          Import a key on{" "}
                          <Link to="/wallets" className="font-semibold text-primary hover:underline">
                            Wallets
                          </Link>
                          , then use <strong className="text-foreground">CLOB setup</strong> for
                          deposit funder + sig type 3.
                        </p>
                      </>
                    )}
                  </div>
                ) : markets.data?.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-8 text-center">No markets available.</p>
                ) : (
                  <>
                    <div className="space-y-1">
                      <Label className={engineLabel}>Market</Label>
                      <Select value={marketId} onValueChange={setMarketId}>
                        <SelectTrigger className={engineField}>
                          <SelectValue placeholder="Select market" />
                        </SelectTrigger>
                        <SelectContent className="rounded-xl max-h-72">
                          {(markets.data ?? []).map((m) => (
                            <SelectItem key={m.id} value={m.id} className="py-2">
                              <span className="text-sm truncate">{m.name}</span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <Label className={engineLabel}>
                        Wallet · {isPaper ? "Paper only" : "Live only"}
                      </Label>
                      <Select value={walletId} onValueChange={setWalletId}>
                        <SelectTrigger className={cn(engineField, "gap-2")}>
                          <CustomWalletIcon
                            className={cn(
                              "h-4 w-4 shrink-0",
                              isPaper ? "text-primary" : "text-warning",
                            )}
                          />
                          <SelectValue placeholder="Select wallet" />
                        </SelectTrigger>
                        <SelectContent className="rounded-xl">
                          {modeWallets.map((w) => (
                            <SelectItem key={w.id} value={w.id} className="py-2">
                              <div className="flex items-center gap-2 w-full min-w-0">
                                <CustomWalletIcon
                                  className={cn(
                                    "h-3.5 w-3.5 shrink-0",
                                    w.paper_mode ? "text-primary" : "text-warning",
                                  )}
                                />
                                <span className="text-sm truncate">{w.label}</span>
                                <span className="ml-auto font-num text-[11px] text-muted-foreground tabular-nums">
                                  ${Number((w as { balance_usdc?: number }).balance_usdc ?? 0).toFixed(0)}
                                  {w.paper_mode ? " · P" : " · L"}
                                </span>
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <Label className={engineLabel}>Outcome</Label>
                        <div className={engineSeg}>
                          <button
                            type="button"
                            onClick={() => setOutcome("YES")}
                            disabled={!selectedMarket?.clob_token_id_yes}
                            className={cn(
                              engineSegBtn,
                              outcome === "YES"
                                ? "bg-success/20 text-success ring-1 ring-success/35"
                                : "text-muted-foreground hover:bg-muted/40",
                            )}
                          >
                            YES
                          </button>
                          <button
                            type="button"
                            onClick={() => setOutcome("NO")}
                            disabled={!selectedMarket?.clob_token_id_no}
                            className={cn(
                              engineSegBtn,
                              outcome === "NO"
                                ? "bg-destructive/20 text-destructive ring-1 ring-destructive/35"
                                : "text-muted-foreground hover:bg-muted/40",
                            )}
                          >
                            NO
                          </button>
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Label className={engineLabel}>Side</Label>
                        <div className={engineSeg}>
                          <button
                            type="button"
                            onClick={() => setSide("BUY")}
                            className={cn(
                              engineSegBtn,
                              side === "BUY"
                                ? "bg-success/20 text-success ring-1 ring-success/35"
                                : "text-muted-foreground hover:bg-muted/40",
                            )}
                          >
                            BUY
                          </button>
                          <button
                            type="button"
                            onClick={() => setSide("SELL")}
                            className={cn(
                              engineSegBtn,
                              side === "SELL"
                                ? "bg-destructive/20 text-destructive ring-1 ring-destructive/35"
                                : "text-muted-foreground hover:bg-muted/40",
                            )}
                          >
                            SELL
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <Label htmlFor="price" className={engineLabel}>
                          Price
                        </Label>
                        <Input
                          id="price"
                          type="number"
                          min="0.0001"
                          max="0.9999"
                          step="0.0001"
                          value={price}
                          onChange={(e) => {
                            priceTouchedRef.current = true;
                            setPrice(e.target.value);
                          }}
                          className="h-10 font-num rounded-xl border-border/50 bg-background/40"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="size" className={engineLabel}>
                          Size
                        </Label>
                        <Input
                          id="size"
                          type="number"
                          min="0"
                          step="1"
                          value={size}
                          onChange={(e) => setSize(e.target.value)}
                          className="h-10 font-num rounded-xl border-border/50 bg-background/40"
                        />
                      </div>
                    </div>

                    <div className="flex h-9 items-center justify-between rounded-xl bg-muted/30 px-3 text-xs">
                      <span className="text-muted-foreground">Notional</span>
                      <span className="font-num font-semibold tabular-nums">
                        ${(Number(price) * Number(size) || 0).toFixed(2)}
                      </span>
                    </div>

                    {isPaperWallet && (
                      <p className="text-[10px] text-muted-foreground leading-relaxed rounded-lg border border-primary/25 bg-primary/5 px-2.5 py-2">
                        <strong className="text-foreground">Paper = real prices, fake cash.</strong>{" "}
                        Price auto-sets to live best {side === "BUY" ? "ask" : "bid"} so BUY usually{" "}
                        <strong className="text-foreground">fills and deducts</strong> wallet
                        balance. Book = public Polymarket (not your order). Your ticket shows under{" "}
                        <strong className="text-foreground">Orders</strong>.
                        {book.asks[0] && side === "BUY" && (
                          <>
                            {" "}
                            Best ask{" "}
                            <span className="font-num text-ask font-semibold">
                              ${book.asks[0].price.toFixed(3)}
                            </span>
                            {Number(price) + 1e-9 < book.asks[0].price
                              ? " — price below ask = Open, cash not spent yet."
                              : " — price crosses ask = fill + cash down."}
                          </>
                        )}
                      </p>
                    )}

                    <Button
                      onClick={() => placeMut.mutate()}
                      disabled={!canSubmit}
                      className={cn(
                        "w-full h-11 gap-2 rounded-xl text-sm font-bold font-display",
                        side === "BUY"
                          ? "bg-success text-success-foreground hover:bg-success/90"
                          : "bg-destructive text-destructive-foreground hover:bg-destructive/90",
                      )}
                    >
                      <Send className="h-4 w-4" />
                      {placeMut.isPending
                        ? "Submitting…"
                        : `${side} ${outcome} · $${(Number(price) * Number(size) || 0).toFixed(2)}`}
                    </Button>
                  </>
                )}
              </div>
            </section>

            {/* Book beside ticket — 13 levels each side */}
            <section className={engineCard}>
              <div className="flex items-center justify-between gap-2 border-b border-border/40 px-3.5 py-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-muted/45 text-muted-foreground ring-1 ring-border/40">
                    <BookOpen className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold font-display">Book</h2>
                    <p className="text-[11px] text-muted-foreground mt-0.5 font-num tabular-nums">
                      Polymarket public · mid ${mid.toFixed(3)} · spd{" "}
                      {spread > 0 ? spread.toFixed(3) : "—"}
                    </p>
                  </div>
                </div>
                <div className="flex gap-3 text-xs font-num tabular-nums">
                  <span className="text-bid font-semibold">
                    {book.bids[0] ? `$${book.bids[0].price.toFixed(3)}` : "—"}
                  </span>
                  <span className="text-ask font-semibold">
                    {book.asks[0] ? `$${book.asks[0].price.toFixed(3)}` : "—"}
                  </span>
                </div>
              </div>
              <div className={engineCardPad}>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <BookSide
                    rows={book.bids.slice(0, TICKET_BOOK_LEVELS)}
                    side="bid"
                    maxSize={maxSize}
                    maxLevels={TICKET_BOOK_LEVELS}
                  />
                  <BookSide
                    rows={book.asks.slice(0, TICKET_BOOK_LEVELS)}
                    side="ask"
                    maxSize={maxSize}
                    maxLevels={TICKET_BOOK_LEVELS}
                  />
                </div>
              </div>
            </section>
          </div>
        </TabsContent>

        <TabsContent value="orders" className="space-y-3 mt-0">
          <OrdersDesk
            resting={restingOrders}
            recent={recentOrders}
            loading={orders.isLoading && !orders.data}
            cancelPending={cancelOneMut.isPending}
            onCancel={(id) => cancelOneMut.mutate(id)}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function shortAddr(addr?: string | null) {
  if (!addr) return "—";
  if (addr.length < 12) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function WatchStat({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: "warning" | "bid" | "ask";
}) {
  return (
    <div className="min-w-[4.75rem] rounded-xl border border-border/45 bg-background/45 px-2.5 py-2 text-right shadow-sm">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display leading-none">
        {label}
      </div>
      <div
        className={cn(
          "mt-1.5 text-sm font-num font-semibold leading-none tabular-nums",
          accent === "warning" && "text-warning",
          accent === "bid" && "text-bid",
          accent === "ask" && "text-ask",
          !accent && "text-foreground",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function OrdersDesk({
  resting,
  recent,
  loading,
  cancelPending,
  onCancel,
}: {
  resting: any[];
  recent: any[];
  loading?: boolean;
  cancelPending?: boolean;
  onCancel?: (id: string) => void;
}) {
  const total = resting.length + recent.length;

  return (
    <section className={engineCard}>
      <div className="flex items-center justify-between gap-2 border-b border-border/40 px-3.5 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
            <ListOrdered className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold font-display">Orders</h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">Open limits & recent fills</p>
          </div>
        </div>
        <p className="text-xs text-muted-foreground font-num tabular-nums shrink-0">
          <span className="text-primary font-semibold">{resting.length}</span> open
          <span className="mx-1.5 text-border">·</span>
          <span className="text-foreground font-semibold">{recent.length}</span> recent
        </p>
      </div>

      <div className={cn(engineCardPad, "space-y-4")}>
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : total === 0 ? (
          <div className="rounded-xl border border-dashed border-border/45 px-4 py-8 text-center">
            <p className="text-sm font-medium">No orders yet</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Place one from the <span className="text-foreground font-medium">Ticket</span> tab.
            </p>
          </div>
        ) : (
          <>
            <OrderList
              title="Open"
              count={resting.length}
              empty="No open orders"
            >
              {resting.map((o) => (
                <OrderRow
                  key={o.id}
                  order={o}
                  canCancel
                  cancelPending={cancelPending}
                  onCancel={onCancel}
                />
              ))}
            </OrderList>
            <OrderList title="Recent" count={recent.length} empty="No recent fills">
              {recent.map((o) => (
                <OrderRow key={o.id} order={o} />
              ))}
            </OrderList>
          </>
        )}
      </div>
    </section>
  );
}

function OrderList({
  title,
  count,
  empty,
  children,
}: {
  title: string;
  count: number;
  empty: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between px-0.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
          {title}
        </h3>
        <span className="text-[11px] font-num tabular-nums text-muted-foreground">{count}</span>
      </div>
      {count === 0 ? (
        <p className="rounded-lg border border-dashed border-border/40 px-3 py-4 text-center text-[11px] text-muted-foreground">
          {empty}
        </p>
      ) : (
        <div className="divide-y divide-border/40 rounded-xl border border-border/45 overflow-hidden bg-background/25">
          {children}
        </div>
      )}
    </div>
  );
}

function OrderRow({
  order: o,
  canCancel,
  cancelPending,
  onCancel,
}: {
  order: any;
  canCancel?: boolean;
  cancelPending?: boolean;
  onCancel?: (id: string) => void;
}) {
  const size = Number(o.size) || 0;
  const filled = Number(o.filled ?? 0) || 0;
  const isBuy = String(o.side).toUpperCase() === "BUY";
  const outcome = String(o.outcome ?? "").toUpperCase();
  const isFilled = o.status === "Filled";
  const isCancelled = o.status === "Cancelled";
  const isPartial = o.status === "PartiallyFilled";
  const market = o.markets?.name ?? "—";

  return (
    <div className="flex items-center gap-2 sm:gap-3 px-3 py-2.5 hover:bg-muted/20 transition-colors">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium" title={market}>
          {market}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-num tabular-nums text-muted-foreground">
          <span className={cn("font-bold uppercase", isBuy ? "text-success" : "text-destructive")}>
            {o.side}
          </span>
          {outcome ? (
            <span
              className={cn(
                "font-bold uppercase",
                outcome === "YES" ? "text-success" : outcome === "NO" ? "text-destructive" : "",
              )}
            >
              {outcome}
            </span>
          ) : null}
          <span>${Number(o.price).toFixed(3)}</span>
          <span>×{size.toLocaleString(undefined, { maximumFractionDigits: 1 })}</span>
          {filled > 0 && filled < size ? <span>filled {filled}</span> : null}
          {o.paper ? <span className="text-primary">Paper</span> : <span className="text-warning">Live</span>}
        </div>
      </div>

      <span
        className={cn(
          "shrink-0 rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase",
          isFilled && "bg-success/12 text-success",
          isCancelled && "bg-muted text-muted-foreground",
          isPartial && "bg-warning/12 text-warning",
          !isFilled && !isCancelled && !isPartial && "bg-primary/10 text-primary",
        )}
      >
        {isPartial ? "Partial" : o.status}
      </span>

      {canCancel ? (
        <button
          type="button"
          disabled={cancelPending}
          onClick={() => onCancel?.(o.id)}
          className="shrink-0 grid h-7 w-7 place-items-center rounded-lg text-destructive hover:bg-destructive/10 disabled:opacity-50"
          title="Cancel"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function BookSide({
  rows,
  side,
  maxSize,
  maxLevels = 10,
}: {
  rows: { price: number; size: number }[];
  side: "bid" | "ask";
  maxSize: number;
  /** How many levels this pane is sized for (Ticket uses 13). */
  maxLevels?: number;
}) {
  const color = side === "bid" ? "var(--bid)" : "var(--ask)";
  const label = side === "bid" ? "Bids" : "Asks";
  let running = 0;
  // ~28px per row + header; 13 levels need more room
  const listMaxH = maxLevels >= 13 ? "max-h-[24rem]" : "max-h-72";
  const minH = maxLevels >= 13 ? "min-h-[20rem]" : "min-h-[14rem]";
  return (
    <div
      className={cn(
        "rounded-xl border border-border/45 bg-background/25 overflow-hidden min-w-0 flex flex-col",
        minH,
      )}
    >
      <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-border/35 shrink-0">
        <span
          className="text-[10px] uppercase tracking-wider font-bold font-display"
          style={{ color }}
        >
          {label}
        </span>
        <span className="text-[10px] text-muted-foreground font-num">
          {rows.length}/{maxLevels}
        </span>
      </div>
      <div className="grid grid-cols-3 text-[9px] uppercase tracking-wider text-muted-foreground font-display px-2.5 pt-1.5 pb-1 gap-1 shrink-0">
        <span>Price</span>
        <span className="text-right">Size</span>
        <span className="text-right">Total</span>
      </div>
      <div className={cn("flex-1 space-y-px px-1 pb-1.5 overflow-auto", listMaxH)}>
        {rows.length === 0 ? (
          <div className="px-2 py-6 text-center text-[11px] text-muted-foreground italic">
            Empty
          </div>
        ) : (
          rows.map((r, i) => {
            running += r.size;
            const pct = Math.min(100, (r.size / maxSize) * 100);
            return (
              <div
                key={`${side}-${i}-${r.price}`}
                className="relative grid grid-cols-3 gap-1 px-1.5 py-1.5 text-[11px] font-num tabular-nums rounded-md"
              >
                <div
                  className="absolute inset-y-0 right-0 rounded-md pointer-events-none"
                  style={{ width: `${pct}%`, background: color, opacity: 0.14 }}
                />
                <span className="relative font-semibold truncate" style={{ color }}>
                  ${r.price.toFixed(3)}
                </span>
                <span className="relative text-right truncate text-foreground/90">
                  {r.size >= 1000 ? `${(r.size / 1000).toFixed(1)}k` : r.size.toLocaleString()}
                </span>
                <span className="relative text-right truncate text-muted-foreground">
                  {running >= 1000 ? `${(running / 1000).toFixed(1)}k` : running.toLocaleString()}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
