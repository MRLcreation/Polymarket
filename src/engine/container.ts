// Composition root — assembles the Engine from adapters.
//
// Every adapter DELEGATES to the already-verified modules in src/lib; this
// layer adds seams, not logic. Dependency injection is plain function
// parameters: pass `db` and (optionally) any service override, get an Engine.
// Tests inject fakes; live trading will inject a Live OrderService; nothing in
// the core changes either way.
//
//   const engine = createEngine({ db: supabaseAdmin });
//   const engine = createEngine({ db: fakeDb, overrides: { data: fakeData } });
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import {
  getLiveBook,
  getRecentTrades,
  getTickSize,
  type LiveBook,
} from "@/lib/market-data.server";
import { parseQueueTag } from "@/lib/paper-matcher.server";
import { buildDnQuotes } from "@/lib/dn-strategy";
import { chooseQuoteDepth, planDnLadder, scoreMarket } from "@/lib/quote-strategy";
import {
  accrueFarmingReward,
  settleDailyRewards,
  type AccrueInput,
} from "@/lib/reward-accrual.server";
import { settleResolvedPositions } from "@/lib/paper-settlement.server";
import { postRestingLeg } from "@/lib/paper-tick-simple.server";
import { createDecisionEngine, type DecisionConfig } from "./decision-engine";
import { createStrategyEngine, type StrategyConfig } from "./strategy-engine";
import type {
  AnalyticsEngine,
  CandidateMarket,
  Engine,
  InventoryPair,
  InventoryService,
  MarketDataPort,
  MarketService,
  OrderService,
  QuoteEngine,
  RestingOrder,
  RewardService,
  RiskService,
  SnapshotEngine,
  TickSnapshot,
} from "./types";

type Db = SupabaseClient<Database>;

// ── Adapters ────────────────────────────────────────────────────────────────

/** Real venue data (paper AND live share it — paper's honesty depends on it). */
export function createLiveMarketData(): MarketDataPort {
  return {
    getBook: async (tokenId) => {
      const r = await getLiveBook(tokenId);
      return r.ok ? r.data : null;
    },
    getTape: (conditionId) => getRecentTrades(conditionId),
    getTickSize: (tokenId) => getTickSize(tokenId),
  };
}

export function createMarketService(db: Db, data: MarketDataPort): MarketService {
  const toCandidate = (m: Record<string, unknown>): CandidateMarket => ({
    id: String(m.id),
    name: String(m.name ?? ""),
    conditionId: m.condition_id == null ? null : String(m.condition_id),
    yesTokenId: String(m.clob_token_id_yes ?? ""),
    noTokenId: String(m.clob_token_id_no ?? ""),
    poolUsdPerDay: Number(m.rewards_daily_rate ?? 0) || 0,
    maxSpread: Number(m.rewards_max_spread ?? 0) || 0,
    minSize: Number(m.rewards_min_size ?? 0) || 0,
    midpoint: m.midpoint == null ? null : Number(m.midpoint),
  });

  const service: MarketService = {
    async loadCandidates(limit = 25) {
      const { data: rows } = await db
        .from("markets")
        .select(
          "id,name,midpoint,condition_id,clob_token_id_yes,clob_token_id_no,rewards_daily_rate,rewards_max_spread,rewards_min_size",
        )
        .eq("status", "Active")
        .eq("rewards_enabled", true)
        .gt("rewards_daily_rate", 0)
        .not("clob_token_id_yes", "is", null)
        .not("clob_token_id_no", "is", null)
        .order("rewards_daily_rate", { ascending: false, nullsFirst: false })
        .limit(limit);
      return ((rows ?? []) as Record<string, unknown>[]).map(toCandidate);
    },

    async score(m, plannedShares) {
      const [bookYes, bookNo, tape] = await Promise.all([
        data.getBook(m.yesTokenId),
        data.getBook(m.noTokenId),
        m.conditionId ? data.getTape(m.conditionId) : Promise.resolve([]),
      ]);
      if (!bookYes || !bookNo) {
        return {
          score: 0,
          veto: "no live book",
          estDailyUsd: 0,
          estShare: 0,
          competingQMin: 0,
          flowPerMin: 0,
          components: { efficiency: 0, validation: 0, stability: 0, patience: 0 },
        };
      }
      return scoreMarket({
        poolUsdPerDay: m.poolUsdPerDay,
        maxSpread: m.maxSpread,
        minSize: m.minSize,
        bookYes,
        bookNo,
        trades: tape,
        yesTokenId: m.yesTokenId,
        plannedShares,
      });
    },

    async rank(markets, plannedShares) {
      const scored = await Promise.all(
        markets.map(async (m) => ({ m, s: await service.score(m, plannedShares) })),
      );
      return scored
        .sort((a, b) => (b.s.veto ? -1 : b.s.score) - (a.s.veto ? -1 : a.s.score))
        .map((x) => x.m);
    },
  };
  return service;
}

