// Engine service contracts (ports).
//
// The architecture rule: BUSINESS LOGIC LIVES BEHIND THESE INTERFACES, and every
// implementation is an adapter over the already-verified pure modules in
// src/lib. UI and routes may consume services; services never import UI.
//
// Dependency direction:
//     routes/UI  →  engine (these ports)  →  lib (pure, tested math)  →  world
//
// Live-trading integration = providing a Live OrderService + the same
// MarketDataPort. The core engine — quotes, rewards, risk, decisions — does not
// change, because nothing in it knows whether an order is paper or real.
import type { LiveBook, TradePrint } from "@/lib/market-data.server";
import type { MarketScore, DepthChoice, LadderLevel, QuoteEV } from "@/lib/quote-strategy";
import type { DnQuote } from "@/lib/dn-strategy";
import type { AccrueInput, AccrueResult, DailySettlement } from "@/lib/reward-accrual.server";
import type { SettlementResult } from "@/lib/paper-settlement.server";

// ── Market data (the world) ─────────────────────────────────────────────────
/** The ONLY gateway to venue data. Paper and live share it; tests fake it. */
export interface MarketDataPort {
  getBook(tokenId: string): Promise<LiveBook | null>;
  getTape(conditionId: string): Promise<TradePrint[]>;
  getTickSize(tokenId: string): Promise<number>;
}

export type CandidateMarket = {
  id: string;
  name: string;
  conditionId: string | null;
  yesTokenId: string;
  noTokenId: string;
  poolUsdPerDay: number;
  maxSpread: number;
  minSize: number;
  midpoint: number | null;
};

// ── Market Service: discovery + ranking (professional loop steps 1–2) ───────
export interface MarketService {
  /** Reward-eligible, mid-band candidates — pool-bearing markets only. */
  loadCandidates(limit?: number): Promise<CandidateMarket[]>;
  /** Quality score with hard vetoes (empty band, $1/day floor). */
  score(m: CandidateMarket, plannedShares: number): Promise<MarketScore>;
  /** Best-first ordering by computed score; vetoed markets sink. */
  rank(markets: CandidateMarket[], plannedShares: number): Promise<CandidateMarket[]>;
}

// ── Order Service: the ONLY writer of orders ────────────────────────────────
export type RestingOrder = {
  id: string;
  walletId: string;
  marketId: string;
  tokenId: string;
  outcome: "YES" | "NO";
  side: "BUY" | "SELL";
  price: number;
  size: number;
  filled: number;
  status: string;
  createdAtMs: number;
  /** FIFO barrier measured at placement (see paper-matcher.parseQueueTag). */
  queueAtPlacement: number | null;
};

export type PlaceLegInput = {
  walletId: string;
  marketId: string;
  tokenId: string;
  outcome: "YES" | "NO";
  price: number;
  size: number;
  tag: string;
  queueAhead?: number;
};

/** Paper impl writes DB rows; a Live impl signs CLOB orders. Same contract. */
export interface OrderService {
  placeResting(leg: PlaceLegInput): Promise<{ ok: boolean; id?: string; error?: string }>;
  cancel(orderId: string, reason: string): Promise<void>;
  listResting(walletIds: string[]): Promise<RestingOrder[]>;
}

// ── Inventory Service: positions as YES/NO pairs ────────────────────────────
export type PositionLeg = {
  id: string;
  tokenId: string;
  outcome: "YES" | "NO";
  quantity: number;
  avgPrice: number;
  entryTimeMs: number | null;
};
export type InventoryPair = {
  walletId: string;
  marketId: string;
  yes?: PositionLeg;
  no?: PositionLeg;
};

export interface InventoryService {
  loadPairs(walletIds: string[]): Promise<InventoryPair[]>;
  /** min(yes,no) = hedged (never-lose at settlement); |yes−no| = directional. */
  exposure(pair: InventoryPair): { hedged: number; unhedged: number };
  markToMarket(pair: InventoryPair, markYes: number | null, markNo: number | null): Promise<void>;
}

// ── Reward Service: the official program, end to end ────────────────────────
export interface RewardService {
  /** One sample for one resting quote-set; official S/Q_min/pro-rata math. */
  accrue(input: AccrueInput): Promise<AccrueResult>;
  /** $1/day floor at the UTC close — pay or forfeit, never roll over. */
  settleDaily(walletIds: string[]): Promise<DailySettlement[]>;
  /** Redeem resolved markets: winners $1, losers $0, sets always $1. */
  settleResolutions(walletIds: string[]): Promise<SettlementResult>;
}

