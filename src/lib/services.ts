// =============================================================
// Polymarket Liquidity Suite — Service Layer
// Production-shaped, mocked Polymarket integration. Real CLOB
// clients plug in behind the same interfaces without touching
// the API routes or UI.
// =============================================================
import type { Tables } from "@/integrations/supabase/types";

export type Market = Tables<"markets">;
export type Order = Tables<"orders">;
export type Position = Tables<"positions">;

// =========================================================
// Interfaces — swap mocks for real Polymarket / Redis / Queue
// =========================================================
export interface PolymarketClient {
  getMidpoint(marketId: string): Promise<number>;
  getOrderBook(marketId: string): Promise<OrderBookSnapshot>;
  placeOrder(o: PlaceOrderRequest): Promise<{ orderId: string }>;
  cancelOrder(orderId: string): Promise<{ ok: boolean }>;
  cancelAll(walletAddress: string): Promise<{ cancelled: number }>;
}

export interface CacheClient {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSec?: number): Promise<void>;
  del(key: string): Promise<void>;
}

export interface QueueClient {
  enqueue(queue: string, payload: Record<string, unknown>): Promise<{ jobId: string }>;
}

export interface OrderBookSnapshot {
  bids: { price: number; size: number }[];
  asks: { price: number; size: number }[];
  midpoint: number;
  spread: number;
  ts: number;
}

export interface PlaceOrderRequest {
  walletAddress: string;
  marketId: string;
  side: "buy" | "sell";
  outcome: "YES" | "NO";
  price: number;
  size: number;
  type?: "limit" | "post_only";
}

// =========================================================
// MarketDataService — Layer 1+2
// WebSocket manager (mocked), heartbeat, book cache, midpoint,
// spread, market metadata sync.
// =========================================================
export class MarketDataService {
  private static seed = 7;
  private static heartbeatMs = 5_000;
  private static lastHeartbeat = Date.now();