/** Paper order-writer. A LiveOrderService implements the SAME interface with
 *  CLOB createOrder/postOrder/cancel — the engine core never knows which. */
export function createPaperOrderService(db: Db): OrderService {
  return {
    placeResting: (leg) =>
      postRestingLeg(db, {
        walletId: leg.walletId,
        marketId: leg.marketId,
        tokenId: leg.tokenId,
        outcome: leg.outcome,
        price: leg.price,
        size: leg.size,
        tag: leg.tag,
        queueAhead: leg.queueAhead,
      }),
    async cancel(orderId, reason) {
      await db.from("orders").update({ status: "Cancelled" }).eq("id", orderId);
      console.log(`[engine] cancel ${orderId.slice(0, 8)} — ${reason}`);
    },
    async listResting(walletIds) {
      const { data: rows } = await db
        .from("orders")
        .select(
          "id,wallet_id,market_id,token_id,outcome,side,price,size,filled,status,created_at,client_order_id",
        )
        .in("wallet_id", walletIds)
        .eq("paper", true)
        .in("status", ["Open", "PartiallyFilled"]);
      return ((rows ?? []) as Record<string, unknown>[])
        .filter((o) => o.token_id)
        .map(
          (o): RestingOrder => ({
            id: String(o.id),
            walletId: String(o.wallet_id),
            marketId: String(o.market_id),
            tokenId: String(o.token_id),
            outcome: String(o.outcome ?? "YES").toUpperCase() === "NO" ? "NO" : "YES",
            side: o.side === "SELL" ? "SELL" : "BUY",
            price: Number(o.price),
            size: Number(o.size),
            filled: Number(o.filled),
            status: String(o.status),
            createdAtMs: new Date(String(o.created_at)).getTime(),
            queueAtPlacement: parseQueueTag(o.client_order_id as string | null),
          }),
        );
    },
  };
}

export function createInventoryService(db: Db): InventoryService {
  return {
    async loadPairs(walletIds) {
      const { data: rows } = await db
        .from("positions")
        .select("id,wallet_id,market_id,token_id,outcome,quantity,avg_price,entry_time")
        .in("wallet_id", walletIds)
        .eq("status", "open")
        .gt("quantity", 0);
      const byKey = new Map<string, InventoryPair>();
      for (const p of (rows ?? []) as Record<string, unknown>[]) {
        if (!p.token_id) continue;
        const key = `${p.wallet_id}|${p.market_id}`;
        const pair =
          byKey.get(key) ??
          ({ walletId: String(p.wallet_id), marketId: String(p.market_id) } as InventoryPair);
        const leg = {
          id: String(p.id),
          tokenId: String(p.token_id),
          outcome: (String(p.outcome ?? "YES").toUpperCase() === "NO" ? "NO" : "YES") as
            | "YES"
            | "NO",
          quantity: Number(p.quantity),
          avgPrice: Number(p.avg_price),
          entryTimeMs: p.entry_time ? new Date(String(p.entry_time)).getTime() : null,
        };
        if (leg.outcome === "NO") pair.no = leg;
        else pair.yes = leg;
        byKey.set(key, pair);
      }
      return [...byKey.values()];
    },
    exposure(pair) {
      const y = pair.yes?.quantity ?? 0;
      const n = pair.no?.quantity ?? 0;
      return { hedged: Math.min(y, n), unhedged: Math.abs(y - n) };
    },
    async markToMarket(pair, markYes, markNo) {
      const at = new Date().toISOString();
      if (pair.yes && markYes != null && markYes > 0 && markYes < 1) {
        await db
          .from("positions")
          .update({ last_mark: +markYes.toFixed(4), last_mark_at: at })
          .eq("id", pair.yes.id);
      }
      if (pair.no && markNo != null && markNo > 0 && markNo < 1) {
        await db
          .from("positions")
          .update({ last_mark: +markNo.toFixed(4), last_mark_at: at })
          .eq("id", pair.no.id);
      }
    },
  };
}

export function createRewardService(db: Db): RewardService {
  return {
    accrue: (input: AccrueInput) => accrueFarmingReward(db, input),
    settleDaily: (walletIds) => settleDailyRewards(db, walletIds),
    settleResolutions: (walletIds) => settleResolvedPositions(db, walletIds),
  };
}