// ── Risk Service: hard limits ───────────────────────────────────────────────
export interface RiskService {
  /** True → halt the wallet (cancel resting, stop quoting) for the day. */
  dailyLossBreached(walletId: string, dailyLossLimit: number): Promise<boolean>;
  withinExposure(current: number, addition: number, limit: number): boolean;
}

// ── Quote Engine: prices and sizes (never placement) ────────────────────────
export interface QuoteEngine {
  buildPair(args: {
    market: CandidateMarket;
    bookYes: LiveBook;
    bookNo: LiveBook;
    tickYes: number;
    tickNo: number;
    perSideNotional: number;
    maxPairPrice: number;
  }): DnQuote[];
  chooseDepth(args: {
    baseYes: number;
    baseNo: number;
    tickYes: number;
    tickNo: number;
    market: CandidateMarket;
    competingQMin: number;
    plannedShares: number;
    bookYes: LiveBook;
    tape: TradePrint[];
    ttlMinutes: number;
  }): DepthChoice;
  ladder(args: {
    qtyPerLeg: number;
    topYes: number;
    topNo: number;
    tickYes: number;
    tickNo: number;
    minPerLevel: number;
    maxLevels?: number;
  }): LadderLevel[];
}

// ── Decision Engine: KEEP / REPLACE / RETREAT, as pure data-in data-out ─────
export type OrderDecision = { action: "KEEP" | "REPLACE"; reason: string };
export type PairDecision = { action: "KEEP" | "RETREAT"; reason: string; etaHotMin: number };

export interface DecisionEngine {
  /** Per resting order: TTL + reward-band eligibility (queue-priority aware). */
  decideOrder(args: {
    ageMs: number;
    ttlMs: number;
    priceDistFromMid: number;
    rewardBand: number;
  }): OrderDecision;
  /** Per resting pair: predictive one-sided-fill retreat. */
  decidePair(args: { etaYesMin: number; etaNoMin: number }): PairDecision;
}

// ── Strategy Engine: what to do about inventory states ──────────────────────
export type OrphanPlan =
  | { action: "TAKER_HEAL"; price: number; qty: number }
  | { action: "REST_HEDGE"; price: number; qty: number }
  | { action: "HOLD"; reason: string }
  | { action: "FLATTEN"; reason: "stop-loss" | "grace-expired" | "no-hedge-possible" };

export interface StrategyEngine {
  planOrphan(args: {
    orphanAvgPrice: number;
    orphanQty: number;
    orphanAgeMs: number;
    orphanBid: number | null;
    missingAsk: number | null;
    missingBid: number | null;
    tick: number;
    restingHedgeQty: number;
    cashAvailable: number;
  }): OrphanPlan;
}

// ── Snapshot Engine: capture the world for research (backtests, L16/L17) ────
export type TickSnapshot = {
  atMs: number;
  marketId: string;
  bookYes: LiveBook | null;
  bookNo: LiveBook | null;
  tapeLen: number;
};
export interface SnapshotEngine {
  capture(s: TickSnapshot): Promise<void>;
}

// ── Analytics Engine: turn tick output into research metrics ────────────────
export type TickMetrics = {
  quoted: number;
  makerFills: number;
  rewardsAccrued: number;
  rewardsPaid: number;
  rewardsForfeited: number;
  realizedPnl: number;
  riskRetreats: number;
  hedgedMarkets: number;
  directionalMarkets: number;
};
export interface AnalyticsEngine {
  summarize(metrics: TickMetrics): string;
  /** net = rewards − adverse losses − forfeits: THE number for go/no-go live. */
  netEdge(metrics: TickMetrics): number;
}

// ── The assembled engine ────────────────────────────────────────────────────
export type Engine = {
  data: MarketDataPort;
  markets: MarketService;
  orders: OrderService;
  inventory: InventoryService;
  rewards: RewardService;
  risk: RiskService;
  quotes: QuoteEngine;
  decisions: DecisionEngine;
  strategy: StrategyEngine;
  snapshots: SnapshotEngine;
  analytics: AnalyticsEngine;
};