  static recordHeartbeat() { this.lastHeartbeat = Date.now(); }
  static isAlive(): boolean { return Date.now() - this.lastHeartbeat < this.heartbeatMs * 3; }
  static reconnectBackoff(attempt: number): number {
    return Math.min(30_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
  }

  static getMidpoint(marketId: string): number {
    return 0.4 + ((hash(marketId) % 100) / 100) * 0.4;
  }
  static getSpread(marketId: string): number {
    return 0.008 + (hash(marketId) % 20) / 1000;
  }
  static orderBook(midpoint: number, depth = 12): OrderBookSnapshot {
    const bids = Array.from({ length: depth }, (_, i) => ({
      price: +(midpoint - (i + 1) * 0.002).toFixed(4),
      size: 800 + ((i + this.seed) * 137) % 4200,
    }));
    const asks = Array.from({ length: depth }, (_, i) => ({
      price: +(midpoint + (i + 1) * 0.002).toFixed(4),
      size: 800 + ((i + this.seed) * 211) % 4200,
    }));
    const spread = +(asks[0].price - bids[0].price).toFixed(4);
    return { bids, asks, midpoint, spread, ts: Date.now() };
  }
}

// =========================================================
// StrategyEngine — Layer 3
// Delta-neutral, directional, extreme-odds override
// =========================================================
export type EngineMode = "delta_neutral" | "directional";

export class StrategyEngine {
  static allocation(mode: EngineMode, bias: "YES" | "NO" = "YES"): { yes: number; no: number } {
    if (mode === "delta_neutral") return { yes: 50, no: 50 };
    return bias === "YES" ? { yes: 100, no: 0 } : { yes: 0, no: 100 };
  }
  static shouldOverride(midpoint: number): boolean {
    return midpoint < 0.1 || midpoint > 0.9;
  }
  /** Force delta-neutral when extreme odds detected. */
  static resolveMode(mode: EngineMode, midpoint: number): EngineMode {
    return this.shouldOverride(midpoint) ? "delta_neutral" : mode;
  }
}

// Delta-neutral — maintain 50/50 inventory through rebalancing.
export class DeltaNeutralStrategy {
  static targetQuotes(midpoint: number, halfSpread: number, size: number) {
    return {
      yesBid: { price: +(midpoint - halfSpread).toFixed(4), size },
      yesAsk: { price: +(midpoint + halfSpread).toFixed(4), size },
      noBid:  { price: +(1 - midpoint - halfSpread).toFixed(4), size },
      noAsk:  { price: +(1 - midpoint + halfSpread).toFixed(4), size },
    };
  }
  /** The BUY needed to bring inventory back to delta-neutral (YES qty == NO qty).
   *  Buys the SHORT leg for the FULL imbalance so the pair is fully hedged — a
   *  half-hedge leaves residual directional risk. Returns null when the drift is
   *  below `minDrift` (avoid dust hedges). */
  static rebalanceTrade(
    yesQty: number,
    noQty: number,
    minDrift = 1,
  ): { side: "YES" | "NO"; qty: number } | null {
    const drift = yesQty - noQty;
    if (Math.abs(drift) < minDrift) return null;
    return drift > 0
      ? { side: "NO", qty: +Math.abs(drift).toFixed(2) }
      : { side: "YES", qty: +Math.abs(drift).toFixed(2) };
  }
}

// Directional — 100% one side, with inventory protection.
export class DirectionalStrategy {
  static quotes(midpoint: number, halfSpread: number, size: number, bias: "YES" | "NO") {
    if (bias === "YES") {
      return { bid: { price: +(midpoint - halfSpread).toFixed(4), size },
               ask: { price: +(midpoint + halfSpread).toFixed(4), size } };
    }
    const m = 1 - midpoint;
    return { bid: { price: +(m - halfSpread).toFixed(4), size },
             ask: { price: +(m + halfSpread).toFixed(4), size } };
  }
  /** Fallback to delta-neutral when inventory cap is breached. */
  static shouldFallback(inventoryWeight: number, cap = 0.85): boolean {
    return inventoryWeight > cap || inventoryWeight < 1 - cap;
  }
}

// Extreme-odds override — outside [0.10, 0.90] cancel directional and switch to DN.
export class ExtremeOddsOverride {
  static check(midpoint: number): { triggered: boolean; reason?: string } {
    if (midpoint < 0.1) return { triggered: true, reason: `midpoint ${midpoint} < 0.10` };
    if (midpoint > 0.9) return { triggered: true, reason: `midpoint ${midpoint} > 0.90` };
    return { triggered: false };
  }
}

// =========================================================
// RewardEngine — Layer 7
//   S = max(0, 1 - (spread/maxSpread)^2)
//   Q = min(1, min(bidSize, askSize)/minSize)
//   M = max(0, 1 - (distance/maxSpread)^2)
//   I = 1 - |weight - 0.5| * 2
//   R = S * Q * M * I * λ
// =========================================================
export interface RewardScores {
  spread: number; size: number; midpoint: number;
  inventory: number; lambda: number; total: number;
}
export class RewardEngine {
  static score(opts: {
    spread: number; maxSpread: number;
    quoteBidSize: number; quoteAskSize: number; minSize: number;
    midpoint: number; targetPrice: number;
    inventoryWeight: number; lambda?: number;
  }): RewardScores {
    const spread = Math.max(0, 1 - Math.pow(opts.spread / opts.maxSpread, 2));
    const size = Math.min(1, Math.min(opts.quoteBidSize, opts.quoteAskSize) / opts.minSize);
    const midpoint = Math.max(
      0, 1 - Math.pow(Math.abs(opts.midpoint - opts.targetPrice) / opts.maxSpread, 2),
    );
    const inventory = 1 - Math.abs(opts.inventoryWeight - 0.5) * 2;
    const lambda = opts.lambda ?? 1;
    const base = spread * size * midpoint;
    const total = +(base * inventory * lambda).toFixed(4);
    return { spread, size, midpoint, inventory, lambda, total };
  }
}

// =========================================================
// RiskEngine — Layer 5
// Daily loss, exposure, order cap, inventory drift, volatility,
// toxic flow, latency. Emergency shutdown handled at the API layer.
// =========================================================
export interface RiskCheckInput {
  dailyPnl: number; dailyLossLimit: number;
  exposure: number; exposureLimit: number;
  openOrders: number; orderCap: number;
  inventoryDrift?: number;
  volatilityBps?: number;
  toxicFlowScore?: number; // 0..1
  latencyMs: number;
}
export type RiskBreachType =
  | "daily_loss" | "exposure" | "order_cap" | "inventory_drift"
  | "volatility" | "toxic_flow" | "latency";
export interface RiskBreach {
  type: RiskBreachType;
  severity: "low" | "medium" | "high" | "critical";
  message: string;
}
export class RiskEngine {
  static check(i: RiskCheckInput): RiskBreach[] {
    const b: RiskBreach[] = [];
    if (i.dailyLossLimit > 0 && i.dailyPnl <= -i.dailyLossLimit) {
      b.push({ type: "daily_loss", severity: "critical", message: "Daily loss limit hit — halt engine" });
    } else if (i.dailyLossLimit > 0 && i.dailyPnl <= -0.8 * i.dailyLossLimit) {
      b.push({ type: "daily_loss", severity: "high", message: "Daily PnL within 20% of limit" });
    }
    if (i.exposure >= i.exposureLimit) {
      b.push({ type: "exposure", severity: "critical", message: "Exposure limit breached" });
    } else if (i.exposure >= 0.9 * i.exposureLimit) {
      b.push({ type: "exposure", severity: "high", message: "Exposure within 10% of cap" });
    }
    if (i.openOrders >= i.orderCap) {
      b.push({ type: "order_cap", severity: "medium", message: "Open-order cap reached" });
    }
    if (i.inventoryDrift !== undefined && Math.abs(i.inventoryDrift) > 0.25) {
      b.push({ type: "inventory_drift", severity: "high",
        message: `Inventory drift ${(i.inventoryDrift * 100).toFixed(1)}% exceeds 25%` });
    }
    if (i.volatilityBps !== undefined && i.volatilityBps > 350) {
      b.push({ type: "volatility", severity: "medium",
        message: `Realized volatility ${i.volatilityBps}bps exceeds 350bps` });
    }
    if (i.toxicFlowScore !== undefined && i.toxicFlowScore > 0.75) {
      b.push({ type: "toxic_flow", severity: "high",
        message: `Toxic-flow score ${i.toxicFlowScore.toFixed(2)} — widen quotes` });
    }
    if (i.latencyMs > 250) {
      b.push({ type: "latency", severity: "medium", message: `p99 latency ${i.latencyMs}ms above threshold` });
    } else if (i.latencyMs > 150) {
      b.push({ type: "latency", severity: "low", message: `p99 latency ${i.latencyMs}ms degraded` });
    }
    return b;
  }
}

// =========================================================
// OrderManager — Layer 4
// Place / cancel / replace / dedupe / status sync. Mocked.
// =========================================================
export class OrderManager {
  private static recent = new Map<string, number>(); // dedupe key -> ts
  static dedupeKey(r: PlaceOrderRequest) {
    return `${r.walletAddress}:${r.marketId}:${r.side}:${r.outcome}:${r.price}:${r.size}`;
  }
  static shouldSkipDuplicate(r: PlaceOrderRequest, windowMs = 1500): boolean {
    const k = this.dedupeKey(r);
    const last = this.recent.get(k);
    const now = Date.now();
    if (last && now - last < windowMs) return true;
    this.recent.set(k, now);
    return false;
  }
  static async place(client: PolymarketClient, r: PlaceOrderRequest) {
    if (this.shouldSkipDuplicate(r)) return { skipped: true as const };
    return client.placeOrder(r);
  }
  static async cancelReplace(client: PolymarketClient, orderId: string, replace: PlaceOrderRequest) {
    await client.cancelOrder(orderId);
    return client.placeOrder(replace);
  }
  static cancelAll(walletId: string) { void walletId; return { cancelled: 0 }; }
}

// =========================================================
// TradingEngine — orchestrator
// Continuous market monitoring → quote generation → risk gate
// → order manager. Mocked tick.
// =========================================================
export class TradingEngine {
  static tick(opts: {
    market: { id: string; maxSpread: number; minSize: number; lambda: number };
    mode: EngineMode;
    bias?: "YES" | "NO";
    inventoryWeight: number;
    size: number;
    risk: RiskCheckInput;
  }) {
    const book = MarketDataService.orderBook(MarketDataService.getMidpoint(opts.market.id));
    const override = ExtremeOddsOverride.check(book.midpoint);
    const mode = override.triggered ? "delta_neutral" : opts.mode;
    const halfSpread = opts.market.maxSpread / 2;
    const quotes = mode === "delta_neutral"
      ? DeltaNeutralStrategy.targetQuotes(book.midpoint, halfSpread, opts.size)
      : DirectionalStrategy.quotes(book.midpoint, halfSpread, opts.size, opts.bias ?? "YES");
    const breaches = RiskEngine.check(opts.risk);
    const reward = RewardEngine.score({
      spread: book.spread, maxSpread: opts.market.maxSpread,
      quoteBidSize: opts.size, quoteAskSize: opts.size, minSize: opts.market.minSize,
      midpoint: book.midpoint, targetPrice: book.midpoint,
      inventoryWeight: opts.inventoryWeight, lambda: opts.market.lambda,
    });
    const halt = breaches.some((b) => b.severity === "critical");
    return { book, mode, override, quotes, breaches, reward, halt };
  }
}

// =========================================================
// PortfolioTracker — Layer 7
// =========================================================
export class PortfolioTracker {
  static aggregate(orders: Order[]) {
    return orders.reduce(
      (acc, o) => {
        acc.openCount += o.status === "Open" || o.status === "PartiallyFilled" ? 1 : 0;
        acc.totalSize += Number(o.size);
        acc.filled += Number(o.filled);
        return acc;
      },
      { openCount: 0, totalSize: 0, filled: 0 },
    );
  }
  static exposureByMarket(positions: Position[]) {
    const m = new Map<string, number>();
    for (const p of positions) {
      m.set(p.market_id, (m.get(p.market_id) ?? 0) + Number(p.quantity) * Number(p.avg_price));
    }
    return Array.from(m.entries()).map(([market_id, exposure]) => ({ market_id, exposure }));
  }
}

// =========================================================
// AnalyticsService
// =========================================================
export class AnalyticsService {
  static rollingWindow<T extends { ts: number; v: number }>(points: T[], hours: number): T[] {
    const cutoff = Date.now() - hours * 3600_000;
    return points.filter((p) => p.ts >= cutoff);
  }
}

// =========================================================
// Redis key registry (used by the cache adapter)
// =========================================================
export const RedisKeys = {
  market: (id: string) => `market:${id}`,
  book: (id: string) => `book:${id}`,
  position: (wallet: string, market: string) => `position:${wallet}:${market}`,
  risk: (market: string) => `risk:${market}`,
  quotesPending: "quotes:pending",
  quotesActive: "quotes:active",
  quotesCancel: "quotes:cancel",
} as const;

// helpers
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return h;
}