export function createRiskService(db: Db): RiskService {
  return {
    async dailyLossBreached(walletId, dailyLossLimit) {
      if (!(dailyLossLimit > 0)) return false;
      const dayStart = new Date();
      dayStart.setUTCHours(0, 0, 0, 0);
      const { data: rows } = await db
        .from("trades")
        .select("pnl")
        .eq("wallet_id", walletId)
        .gte("executed_at", dayStart.toISOString())
        .limit(5000);
      const dayPnl = (rows ?? []).reduce((a, t) => a + Number(t.pnl ?? 0), 0);
      return dayPnl <= -dailyLossLimit;
    },
    withinExposure(current, addition, limit) {
      return current + addition <= limit + 1e-9;
    },
  };
}

export function createQuoteEngine(): QuoteEngine {
  return {
    buildPair: (a) =>
      buildDnQuotes({
        yesTokenId: a.market.yesTokenId,
        noTokenId: a.market.noTokenId,
        bookYes: a.bookYes,
        bookNo: a.bookNo,
        tickYes: a.tickYes,
        tickNo: a.tickNo,
        maxSpread: a.market.maxSpread > 0 ? a.market.maxSpread : 0.06,
        perSideNotional: a.perSideNotional,
        minSize: Math.max(5, a.market.minSize),
        maxPairPrice: a.maxPairPrice,
      }),
    chooseDepth: (a) =>
      chooseQuoteDepth({
        baseYes: a.baseYes,
        baseNo: a.baseNo,
        tickYes: a.tickYes,
        tickNo: a.tickNo,
        maxSpread: a.market.maxSpread > 0 ? a.market.maxSpread : 0.06,
        minSize: Math.max(5, a.market.minSize),
        poolUsdPerDay: a.market.poolUsdPerDay,
        competingQMin: a.competingQMin,
        plannedShares: a.plannedShares,
        bookYes: a.bookYes,
        trades: a.tape,
        yesTokenId: a.market.yesTokenId,
        ttlMinutes: a.ttlMinutes,
      }),
    ladder: (a) => planDnLadder(a),
  };
}

/** In-memory ring buffer today; the seam where the tick-by-tick RECORDER for
 *  backtesting / replay / the Learning Engine plugs in tomorrow. */
export function createMemorySnapshotEngine(capacity = 2_000): SnapshotEngine & {
  all(): TickSnapshot[];
} {
  const buf: TickSnapshot[] = [];
  return {
    async capture(s) {
      buf.push(s);
      if (buf.length > capacity) buf.shift();
    },
    all: () => [...buf],
  };
}

export function createAnalyticsEngine(): AnalyticsEngine {
  return {
    summarize: (m) =>
      `quoted=${m.quoted} fills=${m.makerFills} rewards=${m.rewardsAccrued} ` +
      `paid=$${m.rewardsPaid.toFixed(4)} forfeited=$${m.rewardsForfeited.toFixed(4)} ` +
      `pnl=$${m.realizedPnl.toFixed(4)} retreats=${m.riskRetreats} ` +
      `hedged=${m.hedgedMarkets} directional=${m.directionalMarkets}`,
    // THE go/no-go-live number: money actually received minus money actually
    // lost. Forfeits are money never received (informational, already absent).
    netEdge: (m) => +(m.rewardsPaid + m.realizedPnl).toFixed(6),
  };
}

// ── The root ────────────────────────────────────────────────────────────────

export function createEngine(deps: {
  db: Db;
  decisionConfig?: DecisionConfig;
  strategyConfig?: StrategyConfig;
  overrides?: Partial<Engine>;
}): Engine {
  const data = deps.overrides?.data ?? createLiveMarketData();
  return {
    data,
    markets: deps.overrides?.markets ?? createMarketService(deps.db, data),
    orders: deps.overrides?.orders ?? createPaperOrderService(deps.db),
    inventory: deps.overrides?.inventory ?? createInventoryService(deps.db),
    rewards: deps.overrides?.rewards ?? createRewardService(deps.db),
    risk: deps.overrides?.risk ?? createRiskService(deps.db),
    quotes: deps.overrides?.quotes ?? createQuoteEngine(),
    decisions: deps.overrides?.decisions ?? createDecisionEngine(deps.decisionConfig),
    strategy: deps.overrides?.strategy ?? createStrategyEngine(deps.strategyConfig),
    snapshots: deps.overrides?.snapshots ?? createMemorySnapshotEngine(),
    analytics: deps.overrides?.analytics ?? createAnalyticsEngine(),
  };
}
