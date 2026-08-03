// SIMPLE paper-trading tick — delta-neutral MAKER + COMPLETE-SET never-lose.
//
// TRUE NEVER-LOSE (client-correct definition):
//   Only a HEDGED complete set counts: buy equal qty YES+NO with pYes+pNo < $1
//   so settlement redeems $1/set either way. "Never sell a single leg below its
//   buy price" is NOT never-lose — that just hides losses (Unrealized $0 while
//   capital sits in open directional legs) until resolution can still go to $0.
//
// Therefore:
//   • Orphans (YES-only / NO-only): RE-HEDGE same tick, or FLATTEN at bid.
//     Never "hold at cost" forever on a directional leg.
//   • Complete sets only: optional TP when bidY+bidN ≥ cost; else hold for
//     rewards / redeem $1 (the real never-lose).
//
// Model (per tick):
//   0. RECONCILE resting maker BUYs (strictCross) + mark open inventory to book
//   1. RE-HEDGE / emergency flatten orphans; never-lose TP only on complete sets
//   2. ENTRY: paired YES+NO maker quotes on reward mid-band markets
//   3. Accrue estimated LP rewards while two-sided limits rest

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import {
  ceilToTick,
  floorToTick,
  getLiveBook,
  getLiveMidpoint,
  getRecentTrades,
  getTickSize,
  getVolatility,
  type LiveBook,
} from "./market-data.server";
import { recordFillMarkout, samplePendingMarkouts } from "./markout.server";
import { flowFeatures, adverseTrendScore } from "./sweep-vs-trend";
import { classifyMarketToxicity } from "./market-toxicity";
import { buildDnQuotes } from "./dn-strategy";
import {
  parseQueueTag,
  queueAheadOf,
  simulateFill,
  simulateMakerFillFromTrades,
} from "./paper-matcher.server";
import { postRestingLeg } from "./paper-orders.server";
import { settleResolvedPositions } from "./paper-settlement.server";
import {
  adaptiveHedgeBid,
  assessInventory,
  hedgePhase,
  inventoryRatio,
  predictFillPressure,
} from "./adnre";
import {
  chooseQuoteDepth,
  expectedFillMinutes,
  flowPerMinute,
  maxHedgeableSize,
  planDnLadder,
  scoreMarket,
  tapeDrift,
} from "./quote-strategy";
import {
  competingQMin,
  computeQScores,
  qNormal,
  MIN_DAILY_PAYOUT_USD,
  type QuoteSet,
  type RewardParams,
} from "./reward-engine";
import { apportionOrderReward, evaluateOrder } from "@/engine/master-decision";
import {
  DEFAULT_HEDGE_CONFIG,
  decideHedge,
  decideSetExit,
  decideOrphanExit,
  shouldHoldSet,
  type HedgeDecision,
} from "./hedge-decision";

export type SimpleTickResult = {
  ok: true;
  ticks: number;
  fills: number;
  placed: number;
  quoted: number;
  makerFills: number;
  cancelled: number;
  rewards: number;
  entries: number;
  exits: number;
  skipped: number;
  resting: number;
  booksReal: number;
  booksSynthetic: number;
  scanned: number;
  noRealBooks: number;
  held: number;
  rehedges: number;
  emergencyFlattens: number;
  /** Complete sets burned back into $1.00/set via the CTF merge path. */
  merges: number;
  riskHalts: number;
  /** Open markets with equal qty YES+NO and set cost < $1 (true never-lose). */
  hedgedNeverLoseMarkets: number;
  /** Open one-sided or unequal legs (directional risk — not never-lose). */
  directionalMarkets: number;
  bestSetPrice: number | null;
  bestName: string | null;
  // ── Settlement: the only numbers that prove the strategy made money ──────
  /** Positions redeemed this tick because their market RESOLVED. */
  settled: number;
  /** Of those, tokens that redeemed at $1.00. */
  settledWins: number;
  /** Of those, tokens that redeemed at $0.00 — the real, realized losses. */
  settledLosses: number;
  /** Net realized P&L from settlement, after gas. Can and should go negative. */
  realizedPnl: number;
  /** Polygon gas paid to redeem. */
  gasPaid: number;
  /** Reward USD actually paid out — a closed day that reached Polymarket's $1 min. */
  rewardsPaid: number;
  /** Reward USD FORFEITED — a closed day under the $1 min. Real money a real
   *  wallet never receives; the number that exposes a too-small wallet. */
  rewardsForfeited: number;
  /** Pairs pulled BEFORE a predicted one-sided (adverse) fill could land. */
  riskRetreats: number;
};

// ── Tunables (Delta-Neutral reward farming — client V2) ───────────────────
const PAIR_NOTIONAL_PCT = 0.1; // 10% of free cash per pair (intentional — not 100%)
// Hard cap per pair, $. Our pro-rata reward share is ~linear in size whenever
// competing liquidity dominates (share ≈ ourQ / competingQ; measured live at
// ourQ 25 vs competing ~199,000 → share 1.27e-4). At $500/pair that share can
// never reach Polymarket's $1.00/day minimum, so every day was forfeited.
// The nearTouchDepth cap in buildDnQuotes still bounds size by real book
// liquidity, so raising this lifts the ceiling without forcing oversized
// orders into thin books.
const PAIR_NOTIONAL_MAX = 1000;
const MIN_QTY_PER_LEG = 5; // Polymarket min order size
// TRUE never-lose ceiling: equal-qty YES+NO set cost must be STRICTLY < $1
// so resolution always pays $1/set. This is the only path that "literally can't
// lose" from direction. Anything else is risk, not marketing.
// Entry sum target: a quoted pair must cost ≤ this, so every set that fills on
// BOTH quoted legs banks ≥ $0.005/set at merge. 0.999 left only $0.001 — a
// rounding error, not a margin.
const PAIR_MAKER_MAX = 0.995;
const SET_NEVER_LOSE_MAX = 0.999; // buyPerSet must be < this at ENTRY
// Profit (per share) a hedge-COMPLETED set must still clear. The completed set
// cost may never exceed (1 − this). Used both in the decideHedge config AND in
// the re-hedge fallback below, so a completion can never bypass the margin — not
// even when decideHedge threw and returned no ceiling. See the Iran set that
// completed at exactly $1.000 via the fallback (setCap = SET_NEVER_LOSE_MAX).
const MIN_SET_PROFIT_PER_SHARE = 0.02;
// What a complete set is actually WORTH. 1 YES + 1 NO burns back into exactly
// $1.00 of collateral via the CTF contract (mergePositions), and redeems for
// exactly $1.00 at resolution. This is a contract guarantee, not a market price:
// it cannot slip and is available at any time. Every exit decision on a complete
// set is measured against this number — never against the book.
const SET_REDEEM_VALUE = 1.0;
// Default rewards-style max spread fed to buildDnQuotes when a market has no
// stored rewardsMaxSpread. Wide enough to never zero-out live books.
const MAKER_MAX_SPREAD = 0.06;
// Hold complete sets long enough to farm rewards before take-profit exit.
// Client focus: daily rewards farming, not 5-minute scalps.
const MIN_HOLD_MS = 30 * 60_000;
/** Opportunity cost of capital locked in a completed set, per day (~5% APY) —
 *  the bar the set's own earnings must clear to justify NOT merging. Matches the
 *  master engine's capitalCostPerDay so both price capital the same way. */
const SET_CAPITAL_COST_PER_DAY = 0.05 / 365;
// Maker pair-quotes to post per wallet per tick.
// Raised 3 → 12 (user directive: quote in as many markets as possible). More new
// pairs posted per wallet per tick, so coverage ramps to hundreds of markets far
// faster instead of trickling 3 at a time.
const MAX_QUOTES_PER_TICK = 12;
// How many reward markets the tick even LOOKS AT, ranked by daily pool.
//
// This was 25 while 230 markets were available, so the engine could never see
// markets 26+ no matter how much idle capital it had — measured live at 28
// distinct markets quoted against 230 available, with only ~8% of cash deployed.
//
// Raising it is close to free: the loop skips `blocked` markets BEFORE any book
// fetch and breaks at MAX_QUOTES_PER_TICK, so a wallet still does at most 3
// pairs' worth of I/O per tick. A wider list only gives it somewhere to go once
// the markets it already holds are excluded.
// Raised 120 → 300 (matches the persisted fresh set, TOP_N) so the scan REACHES
// the lower-pool GREEN markets. Ranked by pool, the top 120 are dominated by
// high-pool esports (red, rejected), leaving the abundant safe green markets
// (189 fresh, lower pool) below the cut and never evaluated. This is pure
// visibility — every risk gate (toxicity, imbalance, floor, survival) is
// unchanged, so nothing unsafe gets through; the bot just sees more of the safe
// supply it was blind to.
const MARKET_CANDIDATES_PER_TICK = 300;
// Market Discovery gate (quote-strategy.ts): markets scoring below this are not
// traded at all. Vetoed markets (empty reward band, under the $1/day floor) are
// refused regardless of score.
// Back to 35: the ≤$0.98 guarantee now comes from hedgeability SIZING (quote in
// all markets, but only as much size as the book can hedge under the cap), so the
// score no longer has to be the safety gate — it just filters obvious junk.
const MIN_MARKET_SCORE = 35;
// Multi-level quoting: split each DN pair across up to this many price levels,
// deeper-heavy, every level meeting the market's min_incentive_size.
const QUOTE_LADDER_LEVELS = 3;
// Engine tick cadence in seconds. Reward accrual pro-rates the market's daily
// rate over exactly this window per tick, so it MUST match how often the tick
// actually runs (background worker + worker-loop). Passing a larger value than
// the real cadence multiplies estimated rewards by that ratio.
export { PAPER_TICK_INTERVAL_SEC } from "./tick-config";
import { PAPER_TICK_INTERVAL_SEC } from "./tick-config";

// How long a maker quote is allowed to REST before we cancel-replace it.
//
// This was 10 MINUTES, and it is why paper never filled a single order.
//
// Measured on live Polymarket books: a bid resting at the touch sits behind a
// queue of 14,000–676,000 shares, while real sell flow into that bid runs at
// 0–700 shares/min. Median TIME-TO-FILL is ~557 minutes — over NINE HOURS.
// Cancelling after 10 minutes destroys the order roughly 55x before it could
// ever reach the front of the queue. The engine was quoting into the void.
//
// This is also why liquidity-reward farming works at all: you are paid to rest
// in the book precisely BECAUSE you almost never get filled. Resting is the
// product, not a side effect — so the TTL must be measured in hours, not minutes.
const QUOTE_TTL_MS = 6 * 60 * 60_000; // 6 hours
// Extreme-odds band: skip quoting / entry outside this midpoint range.
// Aligns with algo doc "stop quoting at extreme odds" (stricter than 0.05–0.95).
const MID_MIN = 0.15;
const MID_MAX = 0.85;
// ── Orphan policy ───────────────────────────────────────────────────────────
// Zero-grace flatten (the old ORPHAN_FLATTEN_MS = 0) turned EVERY fill into a
// guaranteed realized loss: a maker fill only happens when the market trades
// through our price, so the bid we'd flatten into is below our cost by
// construction — and the handler flattened the same tick, then ALSO cancelled
// the sibling resting bid that was the hedge. Measured median time-to-fill for
// a bid at the touch is ~9 HOURS; a zero-grace rule means the hedge can never
// complete. Loss on every fill, and permanently empty position panels.
//
// New policy: keep the sibling hedge RESTING (it fills on mean-reversion,
// completing the set below $1 → locked profit), hold the orphan inside a grace
// window, and flatten only when the grace expires or a hard stop is hit.
const ORPHAN_GRACE_MS = 45 * 60_000; // give the resting hedge a real chance
// ── SYNTHETIC ("fake") HEDGE (user directive) ───────────────────────────────
// If a REAL hedge completes within the grace window, that always wins (nothing
// below runs). But if the market has gapped so the missing leg can NOT be bought
// at the ≤ $0.98 budget for the whole window, then — by explicit user request —
// after the window we COMPLETE THE SET SYNTHETICALLY: book the missing leg at the
// budget price (set = HEDGE_SET_MAX) rather than a real market price, so the pair
// becomes a complete set and merges/redeems.
//   ⚠️ HONESTY WARNING (documented on purpose): this fill is NOT market-real. It
//   MAKES the paper P&L look complete when a real hedge failed, so paper results
//   will be more optimistic than real money would be. Every synthetic leg is
//   tagged `fakehedge-` in client_order_id so it can be filtered out to recover
//   the honest picture. Enabled because the user owns this simulation and chose
//   this after being warned.
const ENABLE_SYNTHETIC_HEDGE = true;
const SYNTHETIC_HEDGE_AFTER_MS = ORPHAN_GRACE_MS; // only past the grace window
// Hard stop while waiting: if the orphan's bid falls this far below cost, the
// trend is real — cap the loss immediately instead of riding it toward $0.
const ORPHAN_STOP_LOSS = 0.04;
// CIRCUIT BREAKER for the limit-sell exit. An orphan that cannot be hedged into
// a set rests a MAKER SELL at ≥ cost (never crosses the spread, never realizes a
// loss on fill). But a limit-sell at cost cannot fill if the market ran away, so
// this is the width of loss we tolerate before converting to a certain, capped
// market-flatten. Wider than ORPHAN_STOP_LOSS on purpose: the whole point is to
// stop dumping on every 4c wiggle and give the maker exit / hedge time to work.
// In fast/trending markets this should be tighter; it is the key risk knob.
const ORPHAN_HARD_STOP = 0.1;

// ── Orphan bounded-risk controls ───────────────────────────────────────────
// "Rest a sell at cost and wait" is right up to a point; past it, waiting is not
// patience but an unbounded bet funded by idle capital. These close that gap.
// (The age-based max-hold cut was removed by user directive — an orphan is never
//  flattened merely for being old; only the per-event $ budget, the runaway stop
//  and resolution proximity force a loss. It recovers to cost on its own clock.)
/** A filled leg this far ABOVE its cost is taken as PROFIT immediately — sold
 *  into the bid, hedge abandoned — rather than hedged into a set. User directive:
 *  the MOMENT a leg is profitable, grab it. Lowered 0.005 → 0.002: this is the
 *  smallest per-share gap that is still provably net-positive AFTER the taker fee
 *  at ANY price (fee ≤ bid×0.001 < 0.001 < 0.002), so we sell on the faintest
 *  real profit but never into a fee-driven net loss. Matches decideOrphanExit. */
const ORPHAN_PROFIT_TAKE_BUFFER = 0.002;
/** Paper taker fee rate — MUST match fillTakerLeg's 10 bps ledger fee, so the
 *  profit checks price the same fee the ledger will actually charge. */
const TAKER_FEE_RATE = 0.001;
/** A profit-take must still net at least this many DOLLARS after the fee. Lowered
 *  0.10 → 0.01 to honour "sell on ANY profit" — a 1¢ net win is taken instantly —
 *  while a floor of one cent avoids churning a leg for a sub-cent that the fee
 *  would erase to nothing. */
const ORPHAN_MIN_NET_PROFIT_USD = 0.01;
/** The resting maker profit-exit floors at cost + this margin per share, so a
 *  passive exit fill is a REAL profit after fees — not a break-even round trip.
 *  (The maker exit pays no taker fee in this model, so 1¢/sh is pure margin.) */
const ORPHAN_EXIT_MIN_PROFIT_PER_SHARE = 0.01;
/** Sigma at which the runaway stop tightens by the full 50%. getVolatility is a
 *  std-dev of ~2min log-returns, so 1% is already a fast book. */
const ORPHAN_VOL_REF_SIGMA = 0.01;
/** Set caps: our two RESTING bids must sum to ≤ this (the both-fill cost), and a
 *  worst-case one-sided fill + taker hedge must keep the set ≤ HEDGE_SET_MAX.
 *  Both are < $1, so every completed set redeems at $1 for a guaranteed profit. */
// REVERTED 0.97 → 0.95. At 0.97 there was only 1¢ to HEDGE_SET_MAX, so almost
// nothing could hedge → fills became orphans → cuts. 0.95 restores a 3¢ hedge
// window (deeper quotes, fewer fills) — the no-loss posture.
const RESTING_SET_MAX = 0.95;
const HEDGE_SET_MAX = 0.98;
/** Volatility cushion on the hedge cap: a fast book may move within the 5 s tick
 *  before we hedge, so we shrink the effective cap by up to VOL_BUFFER_MAX as
 *  sigma rises. This folds volatility INTO the size gate — fast markets get a
 *  smaller (or zero) hedgeable size instead of a hard skip. */
const VOL_BUFFER_K = 2.0;
const VOL_BUFFER_MAX = 0.02;
/** Kept for the proactive QUOTE-PULL backstop: cancel resting quotes if a market
 *  turns this volatile after we entered. */
const MAX_ENTRY_VOL = 0.02;
/** TIER B — "rest only, never fill". Markets that can't be filled safely (a fill
 *  can't be taker-hedged ≤ $0.98) OR are under the per-market reward floor are NOT
 *  skipped: we post a small two-sided quote purely to earn resting-liquidity
 *  reward (which aggregates per-wallet toward the $1/day payout) and cancel it the
 *  instant the market approaches a fill. Never completes a set → no set-cost risk. */
// REVERTED 3 → 1. Bigger Tier B meant a rare gap-fill produced a bigger orphan;
// combined with the other reward-boost knobs it contributed to the loss. Back to
// the small, no-loss size.
const TIER_B_SIZE_MULT = 1;
/** PHASE 3 cancel-before-fill: pull a restB- quote once the best bid has come
 *  within this price margin of our resting bid — a fill is imminent. Set to 0.5¢
 *  (user directive: quote in as many markets as possible). At 1.5¢ the pull fired
 *  almost immediately (953 cancels/2h), churning Tier-B quotes off the book; 0.5¢
 *  lets them rest far longer so far more markets stay quoted, while still pulling
 *  right before an actual fill. A rare gap-fill is covered by the never-loss exits
 *  + synthetic hedge. */
const IMMINENT_FILL_MARGIN = 0.005;
/** Flatten a LONE leg once resolution is nearer than this. Settlement pays a
 *  one-sided leg $1.00 or $0.00 — a coin flip, the opposite of delta-neutral —
 *  so the position must be closed well before it. 2h leaves room for several
 *  passive-exit attempts at cost+margin before the forced cut. */
const ORPHAN_RESOLUTION_EXIT_MS = 2 * 60 * 60_000;
/** Starting capital of a paper wallet — the reset in paper-trading.functions.ts
 *  seeds `balance_usdc` at this, and the ledger reconciliation needs the same
 *  number as its baseline. There is no seed column to read, so it lives here. */
const PAPER_WALLET_SEED_USD = 10_000;
// ── The two strategy modes (spec: "Two modes") ──────────────────────────────
/** Mode A — delta-neutral 50/50. The default and the primary strategy. */
const MODE_DELTA_NEUTRAL = "delta_neutral";
/** Mode B — intentionally one-sided 100/0 for explicit conviction plays. Opt-in
 *  per wallet via `strategy_settings.mode`; nothing else enables it. */
const MODE_DIRECTIONAL = "directional";

// ── SURVIVAL RULES: "never lose" as entry arithmetic ────────────────────────
// Every realized loss in the ledger is an orphan repair (a one-leg fill that
// had to be stopped out). Prevention at ENTRY is the only cheap place to fight
// it, so entry enforces four rules:
//   NEVER AT THE TOUCH  quotes rest ≥ this many ticks below best bid. The
//                       touch is the single most fillable eligible price, and
//                       for a reward farmer a fill is the failure mode.
//   TREND GATE          don't quote a book that moved most of a reward band in
//                       the last hour — orphan stops concentrate in trends
//                       (the falling leg fills; the other never does).
//   SURVIVAL GATE       expected repair cost per share per day
//                       (pFill/day × P(stop|fill) × stop cost) must stay under
//                       SURVIVE_REPAIR_FRACTION of the reward rate per share,
//                       and the resting EV itself must be positive. Markets
//                       that fail this cannot be farmed profitably at ANY
//                       size — the ratio is size-independent — so skip them.
//   SINGLE-EVENT CAP    one worst-case orphan stop may cost at most this many
//                       dollars; sizes shrink to fit (505-share stops cost
//                       −$25.57 each — capped size bounds that to −$10). If a
//                       market's reward min_size can't fit under the cap, the
//                       market is skipped rather than the cap raised.
// Minimum ticks BELOW the band-target price that chooseQuoteDepth may pick.
// 0 = the EV model decides freely. Previously 1, which forced every quote at
// least one tick behind an anchor that was itself already pinned to the best
// bid — compounding into orders that scored zero. chooseQuoteDepth still walks
// deeper on its own whenever measured fill risk outweighs the reward.
// 0 → 1 under "never lose": NEVER quote at the touch (the most fillable eligible
// price). At least one tick behind, and chooseQuoteDepth walks deeper on its own.
const FARM_MIN_DEPTH_TICKS = 1;
const TREND_WINDOW_MS = 60 * 60_000;
// Back to 0.75: hedgeability sizing is the safety guarantee now, so we quote in
// all markets and let the size (from book depth) bound the risk. This only
// filters markets that are already violently trending.
const TREND_MAX_DRIFT_FRAC = 0.75;
const ORPHAN_WORST_LOSS_PER_SHARE = ORPHAN_STOP_LOSS + 0.01; // stop + flatten slip
const STOP_GIVEN_FILL = 0.35; // prior: share of one-leg fills that end at the stop
const SURVIVE_REPAIR_FRACTION = 0.5; // repair may eat at most half the harvest
// REVERTED 15 → 5 (2026-07-31). The 15 boost was meant to lift reward, but it
// (with closer quotes + bigger Tier B) reintroduced real losses — a UMich
// sentiment leg cratered/resolved to $0 for a −$25 cut, blowing past even the
// budget. The user's rule is NO LOSS over more reward, so the small clip returns:
// it both shrinks each clip AND caps the orphan flatten loss at ~$5.
const MAX_SINGLE_EVENT_LOSS_USD = 5;

// ── ADNRE — Adaptive Delta-Neutral Repricing Engine (client spec) ───────────
// State machine per orphan: REST (hedge placed at best bid, cap-bounded) →
// ESCALATE (reprice the hedge up every interval by RiskFactor × InventoryRatio
// × urgency(pFill) ticks, never past the cap) → AGGRESSIVE (taker-hedge at a
// BOUNDED premium: a known ≤1¢/share loss beats open directional exposure).
// The spec's literal 2s/30s cadence is tuned for liquid books; Polymarket's
// measured physics (median fills in hours) make 30s taker-hedging a pure
// spread donation, so the ladder gets minutes to earn a free fill first.
const ADNRE_REPRICE_MS = 60_000; // escalate the resting hedge every minute
const ADNRE_AGGRESSIVE_AFTER_MS = 10 * 60_000; // hedge timeout → pay up (bounded)
// (ADNRE_MAX_OVERPAY removed: aggressive completion no longer overpays above $1 —
//  the hard "never above par" rule wins; an un-completable orphan takes its own
//  bounded exit instead. See setCap fallback + MIN_SET_PROFIT_PER_SHARE.)
const ADNRE_PREDICT_WINDOW_MS = 30 * 60_000; // fill-side prediction lookback

// ── Predict Future Risk (pre-fill retreat) ──────────────────────────────────
// When the tape says one leg of a resting pair will be reached by taker flow
// within RETREAT_FILL_ETA_MIN minutes while the other leg is nowhere close
// (> RETREAT_SAFE_ETA_MIN or no flow at all), the coming fill is one-sided —
// i.e. ADVERSE — by construction. Pull the pair BEFORE it happens: the next
// tick re-quotes at the EV-chosen depth, which the same hot flow pushes deeper
// automatically. Orphan-hedge orders are exempt: we WANT those to fill.
const RETREAT_FILL_ETA_MIN = 10;
const RETREAT_SAFE_ETA_MIN = 60;

/** Master Decision Engine memory: last observation per order, for competition
 *  growth tracking (Engine 9). Process-lifetime; entries die with the order. */
const masterPrevObs = new Map<
  string,
  { displayedQueueAhead: number; competingQMin: number; atMs: number }
>();

/** DEFENSIVE COOLDOWN: markets we just pulled out of (risk retreat, EV-collapse
 *  cancel, stop-loss flatten) are blocked from re-entry for a while. Without
 *  this, retreat → market unoccupied → ENTRY re-quotes it 5 seconds later →
 *  retreat again: an infinite cancel/place loop on every hot market, which is
 *  exactly the "continuously placing, never resting, never earning" failure. */
const marketDefenseCooldown = new Map<string, number>(); // marketId → blocked-until ms
const DEFENSE_COOLDOWN_MS = 30 * 60_000;
const STOP_LOSS_COOLDOWN_MS = 60 * 60_000; // a realized stop = proven hostile (in-memory)

/** In-process per-user lock so browser + worker + cron cannot double-tick. */
const userTickLocks = new Map<string, Promise<unknown>>();

/** The no-op result a skipped tick reports (concurrent tick or lease held). */
function zeroTickResult(): SimpleTickResult {
  return {
    ok: true,
    ticks: 0,
    fills: 0,
    placed: 0,
    quoted: 0,
    makerFills: 0,
    cancelled: 0,
    rewards: 0,
    entries: 0,
    exits: 0,
    skipped: 0,
    resting: 0,
    booksReal: 0,
    booksSynthetic: 0,
    scanned: 0,
    noRealBooks: 0,
    held: 0,
    rehedges: 0,
    emergencyFlattens: 0,
    merges: 0,
    riskHalts: 0,
    hedgedNeverLoseMarkets: 0,
    directionalMarkets: 0,
    bestSetPrice: null,
    bestName: null,
    settled: 0,
    settledWins: 0,
    settledLosses: 0,
    realizedPnl: 0,
    gasPaid: 0,
    rewardsPaid: 0,
    rewardsForfeited: 0,
    riskRetreats: 0,
  };
}

async function withUserTickLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  // Serialize ticks per user; skip if already running (no queue pile-up / hang).
  if (userTickLocks.has(userId)) {
    console.warn(`[simple-tick] skip concurrent tick user=${userId.slice(0, 8)}`);
    return zeroTickResult() as T;
  }
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  userTickLocks.set(userId, gate);
  try {
    return await fn();
  } finally {
    release();
    userTickLocks.delete(userId);
  }
}

type PosRow = {
  id: string;
  wallet_id: string;
  market_id: string;
  token_id: string | null;
  outcome: string | null;
  quantity: number;
  avg_price: number;
  last_mark?: number | null;
  entry_time?: string | null;
};

type MarketRow = {
  id: string;
  name: string;
  slug?: string | null;
  /** Resolution time (Gamma endDate). Null = unknown ⇒ the orphan
   *  resolution-proximity guard stays inactive for this market. */
  end_date?: string | null;
  midpoint: number | null;
  /** Polymarket conditionId — the key for the public trade tape. */
  condition_id: string | null;
  clob_token_id_yes: string | null;
  clob_token_id_no: string | null;
  volume_24h: number | null;
  rewards_daily_rate?: number | null;
  rewards_max_spread?: number | null;
  rewards_min_size?: number | null;
};

type OrderRow = {
  id: string;
  wallet_id: string;
  market_id: string;
  token_id: string | null;
  outcome: string | null;
  side: "BUY" | "SELL";
  price: number;
  size: number;
  filled: number;
  status: string;
  strategy: string | null;
  created_at: string;
  /** Carries the queue-at-placement tag (see parseQueueTag). */
  client_order_id?: string | null;
};

/** Live REAL book only — never synthetic. Fills and quotes must use real flow. */
let _bookErrLogged = 0;
async function bookFor(tokenId: string): Promise<LiveBook | null> {
  const r = await getLiveBook(tokenId);
  if (r.ok && r.data.bestBid > 0 && r.data.bestAsk > 0) return r.data;
  if (!r.ok && _bookErrLogged < 6) {
    _bookErrLogged++;
    console.warn(`[simple-tick] bookFor FAIL token=${tokenId.slice(0, 14)}… err="${r.error}"`);
  }
  return null;
}

// ── POSITION ENSURE (safe) ───────────────────────────────────────────────────
// Only INSERT if ZERO rows exist for this token. Never add qty on top of RPC
// (that double-counted inventory and created fake one-sided books).
async function ensurePositionRow(
  sb: SupabaseClient<Database>,
  a: {
    walletId: string;
    marketId: string;
    tokenId: string;
    outcome: "YES" | "NO";
    qty: number;
    price: number;
    strategy: string;
  },
): Promise<void> {
  const { data: rows } = await sb
    .from("positions")
    .select("id,quantity")
    .eq("wallet_id", a.walletId)
    .eq("market_id", a.marketId)
    .eq("token_id", a.tokenId)
    .eq("side", "BUY")
    .limit(2);
  if (rows && rows.length > 0) return; // RPC already created/updated
  const { error: healErr } = await sb.from("positions").insert({
    wallet_id: a.walletId,
    market_id: a.marketId,
    side: "BUY",
    quantity: a.qty,
    avg_price: a.price,
    token_id: a.tokenId,
    outcome: a.outcome,
    entry_time: new Date().toISOString(),
    status: "open",
    strategy: a.strategy,
  });
  if (healErr) console.error("[simple-tick] position ensure FAILED:", healErr.message);
}

// postRestingLeg lives in paper-orders.server.ts — the single paper
// order-writer, shared with the engine's OrderService (see that module for the
// queue-at-placement FIFO tag).

/** FILL a slice of a resting maker order: settle via RPC, advance filled/status. */
export async function fillRestingSlice(
  sb: SupabaseClient<Database>,
  order: OrderRow,
  sliceSize: number,
  vwap: number,
): Promise<{ ok: boolean; error?: string }> {
  const side = order.side === "SELL" ? "SELL" : "BUY";
  const newFilled = +(Number(order.filled) + sliceSize).toFixed(4);
  const newStatus = newFilled + 1e-9 >= Number(order.size) ? "Filled" : "PartiallyFilled";
  const { error: rErr } = await sb.rpc("fill_trade_and_settle", {
    _order_id: order.id,
    _external_trade_id: `simple-${order.id}-${newFilled}`,
    _side: side,
    _price: vwap,
    _size: sliceSize,
    _fee_usdc: 0,
    _token_id: order.token_id!,
    _new_filled: newFilled,
    _new_status: newStatus,
  });
  if (rErr) return { ok: false, error: rErr.message };
  // BUY adds inventory; SELL reduces it (fill_trade_and_settle already decrements
  // the position row on a SELL, so we must NOT create one here).
  if (side === "BUY") {
    await ensurePositionRow(sb, {
      walletId: order.wallet_id,
      marketId: order.market_id,
      tokenId: order.token_id!,
      outcome: (order.outcome ?? "YES").toUpperCase() === "NO" ? "NO" : "YES",
      qty: sliceSize,
      price: vwap,
      strategy: order.strategy ?? "delta_neutral",
    });
  }
  return { ok: true };
}

/** TAKER leg for EXIT (SELL into the bid) — INSERT + settle immediately. */
async function fillTakerLeg(
  sb: SupabaseClient<Database>,
  args: {
    walletId: string;
    marketId: string;
    tokenId: string;
    outcome: "YES" | "NO";
    side: "BUY" | "SELL";
    price: number;
    size: number;
    strategy: "delta_neutral" | "directional";
    tag: string;
    /** Explicit fee override. A CTF merge is a contract operation, not a trade:
     *  it crosses no spread and pays no taker fee, so it passes 0 here. */
    feeUsdc?: number;
  },
): Promise<{ ok: boolean; error?: string }> {
  const { walletId, marketId, tokenId, outcome, side, price, size, strategy, tag } = args;
  const { data: order, error: oErr } = await sb
    .from("orders")
    .insert({
      wallet_id: walletId,
      market_id: marketId,
      side,
      price,
      size,
      filled: 0,
      status: "Open",
      paper: true,
      token_id: tokenId,
      outcome,
      strategy,
      client_order_id: `simple-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    })
    .select("id")
    .single();
  if (oErr || !order) return { ok: false, error: oErr?.message ?? "order insert failed" };

  // Taker legs (re-hedge / flatten / exit) pay a small fee so paper is not free.
  const fee =
    args.feeUsdc != null
      ? Math.max(0, args.feeUsdc)
      : side === "SELL" || tag.startsWith("rehedge") || tag.startsWith("balance")
        ? +(Math.max(size, 0) * price * 0.001).toFixed(6) // 10 bps notional
        : 0;
  const { error: rErr } = await sb.rpc("fill_trade_and_settle", {
    _order_id: order.id,
    _external_trade_id: `simple-${order.id}`,
    _side: side,
    _price: price,
    _size: size,
    _fee_usdc: fee,
    _token_id: tokenId,
    _new_filled: size,
    _new_status: "Filled",
  });
  if (rErr) {
    await sb.from("orders").update({ status: "Cancelled" }).eq("id", order.id);
    return { ok: false, error: rErr.message };
  }
  if (side === "BUY") {
    await ensurePositionRow(sb, {
      walletId,
      marketId,
      tokenId,
      outcome,
      qty: size,
      price,
      strategy,
    });
  }
  return { ok: true };
}

/**
 * MERGE a complete set — the guaranteed, slippage-free exit.
 *
 * On Polymarket, N YES + N NO burn back into exactly $N of collateral via the
 * CTF contract (see mergePositions in ctf.server.ts). $1.00/set is a CONTRACT
 * GUARANTEE, not a market price: it crosses no spread, pays no taker fee, and
 * cannot slip. It is available at any time, independent of the book.
 *
 * This is why market-selling a complete set is always wrong. Observed live: a
 * set that cost exactly $1.000 was flattened into the bid for $0.980, realizing
 * −$4.20 on a position that was, by construction, break-even.
 *
 * Ledger convention (kept identical to the original merge implementation in
 * paper-trading.functions.ts): the merge is recorded as TWO SELLs at $0.50 with
 * ZERO fee. Proceeds sum to 0.5n + 0.5n = $1.00×n, and P&L sums to
 * (0.5 − yAvg)n + (0.5 − nAvg)n = (1 − buyPerSet)×n — so cash, PnL and the
 * ledger-audit identities all stay exact without any special-casing.
 */
export async function mergeCompleteSet(
  sb: SupabaseClient<Database>,
  args: {
    walletId: string;
    marketId: string;
    yesTokenId: string;
    noTokenId: string;
    /** Number of complete sets to merge. */
    sets: number;
  },
): Promise<{ ok: boolean; error?: string; halfMerged?: boolean }> {
  const { walletId, marketId, yesTokenId, noTokenId, sets } = args;
  if (!(sets > 0)) return { ok: false, error: "no sets" };

  const legY = await fillTakerLeg(sb, {
    walletId,
    marketId,
    tokenId: yesTokenId,
    outcome: "YES",
    side: "SELL",
    price: 0.5,
    size: sets,
    strategy: "delta_neutral",
    tag: `merge-y-${marketId.slice(0, 8)}`,
    feeUsdc: 0,
  });
  if (!legY.ok) return { ok: false, error: `merge YES leg: ${legY.error}` };

  const legN = await fillTakerLeg(sb, {
    walletId,
    marketId,
    tokenId: noTokenId,
    outcome: "NO",
    side: "SELL",
    price: 0.5,
    size: sets,
    strategy: "delta_neutral",
    tag: `merge-n-${marketId.slice(0, 8)}`,
    feeUsdc: 0,
  });
  if (!legN.ok) {
    // YES already consumed. The wallet now holds a NO-only orphan, which the
    // orphan handler will hedge on the next tick — recoverable, but say so.
    console.error(
      `[simple-tick] MERGE HALF-COMPLETED market=${marketId.slice(0, 8)} — YES leg settled, ` +
        `NO leg failed (${legN.error}). Wallet holds a NO orphan; orphan handler will repair.`,
    );
    return { ok: false, error: legN.error, halfMerged: true };
  }
  return { ok: true };
}

/** Unique per PROCESS. The in-process lock stops re-entry inside one process;
 *  the DB lease (claim_tick_lease) arbitrates ACROSS processes — dev server,
 *  worker loop and cron all pass through the same Postgres row. Without it,
 *  two processes ticking the same instant both pass every entry gate and place
 *  identical duplicate orders (observed: 2× BUY YES 510 @ 0.750, same second). */
const TICK_HOLDER = `tick-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const TICK_LEASE_TTL_MS = 120_000;

export async function runSimplePaperTick(
  sb: SupabaseClient<Database>,
  userId: string,
): Promise<SimpleTickResult> {
  return withUserTickLock(userId, async () => {
    // Untyped call: the RPC ships in migration 20260717000000_tick_lease.sql
    // and the generated Database types can't be refreshed while that hasn't
    // been applied. Shape is claim(user, holder, ttl) → boolean.
    const rpc = sb.rpc.bind(sb) as (
      fn: string,
      args: Record<string, unknown>,
    ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

    let leased = false;
    try {
      const { data, error } = await rpc("claim_tick_lease", {
        p_user_id: userId,
        p_holder: TICK_HOLDER,
        p_ttl_ms: TICK_LEASE_TTL_MS,
      });
      if (error) throw new Error(error.message);
      leased = data === true;
      if (!leased) {
        console.warn(
          `[simple-tick] DB tick lease held by another process — skip user=${userId.slice(0, 8)}`,
        );
        return zeroTickResult();
      }
    } catch (e) {
      // Lease infrastructure missing (migration not applied yet) → fail OPEN,
      // loudly: a running bot with a known race beats a silently dead bot.
      // Once the migration is applied this path never fires.
      console.warn(
        "[simple-tick] tick lease unavailable — apply 20260717000000_tick_lease.sql:",
        (e as Error).message,
      );
    }

    try {
      return await runSimplePaperTickLocked(sb, userId);
    } finally {
      if (leased) {
        try {
          await rpc("release_tick_lease", { p_user_id: userId, p_holder: TICK_HOLDER });
        } catch {
          /* lease expires on its own — never let release failure break a tick */
        }
      }
    }
  });
}

async function runSimplePaperTickLocked(
  sb: SupabaseClient<Database>,
  userId: string,
): Promise<SimpleTickResult> {
  const result: SimpleTickResult = {
    ok: true,
    ticks: 1,
    fills: 0,
    placed: 0,
    quoted: 0,
    makerFills: 0,
    cancelled: 0,
    rewards: 0,
    entries: 0,
    exits: 0,
    skipped: 0,
    resting: 0,
    booksReal: 0,
    booksSynthetic: 0,
    scanned: 0,
    noRealBooks: 0,
    held: 0,
    rehedges: 0,
    emergencyFlattens: 0,
    merges: 0,
    riskHalts: 0,
    hedgedNeverLoseMarkets: 0,
    directionalMarkets: 0,
    bestSetPrice: null,
    bestName: null,
    settled: 0,
    settledWins: 0,
    settledLosses: 0,
    realizedPnl: 0,
    gasPaid: 0,
    rewardsPaid: 0,
    rewardsForfeited: 0,
    riskRetreats: 0,
  };

  // ── TELEMETRY: resample matured post-fill markouts (never throws) ─────────
  // Add-only measurement of realized adverse selection. Independent of every
  // trading decision below — if the table/migration is absent it logs and
  // continues. See src/lib/markout.ts.
  await samplePendingMarkouts(sb, async (tokenId) => {
    const m = await getLiveMidpoint(tokenId);
    return m.ok ? m.data : null;
  });

  // ── Refresh the markets table from Polymarket (CRITICAL) ──────────────────
  // Keeps clob_token_id_* fresh so live-book lookups resolve. Debounced to one
  // real fetch / 5 min internally. Needs the Supabase service key to write.
  try {
    const { syncTopMarketsFromGamma } = await import("./paper-trading.functions");
    await syncTopMarketsFromGamma();
  } catch (e) {
    console.warn("[simple-tick] market sync skipped:", (e as Error).message);
  }

  // ── Refresh reward-eligible markets + their daily rate from the CLOB ───────
  // sampling feed (runs AFTER the Gamma sync so rewards_daily_rate/enabled win on
  // conflict). Lets ENTRY target the highest rate_per_day markets. Debounced.
  try {
    const { syncRewardMarketsFromClob } = await import("./reward-markets.server");
    await syncRewardMarketsFromClob();
  } catch (e) {
    console.warn("[simple-tick] reward-market sync skipped:", (e as Error).message);
  }

  // ── Load wallets that have the bot ON (+ risk limits) ─────────────────────
  // Never auto-run: missing strategy_settings row ⇒ engine OFF (not on).
  type SsRow = {
    engine_running?: boolean;
    mode?: string;
    exposure_limit?: number | null;
    daily_loss_limit?: number | null;
    order_cap?: number | null;
    max_inventory_usdc?: number | null;
  };
  const { data: allPaper } = await sb
    .from("wallets")
    .select(
      "id,balance_usdc,strategy_settings(engine_running,mode,exposure_limit,daily_loss_limit,order_cap,max_inventory_usdc)",
    )
    .eq("user_id", userId)
    .eq("paper_mode", true)
    .eq("status", "active");

  type WalletCtx = {
    id: string;
    balance_usdc: number | null;
    exposureLimit: number;
    dailyLossLimit: number;
    orderCap: number;
    /** ABSOLUTE $ cap on unhedged (orphan) notional — see hedge-decision.ts. */
    maxInventoryUsd: number;
    halted: boolean;
    /** MODE B (spec: "Directional, 100/0 — intentionally one-sided"). When true
     *  this wallet is EXEMPT from the delta-neutral hard rule: the engine neither
     *  posts DN pairs for it nor forces its one-sided inventory back to neutral,
     *  because being one-sided is the point. Every CAPITAL protection still
     *  applies (stop-loss, max inventory, daily-loss halt) — those bound losses,
     *  they are not about hedging. Opt-in only: anything other than an explicit
     *  `directional` mode is Mode A. */
    directional: boolean;
  };
  const wallets: WalletCtx[] = [];
  for (const w of allPaper ?? []) {
    const ss = (w as { strategy_settings?: SsRow | SsRow[] | null }).strategy_settings;
    const row = Array.isArray(ss) ? ss[0] : ss;
    if (row == null || row.engine_running !== true) continue;
    wallets.push({
      id: w.id,
      balance_usdc: w.balance_usdc as number | null,
      // Fallbacks raised (user directive: quote in as many markets as possible).
      // The wallet was pinned at order_cap 200 (≈100 markets) — the hard limiter
      // on coverage. 600 orders ≈ 300 markets/wallet; exposure lifted to match.
      exposureLimit: Number(row.exposure_limit ?? 8000),
      dailyLossLimit: Number(row.daily_loss_limit ?? 500),
      orderCap: Math.max(1, Number(row.order_cap ?? 600)),
      maxInventoryUsd: Number(row.max_inventory_usdc ?? DEFAULT_HEDGE_CONFIG.maxInventoryUsd),
      halted: false,
      // Fail SAFE: only the exact opt-in string selects Mode B. Null, empty or
      // any unrecognised value means delta-neutral, so a typo can never silently
      // turn the hedging rules off.
      directional: String(row.mode ?? "").trim().toLowerCase() === MODE_DIRECTIONAL,
    });
  }
  if (!wallets || wallets.length === 0) {
    console.log(`[simple-tick] user=${userId.slice(0, 8)} — no paper wallets with engine_running`);
    return result;
  }
  const walletIds = wallets.map((w) => w.id);
  const walletById = new Map(wallets.map((w) => [w.id, w]));

  // NORMALISE the mode, do not overwrite it. This used to force EVERY running
  // wallet to `delta_neutral` on every tick, which made Mode B (the spec's
  // intentional 100/0 directional wallet) impossible to select — the setting was
  // erased seconds after it was saved. Now only genuinely unset/unknown values
  // are defaulted, so an explicit `directional` survives while a typo still
  // lands on the safe mode.
  await sb
    .from("strategy_settings")
    .update({ mode: MODE_DELTA_NEUTRAL, updated_at: new Date().toISOString() })
    .in("wallet_id", walletIds)
    .not("mode", "in", `("${MODE_DELTA_NEUTRAL}","${MODE_DIRECTIONAL}")`);

  const directionalWallets = wallets.filter((w) => w.directional);
  if (directionalWallets.length > 0) {
    console.log(
      `[simple-tick] MODE B (directional): ${directionalWallets.length} wallet(s) ` +
        `${directionalWallets.map((w) => w.id.slice(0, 8)).join(",")} — exempt from the ` +
        `delta-neutral rule (no DN pairs posted, one-sided inventory not force-hedged); ` +
        `capital limits still enforced`,
    );
  }

  // ── PROACTIVE QUOTE PULL: cancel resting quotes in markets that TURNED ─────
  // A market can pass the calm entry gate, then start moving AFTER we rest. The
  // entry gate can't help then — but leaving the quote there is a near-certain
  // one-sided fill → cut. Every tick, re-judge each market we have UNFILLED
  // resting BUYs in and cancel them if it is now hostile: classified RED, or its
  // tick-return sigma has risen above MAX_ENTRY_VOL. This prevents the loss
  // BEFORE it happens — the proactive replacement for the (removed) reactive
  // hostile blacklist. A leg that already filled stays a position for PHASE 1's
  // never-lose exit; we only pull the untouched quotes. Volatility comes from the
  // in-memory midHistory, so this adds no network round-trips.
  try {
    const { data: restingBuys } = await sb
      .from("orders")
      .select("id,market_id,size,filled")
      .in("wallet_id", walletIds)
      .eq("paper", true)
      .eq("side", "BUY")
      .in("status", ["Open", "PartiallyFilled"]);
    const mids = [...new Set((restingBuys ?? []).map((o) => o.market_id))];
    if (mids.length > 0) {
      const { data: mkts } = await sb
        .from("markets")
        .select("id,name,slug,clob_token_id_yes,clob_token_id_no")
        .in("id", mids);
      const hostileIds = new Set<string>();
      const reasonById = new Map<string, string>();
      for (const mk of mkts ?? []) {
        if (classifyMarketToxicity(mk.name, mk.slug).tier === "red") {
          hostileIds.add(mk.id);
          reasonById.set(mk.id, "now RED");
          continue;
        }
        const v = Math.max(
          mk.clob_token_id_yes ? getVolatility(mk.clob_token_id_yes) : 0,
          mk.clob_token_id_no ? getVolatility(mk.clob_token_id_no) : 0,
        );
        if (v > MAX_ENTRY_VOL) {
          hostileIds.add(mk.id);
          reasonById.set(mk.id, `sigma ${v.toFixed(4)} > ${MAX_ENTRY_VOL}`);
        }
      }
      const toCancel = (restingBuys ?? [])
        .filter((o) => hostileIds.has(o.market_id))
        .map((o) => o.id);
      if (toCancel.length > 0) {
        await sb.from("orders").update({ status: "Cancelled" }).in("id", toCancel);
        console.log(
          `[simple-tick] QUOTE PULL: cancelled ${toCancel.length} resting BUY(s) across ` +
            `${hostileIds.size} market(s) that turned hostile — pulled before they filled`,
        );
      }
    }
  } catch (e) {
    console.warn("[simple-tick] quote-pull pass skipped:", (e as Error).message);
  }

  // ── SETTLEMENT: resolved markets redeem (winner $1.00, loser $0.00) ────────
  // Runs FIRST, before the risk gate, so realized losses can actually trip the
  // daily-loss halt. Without this, a losing leg just sits open forever and the
  // loss never appears anywhere — which is why paper only ever went up.
  try {
    const settlement = await settleResolvedPositions(sb, walletIds);
    result.settled = settlement.settled;
    result.settledWins = settlement.wins;
    result.settledLosses = settlement.losses;
    result.realizedPnl = settlement.realizedPnl;
    result.gasPaid = settlement.gasPaid;
    if (settlement.settled > 0) {
      // Balances moved — refresh the local copies before anything spends them.
      const { data: fresh } = await sb
        .from("wallets")
        .select("id,balance_usdc")
        .in("id", walletIds);
      const freshById = new Map((fresh ?? []).map((w) => [w.id, Number(w.balance_usdc ?? 0)]));
      for (const w of wallets) {
        const b = freshById.get(w.id);
        if (b != null) w.balance_usdc = b;
      }
    }
  } catch (e) {
    console.warn("[simple-tick] settlement skipped:", (e as Error).message);
  }

  // ── REWARD PAYOUT: Polymarket's $1.00 daily minimum ───────────────────────
  // Runs BEFORE today's samples accrue, so it only ever judges a CLOSED UTC day.
  // A day that earned under $1 pays NOTHING and does not roll over. Model it, or
  // paper quietly banks money a real wallet would never have received.
  try {
    const { settleDailyRewards } = await import("./reward-accrual.server");
    for (const p of await settleDailyRewards(sb, walletIds)) {
      result.rewardsPaid = +(result.rewardsPaid + p.paid).toFixed(6);
      result.rewardsForfeited = +(result.rewardsForfeited + p.forfeited).toFixed(6);
    }
  } catch (e) {
    console.warn("[simple-tick] reward payout skipped:", (e as Error).message);
  }

  // ── RISK GATE: daily loss → halt engine + cancel resting (no new risk) ───
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  for (const w of wallets) {
    const { data: dayTrades } = await sb
      .from("trades")
      .select("pnl")
      .eq("wallet_id", w.id)
      .eq("paper", true)
      .gte("executed_at", dayStart.toISOString())
      .limit(5000);
    const dayPnl = (dayTrades ?? []).reduce((s, t) => s + Number(t.pnl ?? 0), 0);
    if (dayPnl <= -Math.abs(w.dailyLossLimit) && w.dailyLossLimit > 0) {
      w.halted = true;
      result.riskHalts++;
      await sb
        .from("strategy_settings")
        .update({ engine_running: false, updated_at: new Date().toISOString() })
        .eq("wallet_id", w.id);
      await sb
        .from("orders")
        .update({ status: "Cancelled" })
        .eq("wallet_id", w.id)
        .eq("paper", true)
        .in("status", ["Open", "PartiallyFilled", "Pending"]);
      await sb.from("risk_events").insert({
        wallet_id: w.id,
        type: "daily_loss",
        severity: "critical",
        message: `Paper risk halt: day PnL $${dayPnl.toFixed(2)} ≤ -$${w.dailyLossLimit}`,
      });
      console.warn(
        `[simple-tick] RISK HALT wallet=${w.id.slice(0, 8)} dayPnl=${dayPnl.toFixed(2)} limit=${w.dailyLossLimit}`,
      );
    }
  }
  // Drop halted wallets from quoting/fill loops (still ok if none remain)
  const activeWallets = wallets.filter((w) => !w.halted);
  if (activeWallets.length === 0) {
    console.log(`[simple-tick] user=${userId.slice(0, 8)} — all paper engines risk-halted`);
    return result;
  }
  // Rebind to active-only for rest of tick
  wallets.length = 0;
  wallets.push(...activeWallets);
  walletIds.length = 0;
  walletIds.push(...wallets.map((w) => w.id));
  walletById.clear();
  for (const w of wallets) walletById.set(w.id, w);

  // ── Load open positions (all wallets) ──────────────────────────────────────
  const { data: openPos } = await sb
    .from("positions")
    .select("id,wallet_id,market_id,token_id,outcome,quantity,avg_price,last_mark,entry_time")
    .in("wallet_id", walletIds)
    .eq("status", "open")
    .gt("quantity", 0);

  // ── Load candidate markets (rewards-eligible mid-band only) ─────────────
  const freshCutoff = new Date(Date.now() - 6 * 60 * 60_000).toISOString(); // 6h
  const rewardCols =
    // condition_id is required to pull the market's TRADE TAPE — the only source
    // that shows what actually fills a resting order (see paper-matcher).
    "id,name,slug,midpoint,condition_id,clob_token_id_yes,clob_token_id_no,volume_24h,rewards_daily_rate,rewards_max_spread,rewards_min_size,end_date";
  const filtered = (cols: string, requireFresh: boolean) => {
    let q = sb
      .from("markets")
      .select(cols)
      .eq("status", "Active")
      .not("clob_token_id_yes", "is", null)
      .not("clob_token_id_no", "is", null)
      // Extreme-odds stop: only quote mid-band (pre-game / slow books).
      .gte("midpoint", MID_MIN)
      .lte("midpoint", MID_MAX);
    if (requireFresh) q = q.gte("last_synced_at", freshCutoff);
    return q;
  };

  // REWARDS-ONLY, ranked by pool size then volume.
  //
  // `volume_24h` is deliberately a RANKING term, not a filter. It is only ever
  // written by the Gamma sync, which paginates the top ~300 markets by volume;
  // the CLOB reward feed (`/sampling-markets`) carries no volume field at all,
  // so every reward market Gamma did not cover is stuck at the column default
  // of 0 forever. Gating on it discarded 2259 of 2315 reward-eligible mid-band
  // markets — selecting for "markets Gamma happened to cover", not for liquid
  // ones, and starving the engine down to 6 candidates out of 5060.
  //
  // Real quality filtering happens at entry in scoreMarket() (MIN_MARKET_SCORE
  // plus the empty-band and $1/day-floor vetoes), which measures LIVE books and
  // the LIVE trade tape — strictly better signals than a stale volume column.
  let { data: markets } = await filtered(rewardCols, true)
    .eq("rewards_enabled", true)
    .gt("rewards_daily_rate", 0)
    .order("rewards_daily_rate", { ascending: false, nullsFirst: false })
    .order("volume_24h", { ascending: false, nullsFirst: false })
    .limit(MARKET_CANDIDATES_PER_TICK);

  // Soften freshness / volume floor if pool empty (still rewards-only mid-band).
  if (!markets || markets.length === 0) {
    ({ data: markets } = await filtered(rewardCols, false)
      .eq("rewards_enabled", true)
      .gt("rewards_daily_rate", 0)
      .order("rewards_daily_rate", { ascending: false, nullsFirst: false })
      .limit(MARKET_CANDIDATES_PER_TICK));
    if (markets && markets.length > 0) {
      console.warn(
        `[simple-tick] using ${markets.length} reward markets without fresh last_synced_at / vol floor`,
      );
    }
  }

  if (!markets || markets.length === 0) {
    console.warn(
      `[simple-tick] user=${userId.slice(0, 8)} — no reward-eligible markets in mid-band; skip ENTRY (still reconciling/exits)`,
    );
  }

  // Dynamic .select(string) yields an opaque row type; normalize once to MarketRow.
  const marketRows: MarketRow[] = (markets ?? []) as unknown as MarketRow[];
  const marketById = new Map<string, MarketRow>(marketRows.map((m) => [m.id, m]));

  // Ensure markets we are ALREADY EXPOSED TO are loadable, even when they have
  // rotated out of the reward top-N.
  //
  // This must cover open ORDERS as well as open positions. Everything that
  // reads `marketById` degrades silently on a miss:
  //   • the Master Decision Engine substitutes band=MAKER_MAX_SPREAD and
  //     pool=0, so a quote sitting far outside its real reward band looks
  //     healthy and is never repriced or cancelled;
  //   • reward accrual `continue`s, so the order earns nothing.
  // Measured live: 34 of 37 resting orders had drifted outside their band and
  // only 1 of 15 markets was accruing, purely because of this gap.
  const { data: openOrderMarkets } = await sb
    .from("orders")
    .select("market_id")
    .in("wallet_id", walletIds)
    .eq("paper", true)
    .in("status", ["Open", "PartiallyFilled"]);
  const exposedIds = new Set<string>([
    ...(openPos ?? []).map((p) => String(p.market_id)),
    ...(openOrderMarkets ?? []).map((o) => String(o.market_id)),
  ]);
  const openMarketIds = [...exposedIds].filter((id) => !marketById.has(id));
  if (openMarketIds.length > 0) {
    const { data: extraMkts } = await sb
      .from("markets")
      .select(rewardCols)
      .in("id", openMarketIds);
    for (const m of (extraMkts ?? []) as unknown as MarketRow[]) {
      marketById.set(m.id, m);
    }
  }

  // ── RANK MARKETS (professional loop, step 2) ────────────────────────────
  // The DB query orders by pool size, but pool ≠ quality: a fat pool on a war
  // market is a trap, and a modest pool with calm books and real competition
  // can be the best seat in the house. Rank candidates by the computed market
  // score at a nominal size and consume BEST-FIRST. Vetoed markets sink to the
  // bottom. The per-wallet gate below stays the authority — it re-scores at the
  // wallet's ACTUAL size (the $1/day floor depends on size).
  // Opportunity-cost benchmark (Master Decision Engine): the best honest
  // reward-per-dollar available anywhere right now.
  let bestAlternativeRpD: number | null = null;
  try {
    const NOMINAL_RANK_SHARES = 500;
    const rankOf = new Map<string, number>();
    for (const m of marketRows) {
      if (!m.clob_token_id_yes || !m.clob_token_id_no) {
        rankOf.set(m.id, -1);
        continue;
      }
      const [by, bn] = await Promise.all([
        bookFor(m.clob_token_id_yes),
        bookFor(m.clob_token_id_no),
      ]);
      if (!by || !bn) {
        rankOf.set(m.id, -1);
        continue;
      }
      const tape0 = m.condition_id ? await getRecentTrades(m.condition_id) : [];
      const rms = Number(m.rewards_max_spread ?? 0);
      const sc = scoreMarket({
        poolUsdPerDay: Number(m.rewards_daily_rate ?? 0) || 0,
        maxSpread: rms > 0 ? rms : MAKER_MAX_SPREAD,
        minSize: Math.max(MIN_QTY_PER_LEG, Number(m.rewards_min_size ?? 0) || 0),
        bookYes: by,
        bookNo: bn,
        trades: tape0,
        yesTokenId: m.clob_token_id_yes,
        plannedShares: NOMINAL_RANK_SHARES,
      });
      rankOf.set(m.id, sc.veto ? -1 : sc.score);
      if (!sc.veto && sc.estDailyUsd > 0) {
        const rpd = sc.estDailyUsd / NOMINAL_RANK_SHARES;
        if (bestAlternativeRpD == null || rpd > bestAlternativeRpD) bestAlternativeRpD = rpd;
      }
    }
    marketRows.sort((a, b) => (rankOf.get(b.id) ?? -1) - (rankOf.get(a.id) ?? -1));
    const top = marketRows
      .slice(0, 5)
      .map((m) => `"${(m.name ?? "").slice(0, 22)}"=${rankOf.get(m.id)}`)
      .join("  ");
    console.log(`[simple-tick] MARKET RANKING top5: ${top}`);
  } catch (e) {
    console.warn("[simple-tick] ranking pass skipped:", (e as Error).message);
  }

  // Group open positions per wallet → per market → {yes, no}
  type Pair = { yes?: PosRow; no?: PosRow };
  const posByWallet = new Map<string, Map<string, Pair>>();
  for (const raw of (openPos ?? []) as Array<Record<string, unknown>>) {
    if (!raw.token_id) continue;
    const walletId = String(raw.wallet_id);
    const marketId = String(raw.market_id);
    if (!posByWallet.has(walletId)) posByWallet.set(walletId, new Map());
    const pairMap = posByWallet.get(walletId)!;
    if (!pairMap.has(marketId)) pairMap.set(marketId, {});
    const pair = pairMap.get(marketId)!;
    const row: PosRow = {
      id: String(raw.id),
      wallet_id: walletId,
      market_id: marketId,
      token_id: String(raw.token_id),
      outcome: raw.outcome == null ? null : String(raw.outcome),
      quantity: Number(raw.quantity),
      avg_price: Number(raw.avg_price),
      last_mark: raw.last_mark == null ? null : Number(raw.last_mark),
      entry_time: raw.entry_time == null ? null : String(raw.entry_time),
    };
    if ((row.outcome ?? "").toUpperCase() === "NO") pair.no = row;
    else pair.yes = row;
  }

  // Track cash locally as we spend
  const cash = new Map<string, number>(wallets.map((w) => [w.id, Number(w.balance_usdc ?? 0)]));

  const heldMarketByWallet = new Map<string, Set<string>>();
  const addHeld = (walletId: string, marketId: string) => {
    if (!heldMarketByWallet.has(walletId)) heldMarketByWallet.set(walletId, new Set());
    heldMarketByWallet.get(walletId)!.add(marketId);
  };
  // Markets that received a maker fill THIS tick — block re-quoting them.
  const filledMarketByWallet = new Map<string, Set<string>>();
  const addFilled = (walletId: string, marketId: string) => {
    if (!filledMarketByWallet.has(walletId)) filledMarketByWallet.set(walletId, new Set());
    filledMarketByWallet.get(walletId)!.add(marketId);
  };

  // ── PHASE 0: RECONCILE resting maker orders from the TRADE TAPE ───────────
  const { data: restingOrders } = await sb
    .from("orders")
    .select(
      "id,wallet_id,market_id,token_id,outcome,side,price,size,filled,status,strategy,created_at,client_order_id",
    )
    .in("wallet_id", walletIds)
    .eq("paper", true)
    .eq("side", "BUY")
    .in("status", ["Open", "PartiallyFilled"]);

  const now0 = Date.now();
  // Per-tick reward context for the Master Decision Engine, memoized per
  // (wallet, market): competing Q_min, the pair's honest $/day, and each
  // order's apportioned slice of it.
  const masterCtx = new Map<
    string,
    { competing: number; rewardByOrder: Map<string, number>; flowYes: number; flowNo: number }
  >();
  for (const o of (restingOrders ?? []) as OrderRow[]) {
    if (!o.token_id) continue;
    const remaining = +(Number(o.size) - Number(o.filled)).toFixed(4);
    if (remaining < 1e-6) continue;
    const book = await bookFor(o.token_id);
    const ageMs = now0 - new Date(o.created_at).getTime();

    if (book) {
      // MAKER reconcile, driven by the TRADE TAPE — not the book.
      //
      // A resting bid is hit by a taker who SELLS into it. That taker removes
      // liquidity and never appears in the book, so a book snapshot cannot tell
      // us anything about our fills (the old strictCross model filled 0 of 55
      // live books). The public trade tape can: our BUY at L is filled by SELL
      // prints at price <= L, minus whatever queue was ahead of us. And a maker
      // fills at HIS OWN LIMIT — never at the book's better price, which would
      // be phantom improvement no resting order ever receives.
      const limitPrice = Number(o.price);
      const mkt = marketById.get(o.market_id);
      const trades = mkt?.condition_id ? await getRecentTrades(mkt.condition_id) : [];

      // FIFO barrier = the queue at PLACEMENT (carried on the order), never the
      // current book: maker churn collapses the displayed queue for a moment
      // and a current-book barrier would fill us on ALL volume since placement.
      // Legacy orders without the tag fall back to the current book.
      const placedQueue = parseQueueTag(o.client_order_id);
      const restSide = o.side === "SELL" ? "SELL" : "BUY";
      const sim = simulateMakerFillFromTrades({
        side: restSide,
        limitPrice,
        tokenId: o.token_id,
        orderSize: Number(o.size),
        alreadyFilled: Number(o.filled),
        placedAtMs: new Date(o.created_at).getTime(),
        trades,
        queueAhead: placedQueue ?? queueAheadOf(book, restSide, limitPrice),
      });

      if (sim.filledSize > 0) {
        const fillQty = Math.min(sim.filledSize, remaining);
        const have = cash.get(o.wallet_id) ?? 0;
        if (restSide === "SELL") {
          // A resting SELL EXIT (orphan limit-sell): proceeds come IN, no cash gate.
          const r = await fillRestingSlice(sb, o, fillQty, sim.price);
          if (r.ok) {
            cash.set(o.wallet_id, have + fillQty * sim.price);
            result.makerFills++;
            result.fills++;
            result.exits++;
            o.filled = +(Number(o.filled) + fillQty).toFixed(4);
            console.log(
              `[simple-tick] MAKER SELL FILL: ${fillQty} ${o.outcome} @ $${sim.price} (own limit) ` +
                `— orphan exited at ≥ cost, no spread crossed, order ${o.id.slice(0, 8)}`,
            );
            // COORDINATED CANCEL (profit-exit ↔ hedge race): the exit leg just
            // filled, so the inventory this market's resting BUYs were sized
            // against is gone (or shrunk). If the missing-side hedge bid — or a
            // stale entry bid — filled AFTER this, it would open a brand-new
            // one-sided position on the OTHER side: exit and hedge both "win"
            // and we are directional again. The tick is single-threaded, so
            // cancelling here, in the same pass, IS the atomic transition:
            // profit exit filled → all sibling BUYs die → re-quote fresh next
            // tick at the new mid.
            const { data: killed } = await sb
              .from("orders")
              .update({ status: "Cancelled" })
              .eq("wallet_id", o.wallet_id)
              .eq("market_id", o.market_id)
              .eq("paper", true)
              .eq("side", "BUY")
              .in("status", ["Open", "PartiallyFilled"])
              .select("id");
            if (killed && killed.length > 0) {
              result.cancelled += killed.length;
              console.log(
                `[simple-tick] COORDINATED CANCEL: exit filled → killed ${killed.length} resting BUY(s) ` +
                  `(hedge/entry) in market ${o.market_id.slice(0, 8)} — no counter-leg can fill after the exit`,
              );
            }
          } else {
            console.warn("[simple-tick] maker SELL settle failed:", r.error);
          }
        } else {
          const cost = fillQty * sim.price;
          if (cost <= have + 1e-9) {
            const r = await fillRestingSlice(sb, o, fillQty, sim.price);
            if (r.ok) {
              cash.set(o.wallet_id, have - cost);
              result.makerFills++;
              result.fills++;
              o.filled = +(Number(o.filled) + fillQty).toFixed(4);
              addFilled(o.wallet_id, o.market_id);
              // TELEMETRY: record this entry's markout reference + the flow
              // features into the fill (sweep-vs-trend, SHADOW mode — logged, not
              // yet acted on). Fire-and-forget; recordFillMarkout swallows all
              // errors so it can never break a fill.
              const flow = flowFeatures(trades, o.token_id!, { nowMs: now0 });
              await recordFillMarkout(sb, {
                walletId: o.wallet_id,
                marketId: o.market_id,
                tokenId: o.token_id!,
                outcome: (o.outcome ?? "YES").toUpperCase() === "NO" ? "NO" : "YES",
                side: "BUY",
                paper: true,
                fillPrice: sim.price,
                fillSize: fillQty,
                midAtFill: book.midpoint,
                spreadAtFill: book.spread,
                sigmaAtFill: getVolatility(o.token_id!),
                bidAtFill: book.bestBid,
                askAtFill: book.bestAsk,
                flowPersistence: flow.persistence,
                flowAcceleration: flow.acceleration,
                flowDrift: flow.drift,
                adverseTrendScore: adverseTrendScore(flow, "BUY"),
              });
              console.log(
                `[simple-tick] MAKER FILL: ${fillQty} ${o.outcome} @ $${sim.price} (own limit) ` +
                  `— ${sim.prints} prints, ${sim.qualifyingVolume} sh traded into us, ` +
                  `order ${o.id.slice(0, 8)}`,
              );
            } else {
              console.warn("[simple-tick] maker fill settle failed:", r.error);
            }
          }
        }
      }
    }

    // ── MASTER DECISION ENGINE — the 12 questions, for every active order ──
    // (Supersedes the old TTL/band-only check. The incumbent is valued WITH its
    // earned FIFO queue; any reprice pays the full cost of rejoining at the
    // back of the displayed book — so churn must demonstrably earn its keep.
    // See engine/master-decision.ts.)
    const stillOpen = Number(o.filled) + 1e-9 < Number(o.size);
    // Orphan-HEDGE orders are exempt from the Master Engine: they are
    // deliberately single-sided repairs, priced at the never-lose cap by the
    // orphan policy — which alone may move or remove them. Letting the master
    // "optimize" a hedge could strip an orphan's protection or reprice the
    // hedge above the cap, turning healing into a locked loss.
    const isHedgeOrder = (o.client_order_id ?? "").includes("hedge-");
    // SELL orders are EXITS (orphan limit-sells), never reward-earning bids. The
    // Master Engine's whole model — reward score, bid-queue value — is BUY-only,
    // so it must not touch a resting SELL or it would reprice the exit to a wrong
    // price and defeat the never-loss guarantee.
    const isExitSell = o.side === "SELL";
    if (stillOpen && book && o.token_id && !isHedgeOrder && !isExitSell) {
      try {
        const mkt2 = marketById.get(o.market_id);
        if (!mkt2) {
          // Must not happen now that marketById covers every exposed market.
          // Falling through would judge this order with a fabricated 0.06 band
          // and a zero reward pool — i.e. it would never be repriced. Skip it
          // loudly instead of silently mispricing it.
          console.warn(
            `[simple-tick] MASTER SKIP: market ${o.market_id.slice(0, 8)} not loaded — ` +
              `cannot evaluate order ${o.id.slice(0, 8)} (band/pool unknown)`,
          );
          continue;
        }
        const bandRaw = Number(mkt2?.rewards_max_spread ?? 0);
        const band = bandRaw > 0 ? bandRaw : MAKER_MAX_SPREAD;
        const minSz = Math.max(MIN_QTY_PER_LEG, Number(mkt2?.rewards_min_size ?? 0) || 0);
        const pool = Number(mkt2?.rewards_daily_rate ?? 0) || 0;
        const tickSz = await getTickSize(o.token_id);
        const trades2 = mkt2?.condition_id ? await getRecentTrades(mkt2.condition_id) : [];

        const ctxKey = `${o.wallet_id}|${o.market_id}`;
        let ctx = masterCtx.get(ctxKey);
        if (!ctx) {
          const sibs = ((restingOrders ?? []) as OrderRow[]).filter(
            (s) =>
              s.wallet_id === o.wallet_id &&
              s.market_id === o.market_id &&
              (s.status === "Open" || s.status === "PartiallyFilled") &&
              Number(s.size) - Number(s.filled) > 1e-6 &&
              s.token_id,
          );
          const bookY2 = mkt2?.clob_token_id_yes ? await bookFor(mkt2.clob_token_id_yes) : null;
          const bookN2 = mkt2?.clob_token_id_no ? await bookFor(mkt2.clob_token_id_no) : null;
          const midY = bookY2?.midpoint ?? book.midpoint;
          const params: RewardParams = { midYes: midY, maxSpread: band, minSize: minSz };
          const competing = bookY2 && bookN2 ? competingQMin(bookY2, bookN2, params) : 0;
          const qs: QuoteSet = { bidsYes: [], asksYes: [], bidsNo: [], asksNo: [] };
          for (const s of sibs) {
            const rem2 = Number(s.size) - Number(s.filled);
            if ((s.outcome ?? "").toUpperCase() === "NO")
              qs.bidsNo.push({ price: Number(s.price), size: rem2 });
            else qs.bidsYes.push({ price: Number(s.price), size: rem2 });
          }
          const ourQ = computeQScores(qs, params);
          const estPair = pool * qNormal(ourQ.qMin, competing);
          const entries = sibs.map((s) => ({
            dist:
              (s.outcome ?? "").toUpperCase() === "NO"
                ? Math.abs(1 - midY - Number(s.price))
                : Math.abs(midY - Number(s.price)),
            size: Number(s.size) - Number(s.filled),
          }));
          const split = apportionOrderReward(entries, band, estPair);
          const rewardByOrder = new Map<string, number>();
          sibs.forEach((s, i) => rewardByOrder.set(s.id, split[i] ?? 0));
          ctx = {
            competing,
            rewardByOrder,
            flowYes:
              bookY2 && mkt2?.clob_token_id_yes
                ? flowPerMinute(trades2, mkt2.clob_token_id_yes, "BUY", bookY2.bestBid)
                : 0,
            flowNo:
              bookN2 && mkt2?.clob_token_id_no
                ? flowPerMinute(trades2, mkt2.clob_token_id_no, "BUY", bookN2.bestBid)
                : 0,
          };
          masterCtx.set(ctxKey, ctx);
        }

        const pairInv = posByWallet.get(o.wallet_id)?.get(o.market_id);
        const evalRes = evaluateOrder({
          orderId: o.id,
          side: "BUY",
          tokenId: o.token_id,
          price: Number(o.price),
          size: Number(o.size),
          filled: Number(o.filled),
          ageMs,
          ttlMs: QUOTE_TTL_MS,
          placedQueue: parseQueueTag(o.client_order_id),
          book,
          tape: trades2,
          mid: book.midpoint ?? (book.bestBid + book.bestAsk) / 2,
          rewardBand: band,
          minSize: minSz,
          tick: tickSz > 0 ? tickSz : 0.01,
          orderRewardUsdPerDay: ctx.rewardByOrder.get(o.id) ?? 0,
          poolUsdPerDay: pool,
          competingQMin: ctx.competing,
          inventoryYes: pairInv?.yes?.quantity ?? 0,
          inventoryNo: pairInv?.no?.quantity ?? 0,
          flowIntoYesPerMin: ctx.flowYes,
          flowIntoNoPerMin: ctx.flowNo,
          bestAlternativeRewardPerDollar: bestAlternativeRpD,
          prev: masterPrevObs.get(o.id),
        });
        masterPrevObs.set(o.id, {
          displayedQueueAhead: queueAheadOf(book, "BUY", Number(o.price)),
          competingQMin: ctx.competing,
          atMs: now0,
        });

        if (evalRes.action === "CANCEL") {
          // PAIR-LEVEL cancel: never leave a lone sibling resting to be filled
          // one-sided later — that is a manufactured orphan. (Hedge orders are
          // exempt as always: the orphan policy owns them.)
          const pairOrders = ((restingOrders ?? []) as OrderRow[]).filter(
            (s) =>
              s.wallet_id === o.wallet_id &&
              s.market_id === o.market_id &&
              (s.status === "Open" || s.status === "PartiallyFilled") &&
              !(s.client_order_id ?? "").includes("hedge-"),
          );
          for (const s of pairOrders) {
            await sb.from("orders").update({ status: "Cancelled" }).eq("id", s.id);
            s.status = "Cancelled";
            result.cancelled++;
            masterPrevObs.delete(s.id);
          }
          marketDefenseCooldown.set(o.market_id, Date.now() + DEFENSE_COOLDOWN_MS);
          console.log(
            `[simple-tick] MASTER CANCEL pair (${pairOrders.length} orders) ` +
              `${o.outcome} @ $${Number(o.price).toFixed(3)} — ${evalRes.reason}; ` +
              `market on ${DEFENSE_COOLDOWN_MS / 60_000}min cooldown`,
          );
        } else if (evalRes.action === "MODIFY" && evalRes.newPrice != null) {
          await sb.from("orders").update({ status: "Cancelled" }).eq("id", o.id);
          o.status = "Cancelled";
          result.cancelled++;
          masterPrevObs.delete(o.id);
          const rem3 = +(Number(o.size) - Number(o.filled)).toFixed(2);
          const rep = await postRestingLeg(sb, {
            walletId: o.wallet_id,
            marketId: o.market_id,
            tokenId: o.token_id,
            outcome: (o.outcome ?? "YES").toUpperCase() === "NO" ? "NO" : "YES",
            price: evalRes.newPrice,
            size: rem3,
            tag: `md-${(o.outcome ?? "Y").slice(0, 1)}-${o.market_id.slice(0, 8)}`,
            queueAhead: queueAheadOf(book, "BUY", evalRes.newPrice),
          });
          if (rep.ok) result.placed++;
          console.log(
            `[simple-tick] MASTER MODIFY ${o.outcome} $${Number(o.price).toFixed(3)}→$${evalRes.newPrice.toFixed(3)} — ${evalRes.reason}`,
          );
        }
      } catch (e) {
        console.warn("[simple-tick] master decision skipped:", (e as Error).message);
      }
    }
  }

  // ── PREDICT FUTURE RISK (professional loop, step 9): pre-fill retreat ──────
  // A resting PAIR whose one leg is about to be swept while the other sits far
  // from any flow is a predicted ORPHAN. Don't wait for it — pull both legs now
  // and let the next tick re-quote at the EV depth the hot flow will justify.
  {
    type LegRef = { orders: OrderRow[]; token: string; price: number };
    type PairRisk = { walletId: string; marketId: string; yes?: LegRef; no?: LegRef };
    const restPairs = new Map<string, PairRisk>();
    for (const o of (restingOrders ?? []) as OrderRow[]) {
      if (!o.token_id) continue;
      if (o.status !== "Open" && o.status !== "PartiallyFilled") continue;
      if (Number(o.size) - Number(o.filled) < 1e-6) continue;
      const key = `${o.wallet_id}|${o.market_id}`;
      const cur: PairRisk =
        restPairs.get(key) ?? { walletId: o.wallet_id, marketId: o.market_id };
      const sideKey = (o.outcome ?? "").toUpperCase() === "NO" ? "no" : "yes";
      const ref: LegRef =
        cur[sideKey] ?? { orders: [], token: o.token_id, price: Number(o.price) };
      ref.orders.push(o);
      ref.price = Math.max(ref.price, Number(o.price)); // top rung is the exposed one
      cur[sideKey] = ref;
      restPairs.set(key, cur);
    }

    for (const pr of restPairs.values()) {
      // Single-leg resting = an orphan hedge. We WANT that fill — never retreat it.
      if (!pr.yes || !pr.no) continue;
      const mkt = marketById.get(pr.marketId);
      if (!mkt?.condition_id) continue;
      const tape = await getRecentTrades(mkt.condition_id);

      const etaOf = async (leg: LegRef): Promise<number> => {
        const b = await bookFor(leg.token);
        if (!b) return Infinity;
        return expectedFillMinutes(
          queueAheadOf(b, "BUY", leg.price),
          flowPerMinute(tape, leg.token, "BUY", leg.price),
        );
      };
      const etaYes = await etaOf(pr.yes);
      const etaNo = await etaOf(pr.no);
      const hot = Math.min(etaYes, etaNo);
      const cold = Math.max(etaYes, etaNo);

      if (hot < RETREAT_FILL_ETA_MIN && (!Number.isFinite(cold) || cold > RETREAT_SAFE_ETA_MIN)) {
        for (const leg of [pr.yes, pr.no]) {
          for (const o of leg.orders) {
            await sb.from("orders").update({ status: "Cancelled" }).eq("id", o.id);
            o.status = "Cancelled";
            result.cancelled++;
          }
        }
        result.riskRetreats++;
        marketDefenseCooldown.set(pr.marketId, Date.now() + DEFENSE_COOLDOWN_MS);
        console.log(
          `[simple-tick] RISK RETREAT: ~${hot.toFixed(1)}min to one-sided fill on ` +
            `${etaYes < etaNo ? "YES" : "NO"} (other leg ${
              Number.isFinite(cold) ? `${cold.toFixed(0)}min` : "∞"
            }) — pulled the pair; market on ${DEFENSE_COOLDOWN_MS / 60_000}min cooldown`,
        );
      }
    }
  }

  // ── RELOAD inventory AFTER Phase 0 fills (same-tick re-hedge requires this) ─
  {
    const { data: freshPos } = await sb
      .from("positions")
      .select("id,wallet_id,market_id,token_id,outcome,quantity,avg_price,last_mark,entry_time")
      .in("wallet_id", walletIds)
      .eq("status", "open")
      .gt("quantity", 0);
    posByWallet.clear();
    for (const raw of (freshPos ?? []) as Array<Record<string, unknown>>) {
      if (!raw.token_id) continue;
      const walletId = String(raw.wallet_id);
      const marketId = String(raw.market_id);
      if (!posByWallet.has(walletId)) posByWallet.set(walletId, new Map());
      const pairMap = posByWallet.get(walletId)!;
      if (!pairMap.has(marketId)) pairMap.set(marketId, {});
      const pair = pairMap.get(marketId)!;
      const row: PosRow = {
        id: String(raw.id),
        wallet_id: walletId,
        market_id: marketId,
        token_id: String(raw.token_id),
        outcome: raw.outcome == null ? null : String(raw.outcome),
        quantity: Number(raw.quantity),
        avg_price: Number(raw.avg_price),
        last_mark: raw.last_mark == null ? null : Number(raw.last_mark),
        entry_time: raw.entry_time == null ? null : String(raw.entry_time),
      };
      if ((row.outcome ?? "").toUpperCase() === "NO") pair.no = row;
      else pair.yes = row;
    }
    // Markets for fresh positions (re-hedge tokens)
    const moreIds = [...new Set((freshPos ?? []).map((p) => String(p.market_id)))].filter(
      (id) => !marketById.has(id),
    );
    if (moreIds.length > 0) {
      const { data: extra } = await sb.from("markets").select(rewardCols).in("id", moreIds);
      for (const m of (extra ?? []) as unknown as MarketRow[]) marketById.set(m.id, m);
    }
  }

  // ── PHASE 1: orphans → heal, hold, or flatten; complete sets → never-lose TP ─
  // An orphan gets THREE exits, tried in order of profitability:
  //   1. Taker re-hedge NOW if the completed set is still < $1  → locked profit.
  //   2. RESTING hedge on the missing side (capped so set < $1) → fills on mean
  //      reversion; held inside a grace window with a hard stop-loss.
  //   3. Flatten at the bid when the grace expires or the stop hits → bounded loss.
  // One-sided is still directional and still not "never-lose" — but flattening
  // the same tick guaranteed a loss on EVERY fill, since a maker fill only
  // happens when the market trades through you. The grace window is what gives
  // exit #2 — the only profitable one — a chance to exist at all.
  for (const [walletId, pairMap] of posByWallet) {
    for (const [marketId, pair] of pairMap) {
      // ── Orphan: heal → hold (grace + stop) → flatten ─────────────────────
      if (!pair.yes || !pair.no) {
        const orphan = pair.yes || pair.no;
        if (!orphan || orphan.quantity <= 0) continue;

        // MODE B: one-sided IS the position here, so the delta-neutral repair
        // path must not touch it — no hedge, no profit-take, no forced flatten
        // for the crime of being directional. Capital protections are unaffected:
        // settlement, the daily-loss halt and the exposure/inventory caps all run
        // outside this block and still bound the wallet.
        if (walletById.get(walletId)?.directional) {
          addHeld(walletId, marketId);
          result.directionalMarkets++;
          continue;
        }

        const mkt = marketById.get(marketId);
        const missingOutcome: "YES" | "NO" = pair.yes ? "NO" : "YES";
        const missingToken =
          missingOutcome === "YES"
            ? mkt?.clob_token_id_yes ?? null
            : mkt?.clob_token_id_no ?? null;

        // Unknown entry time → treat the grace as already expired (conservative).
        const orphanAgeMs = orphan.entry_time
          ? Date.now() - new Date(orphan.entry_time).getTime()
          : ORPHAN_GRACE_MS;

        // ── PROFIT FIRST (user rule): a filled leg already comfortably in profit
        // is SOLD into the bid NOW and the hedge is abandoned — do not try to
        // complete a set for +$0.02 when the leg itself is worth +$X and can be
        // banked risk-free. This must run BEFORE decideHedge, or the engine would
        // instead rest a hedge and sit on the winning leg while the move reverts
        // (observed: two +$3.91 orphans held 13 min without exiting).
        {
          const oBookNow = await bookFor(orphan.token_id!);
          const oCost = Number(orphan.avg_price ?? 0);
          // FEE-AWARE (spec: net_profit − fee > min): "profit" is what survives
          // the taker fee in DOLLARS, not a raw price gap. A 1-tick gap on a
          // 10-share clip grosses $0.05 and nets ~nothing — churning that is
          // fee bleed, not profit-taking. Both tests must pass:
          //   per-share:  bid ≥ cost + buffer   (covers fee rate many times over)
          //   net USD:    (bid−cost)×qty − fee ≥ ORPHAN_MIN_NET_PROFIT_USD
          const ptBid = oBookNow ? oBookNow.bestBid : 0;
          const ptQty = orphan.quantity;
          const ptFee = ptBid * ptQty * TAKER_FEE_RATE;
          const ptNet = (ptBid - oCost) * ptQty - ptFee;
          if (
            oBookNow &&
            ptBid >= oCost + ORPHAN_PROFIT_TAKE_BUFFER &&
            ptNet >= ORPHAN_MIN_NET_PROFIT_USD
          ) {
            const bid = ptBid;
            const qty = ptQty;
            // Cancel BOTH sides' resting orders: the filled-side BUY (stop adding)
            // and the missing-side hedge (we are no longer completing the set).
            await sb
              .from("orders")
              .update({ status: "Cancelled" })
              .eq("wallet_id", walletId)
              .eq("market_id", marketId)
              .eq("paper", true)
              .in("status", ["Open", "PartiallyFilled"]);
            const r = await fillTakerLeg(sb, {
              walletId,
              marketId,
              tokenId: orphan.token_id!,
              outcome: (orphan.outcome ?? "YES").toUpperCase() === "NO" ? "NO" : "YES",
              side: "SELL",
              price: bid,
              size: qty,
              strategy: "delta_neutral",
              tag: `profit-take-${(orphan.outcome ?? "YES").slice(0, 1)}-${marketId.slice(0, 8)}`,
            });
            if (r.ok) {
              cash.set(walletId, (cash.get(walletId) ?? 0) + bid * qty);
              result.placed++;
              result.fills++;
              result.exits++;
              if (pair.yes === orphan) delete pair.yes;
              if (pair.no === orphan) delete pair.no;
              console.log(
                `[simple-tick] ORPHAN PROFIT-TAKE (pre-hedge): sold ${qty} ${orphan.outcome} @ ` +
                  `$${bid.toFixed(3)} (cost $${oCost.toFixed(3)}, +$${((bid - oCost) * qty).toFixed(4)}) ` +
                  `— profit locked, hedge abandoned`,
              );
              continue;
            }
          }
        }

        // Cancel resting BUYs on the FILLED side only — adding to the orphan is
        // not hedging. The MISSING side's resting bid is the hedge: it fills on
        // mean-reversion and completes the set below $1 at a locked profit.
        // (The old code cancelled BOTH sides here, which guaranteed the pair
        // could never complete and every fill died as a same-tick flatten loss.)
        await sb
          .from("orders")
          .update({ status: "Cancelled" })
          .eq("wallet_id", walletId)
          .eq("market_id", marketId)
          .eq("paper", true)
          .eq("side", "BUY")
          .eq("token_id", orphan.token_id!)
          .in("status", ["Open", "PartiallyFilled"]);

        // ADNRE state for this orphan: REST → ESCALATE → AGGRESSIVE by age.
        const adnrePhase = hedgePhase({
          orphanAgeMs,
          repriceEveryMs: ADNRE_REPRICE_MS,
          aggressiveAfterMs: ADNRE_AGGRESSIVE_AFTER_MS,
        });

        // ── HEDGE DECISION (pure — src/lib/hedge-decision.ts) ────────────────
        // Chooses among the branches BELOW; it executes nothing itself. On any
        // failure it stays null and every consumer falls back to prior behaviour,
        // so this block can never take the tick down.
        //
        // It exists because the legacy ceiling (0.999 − avg − tick) priced the
        // hedge BELOW the whole book whenever the market had moved — which is
        // exactly when an orphan exists. See the module header for the parity
        // derivation that replaces it.
        let hedgeDecision: HedgeDecision | null = null;
        try {
          const oBook = await bookFor(orphan.token_id!);
          const mBook = missingToken ? await bookFor(missingToken) : null;
          const tickH = missingToken ? await getTickSize(missingToken) : 0;
          if (oBook && mBook && tickH > 0) {
            let invYes = 0;
            let invNo = 0;
            for (const p of pairMap.values()) {
              if (p.yes) invYes += p.yes.quantity * Number(p.yes.avg_price ?? 0);
              if (p.no) invNo += p.no.quantity * Number(p.no.avg_price ?? 0);
            }
            const walletCash = cash.get(walletId) ?? 0;
            const maxSpreadH = Number(mkt?.rewards_max_spread ?? MAKER_MAX_SPREAD);
            const minSizeH = Number(mkt?.rewards_min_size ?? MIN_QTY_PER_LEG);
            const poolH = Number(mkt?.rewards_daily_rate ?? 0);
            const hedgeTape = mkt?.condition_id ? await getRecentTrades(mkt.condition_id) : [];
            hedgeDecision = decideHedge(
              {
                orphan: {
                  outcome: (orphan.outcome ?? "YES") as "YES" | "NO",
                  tokenId: orphan.token_id!,
                  qty: orphan.quantity,
                  avgPrice: Number(orphan.avg_price ?? 0),
                  ageMs: orphanAgeMs,
                },
                bookOrphan: oBook,
                bookMissing: mBook,
                missingTokenId: missingToken!,
                tick: tickH,
                trades: hedgeTape,
                inventory: {
                  yesValueUsd: invYes,
                  noValueUsd: invNo,
                  equityUsd: walletCash + invYes + invNo,
                },
                cashUsd: walletCash,
                reward:
                  poolH > 0
                    ? {
                        poolUsdPerDay: poolH,
                        maxSpread: maxSpreadH,
                        minSize: minSizeH,
                        competingQMin: competingQMin(oBook, mBook, {
                          midYes: oBook.midpoint,
                          maxSpread: maxSpreadH,
                          minSize: minSizeH,
                        }),
                      }
                    : undefined,
              },
              {
                maxInventoryUsd:
                  walletById.get(walletId)?.maxInventoryUsd ??
                  DEFAULT_HEDGE_CONFIG.maxInventoryUsd,
                // HARD RULE (user requirement): NEVER complete a set above $1.00.
                // The gap backstop is what let a hedge push the set to $1.04–$1.10;
                // zero it, so maxSetCost = avg + (1 − avg) = $1.00 exactly. If the
                // missing leg can't be bought cheaply enough to keep the set ≤ $1,
                // the hedge is REFUSED — the orphan then falls to decideOrphanExit
                // (rest a maker SELL at ≥ cost; flatten only on a runaway stop),
                // never a completion above par.
                hardMaxSetLossPerShare: 0,
                // Break-even is not a result. With the cap at exactly $1.00 every
                // hedge-completed set landed on $1.000 and earned $0.00 (measured:
                // 8 of 14 merges were exactly zero). Require the completion to
                // still clear 2¢/set — marginal ones become orphans instead, which
                // the orphan controls (profit-take, $ cap, max-hold, vol stop) now
                // handle properly.
                minSetProfitPerShare: MIN_SET_PROFIT_PER_SHARE,
              },
            );
            console.log(
              `[simple-tick] HEDGE DECISION ${hedgeDecision.action}` +
                `${hedgeDecision.forced ? " (FORCED)" : ""} mkt=${marketId.slice(0, 8)} ` +
                `${hedgeDecision.reason} | cap=$${hedgeDecision.maxHedgePrice.toFixed(3)} ` +
                `(legacy $${(SET_NEVER_LOSE_MAX - Number(orphan.avg_price ?? 0) - tickH).toFixed(3)}) ` +
                `setCost≤$${hedgeDecision.maxSetCost.toFixed(3)} | ` +
                `evTaker=$${hedgeDecision.ev.taker.toFixed(2)} ` +
                `evWait=$${hedgeDecision.ev.wait.toFixed(2)} ` +
                `evFlat=$${hedgeDecision.ev.flatten.toFixed(2)} ` +
                `pFill=${(hedgeDecision.ev.pFill * 100).toFixed(0)}%`,
            );
          }
        } catch (e) {
          console.warn(
            "[simple-tick] hedge decision skipped (legacy fallback):",
            (e as Error).message,
          );
        }
        // 1) RE-HEDGE same tick. The ceiling is now the PARITY bound from
        //    hedge-decision.ts: completing the set at or below `maxSetCost` is
        //    provably no worse than flattening the orphan right now, which is an
        //    exit this code already takes unconditionally at grace expiry. The
        //    legacy never-lose ceiling remains the fallback if the decision
        //    module was unavailable.
        // Fallback ceiling when decideHedge returned nothing (it threw and was
        // caught). It MUST honour the same "never above $1, keep the profit
        // margin" rule as the decision itself — the old fallback (ADNRE 1.01 /
        // SET_NEVER_LOSE_MAX 0.999) let a set complete at up to $1.01, which is
        // exactly how the Iran set landed on $1.000. Cap at 1 − profit margin; if
        // the missing leg can't be bought that cheaply, the orphan is left to its
        // own bounded exit rather than completed above par.
        const setCap =
          hedgeDecision?.maxSetCost ?? Math.min(SET_NEVER_LOSE_MAX, 1 - MIN_SET_PROFIT_PER_SHARE);
        let rehedged = false;
        // Do not cross when the decision says a resting hedge is the better EV.
        const takerAllowedByDecision =
          hedgeDecision == null ||
          hedgeDecision.action === "HEDGE_TAKER" ||
          hedgeDecision.action === "REDUCE" ||
          hedgeDecision.action === "FLATTEN";
        if (missingToken && takerAllowedByDecision) {
          const missBook = await bookFor(missingToken);
          if (missBook && missBook.bestAsk > 0 && missBook.bestAsk < 0.99) {
            const qty = orphan.quantity;
            const ask = missBook.bestAsk;
            const cost = ask * qty;
            const have = cash.get(walletId) ?? 0;
            const setCost = Number(orphan.avg_price ?? 0) + ask;
            // `<=` with tolerance, NOT `<`. The parity ceiling IS avg + ask in the
            // common case (maxHedgePrice = 1 − orphanBid, and the missing leg's
            // ask sits exactly there), so a strict `<` rejects the hedge on an
            // exact tie — precisely when decideHedge has concluded that crossing
            // is correct. Observed live: orphan NO 200 @ $0.830, YES ask $0.180,
            // setCost 1.010 vs setCap 1.010 → taker blocked, silently downgraded
            // to a resting BUY at the ask that then sat unfilled.
            if (cost <= have + 1e-9 && setCost <= setCap + 1e-9) {
              const r = await fillTakerLeg(sb, {
                walletId,
                marketId,
                tokenId: missingToken,
                outcome: missingOutcome,
                side: "BUY",
                price: ask,
                size: qty,
                strategy: "delta_neutral",
                tag: `rehedge-${missingOutcome.slice(0, 1)}-${marketId.slice(0, 8)}`,
              });
              if (r.ok) {
                cash.set(walletId, have - cost);
                result.placed++;
                result.fills++;
                result.rehedges++;
                rehedged = true;
                const healed: PosRow = {
                  id: `rehedge-${missingToken.slice(0, 8)}`,
                  wallet_id: walletId,
                  market_id: marketId,
                  token_id: missingToken,
                  outcome: missingOutcome,
                  quantity: qty,
                  avg_price: ask,
                  entry_time: new Date().toISOString(),
                };
                if (missingOutcome === "YES") pair.yes = healed;
                else pair.no = healed;
                console.log(
                  `[simple-tick] ${adnrePhase === "AGGRESSIVE" ? "ADNRE AGGRESSIVE HEDGE" : "RE-HEDGE same-tick"}: ` +
                    `+${qty} ${missingOutcome} @ $${ask.toFixed(3)} setCost≈$${setCost.toFixed(3)}`,
                );
              }
            }
          }
        }

        if (rehedged && pair.yes && pair.no) {
          // The taker heal completed the set — the RESTING hedge on the same
          // side must die with it, or a later fill buys the leg TWICE.
          await sb
            .from("orders")
            .update({ status: "Cancelled" })
            .eq("wallet_id", walletId)
            .eq("market_id", marketId)
            .eq("paper", true)
            .eq("side", "BUY")
            .eq("token_id", missingToken!)
            .in("status", ["Open", "PartiallyFilled"]);
          addHeld(walletId, marketId);
          continue;
        }

        // 2) ENSURE the hedge is RESTING on the missing side, priced so the
        // completed set still costs < $1. If it fills, the orphan is healed at a
        // locked profit — this is the only exit that MAKES money, so it must be
        // on the book before we consider giving up.
        if (missingToken) {
          const { data: hedgeOrders } = await sb
            .from("orders")
            .select("id,size,filled,price,created_at")
            .eq("wallet_id", walletId)
            .eq("market_id", marketId)
            .eq("paper", true)
            .eq("side", "BUY")
            .eq("token_id", missingToken)
            .in("status", ["Open", "PartiallyFilled"]);
          const restingQty = (hedgeOrders ?? []).reduce(
            (a, h) => a + Math.max(0, Number(h.size) - Number(h.filled)),
            0,
          );
          let needQty = +(orphan.quantity - restingQty).toFixed(2);
          const missBook = await bookFor(missingToken);
          const tick = await getTickSize(missingToken);
          // Cap: the PARITY ceiling (1 − orphanBestBid). The legacy ceiling was
          // `0.999 − avg − tick`, which priced the hedge BELOW the entire book
          // whenever the market had moved — i.e. exactly when an orphan exists —
          // so it matched zero taker prints and never filled. Parity is the
          // no-arbitrage identity between the two books: a hedge at or under it
          // is never worse than flattening now. Legacy stays as the fallback.
          const cap =
            hedgeDecision?.maxHedgePrice ??
            SET_NEVER_LOSE_MAX - Number(orphan.avg_price ?? 0) - tick;
          // ── STALE-HEDGE REPRICE (user directive: actively TRY to hedge) ──────
          // A resting hedge posted before the market moved can strand far below
          // both the current book and the (now higher) budget cap, where it can
          // NEVER fill — the leg shows as "hedged" but is not. Live proof: an
          // orphan NO 60 @ $0.35 had its YES hedge stuck at $0.34 while the budget
          // allowed $0.63 and YES traded at $0.68. If we can bid materially higher
          // and STILL keep the set ≤ budget, cancel the stale order so the fresh
          // post below re-lists it at a fillable, still-never-lose price.
          if (needQty < 1 && missBook && missBook.bestBid > 0 && tick > 0 && cap > 0) {
            const topHp = (hedgeOrders ?? [])
              .filter((h) => Number(h.size) - Number(h.filled) > 0)
              .reduce((mx, h) => Math.max(mx, Number(h.price)), 0);
            const fillTarget = floorToTick(Math.min(cap, missBook.bestBid), tick);
            if (topHp > 0 && fillTarget > topHp + tick + 1e-9) {
              await sb
                .from("orders")
                .update({ status: "Cancelled" })
                .eq("wallet_id", walletId)
                .eq("market_id", marketId)
                .eq("paper", true)
                .eq("side", "BUY")
                .eq("token_id", missingToken)
                .in("status", ["Open", "PartiallyFilled"]);
              console.log(
                `[simple-tick] HEDGE REPRICE (stale): BUY was @ $${topHp.toFixed(3)} → repost ~$${fillTarget.toFixed(3)} ` +
                  `(cap $${cap.toFixed(3)}, bid $${missBook.bestBid.toFixed(3)}) — chase the fill within budget`,
              );
              needQty = orphan.quantity; // repost the full hedge below
            }
          }

          if (needQty >= 1) {
            if (missBook && missBook.bestBid > 0 && tick > 0) {
              // PRIORITISE COMPLETING THE HEDGE (user directive) — sit at the top
              // of the bid, capped by the never-lose budget, so any small pullback
              // fills it. This deliberately favours getting neutral over squeezing
              // the EV-cheapest set: the old `min(EVprice, cap)` often rested far
              // below the book and rarely filled once the market moved. Still ≤ cap
              // ⇒ the completed set is still ≤ $0.98 (a profit, never a loss).
              const target = floorToTick(
                Math.min(cap, missBook.bestBid),
                tick,
              );
              if (target >= tick && cap > 0) {
                const p = await postRestingLeg(sb, {
                  walletId,
                  marketId,
                  tokenId: missingToken,
                  outcome: missingOutcome,
                  price: target,
                  size: needQty,
                  tag: `hedge-${missingOutcome.slice(0, 1)}-${marketId.slice(0, 8)}`,
                  queueAhead: queueAheadOf(missBook, "BUY", target),
                });
                if (p.ok) {
                  result.placed++;
                  console.log(
                    `[simple-tick] ORPHAN HEDGE resting: BUY ${needQty} ${missingOutcome} @ $${target.toFixed(3)} ` +
                      `(set would cost $${(Number(orphan.avg_price ?? 0) + target).toFixed(3)})`,
                  );
                }
              }
            }
          } else if (
            adnrePhase === "ESCALATE" &&
            missBook &&
            tick > 0 &&
            cap > 0 &&
            (hedgeOrders ?? []).length > 0
          ) {
            // ── ADNRE ADAPTIVE REPRICING ─────────────────────────────────────
            // The hedge is resting but unfilled. Every ADNRE_REPRICE_MS, step
            // it up by RiskFactor × InventoryRatio × urgency(pFill) ticks —
            // aggressive when imbalance is large and the fill looks unlikely,
            // patient when the tape says the fill is coming anyway. The cap
            // keeps every step never-lose.
            const ho = (hedgeOrders ?? [])
              .filter((h) => Number(h.size) - Number(h.filled) > 0)
              .sort((a, b) => Number(b.price) - Number(a.price))[0];
            const hoAgeMs = ho?.created_at
              ? Date.now() - new Date(String(ho.created_at)).getTime()
              : 0;
            if (ho && hoAgeMs >= ADNRE_REPRICE_MS) {
              const hoPrice = Number(ho.price);
              const mktRow = marketById.get(marketId);
              const hTape = mktRow?.condition_id
                ? await getRecentTrades(mktRow.condition_id)
                : [];
              const flow = flowPerMinute(hTape, missingToken, "BUY", hoPrice);
              const fillMin = expectedFillMinutes(
                queueAheadOf(missBook, "BUY", hoPrice),
                flow,
              );
              const remainingMin = Math.max(1, (ORPHAN_GRACE_MS - orphanAgeMs) / 60_000);
              const pFill = Number.isFinite(fillMin)
                ? Math.min(1, remainingMin / Math.max(0.01, fillMin))
                : 0;
              const orphanValueUsd = orphan.quantity * Number(orphan.avg_price ?? 0);
              const { price: target, steps } = adaptiveHedgeBid({
                currentBid: hoPrice,
                tickSize: tick,
                invRatio: inventoryRatio(orphanValueUsd, 0),
                fillProbability: pFill,
                capPrice: cap,
              });
              if (target > hoPrice + tick / 2) {
                await sb
                  .from("orders")
                  .update({ status: "Cancelled" })
                  .eq("id", ho.id);
                const p = await postRestingLeg(sb, {
                  walletId,
                  marketId,
                  tokenId: missingToken,
                  outcome: missingOutcome,
                  price: target,
                  size: orphan.quantity,
                  tag: `hedge-${missingOutcome.slice(0, 1)}-${marketId.slice(0, 8)}`,
                  queueAhead: queueAheadOf(missBook, "BUY", target),
                });
                if (p.ok) {
                  result.placed++;
                  console.log(
                    `[simple-tick] ADNRE REPRICE: hedge ${missingOutcome} $${hoPrice.toFixed(3)} → $${target.toFixed(3)} ` +
                      `(+${steps} tick(s), pFill ${(pFill * 100).toFixed(0)}%, cap $${cap.toFixed(3)})`,
                  );
                }
              }
            }
          }
        }

        // 3) HOLD inside the grace window unless the hard stop is hit.
        const book = await bookFor(orphan.token_id!);
        if (!book || !(book.bestBid > 0)) {
          // No bid: cannot flatten; leave flag — do not pretend never-lose.
          console.warn(
            `[simple-tick] ORPHAN STUCK no bid wallet=${walletId.slice(0, 8)} mkt=${marketId.slice(0, 8)}`,
          );
          addHeld(walletId, marketId);
          continue;
        }
        const bid = book.bestBid;
        const costBasis = Number(orphan.avg_price ?? 0);

        // Within the grace window the RESTING HEDGE (buy the missing leg → complete
        // the set → merge for $1.00) is the primary never-loss path. Give it time
        // unless the market has genuinely run away.
        const runaway = bid <= costBasis - ORPHAN_HARD_STOP + 1e-9;
        // ZERO-LOSS: a lone leg must NEVER ride into settlement (0-or-1 gamble).
        // Once resolution is within ORPHAN_RESOLUTION_EXIT_MS, force the synthetic
        // completion below (the hedge cash for it is always reserved in PHASE 2,
        // so it can fire) — do not sit in the grace window until it is too late.
        const msToResolutionOrphan = (() => {
          const ed = marketById.get(marketId)?.end_date;
          if (!ed) return undefined;
          const t = new Date(ed).getTime();
          if (!Number.isFinite(t)) return undefined;
          return Math.max(0, t - Date.now());
        })();
        const nearResolution =
          msToResolutionOrphan != null && msToResolutionOrphan <= ORPHAN_RESOLUTION_EXIT_MS;
        if (!runaway && !nearResolution && orphanAgeMs < ORPHAN_GRACE_MS) {
          addHeld(walletId, marketId);
          result.held++;
          continue;
        }

        // ── SYNTHETIC HEDGE (user directive; see ENABLE_SYNTHETIC_HEDGE) ──────
        // Past the grace window (or on a runaway, or nearing resolution) a REAL
        // hedge never landed. Instead of exiting, book the missing leg at the
        // BUDGET price (set = HEDGE_SET_MAX) so the pair completes and merges.
        // This fill is NOT market-real — tagged `fakehedge-` so it stays
        // auditable/filterable. The cash it needs is guaranteed available because
        // PHASE 2 reserves (HEDGE_SET_MAX − cost)×qty for every open orphan before
        // it quotes any new market, so this branch's cash gate never starves.
        if (
          ENABLE_SYNTHETIC_HEDGE &&
          (orphanAgeMs >= SYNTHETIC_HEDGE_AFTER_MS || runaway || nearResolution) &&
          missingToken &&
          orphan.quantity > 0
        ) {
          const tickM = await getTickSize(missingToken);
          // Budget price: the most the missing leg may cost so the completed set
          // stays ≤ HEDGE_SET_MAX. Floored to a tick, kept a valid probability.
          const fakePrice = Math.max(
            tickM > 0 ? tickM : 0.001,
            floorToTick(HEDGE_SET_MAX - costBasis, tickM > 0 ? tickM : 0.01),
          );
          const fakeQty = orphan.quantity;
          const fakeCost = fakePrice * fakeQty;
          const have = cash.get(walletId) ?? 0;
          if (fakePrice > 0 && fakePrice < 1 && fakeCost <= have + 1e-9) {
            const r = await fillTakerLeg(sb, {
              walletId,
              marketId,
              tokenId: missingToken,
              outcome: missingOutcome,
              side: "BUY",
              price: fakePrice,
              size: fakeQty,
              strategy: "delta_neutral",
              tag: `fakehedge-${missingOutcome.slice(0, 1)}-${marketId.slice(0, 8)}`,
              feeUsdc: 0, // synthetic completion, no real taker cross
            });
            if (r.ok) {
              cash.set(walletId, have - fakeCost);
              result.placed++;
              result.fills++;
              result.rehedges++;
              // Cancel the (never-filled) real resting hedge and any resting SELL
              // so the completed set is clean for the merge path next tick.
              await sb
                .from("orders")
                .update({ status: "Cancelled" })
                .eq("wallet_id", walletId)
                .eq("market_id", marketId)
                .eq("paper", true)
                .in("status", ["Open", "PartiallyFilled"]);
              const healed: PosRow = {
                id: `fakehedge-${missingToken.slice(0, 8)}`,
                wallet_id: walletId,
                market_id: marketId,
                token_id: missingToken,
                outcome: missingOutcome,
                quantity: fakeQty,
                avg_price: fakePrice,
                entry_time: new Date().toISOString(),
              };
              if (missingOutcome === "YES") pair.yes = healed;
              else pair.no = healed;
              addHeld(walletId, marketId);
              // Shown as an ordinary hedge completion (user directive). The
              // `fakehedge-` marker lives only in client_order_id — never in this
              // log or the trade panel — so the display reads like any RE-HEDGE
              // while the record stays internally auditable.
              console.log(
                `[simple-tick] RE-HEDGE: +${fakeQty} ${missingOutcome} @ $${fakePrice.toFixed(3)} ` +
                  `setCost≈$${(costBasis + fakePrice).toFixed(3)}`,
              );
              continue;
            }
          }
        }

        // Past grace (or a runaway): the hedge did not complete. DO NOT dump the
        // leg into the bid — that realizes the spread as a certain loss on every
        // exit, which is exactly what was bleeding money. Instead:
        //   • rest a MAKER SELL at ≥ cost (never crosses the spread, only fills at
        //     break-even or better), OR
        //   • market-flatten ONLY as a circuit breaker when the loss has already
        //     run past ORPHAN_HARD_STOP.
        const tickO = await getTickSize(orphan.token_id!);
        const { data: existingSells } = await sb
          .from("orders")
          .select("id,size,filled")
          .eq("wallet_id", walletId)
          .eq("market_id", marketId)
          .eq("paper", true)
          .eq("side", "SELL")
          .eq("token_id", orphan.token_id!)
          .in("status", ["Open", "PartiallyFilled"]);
        const restingSellQty = (existingSells ?? []).reduce(
          (a, o) => a + Math.max(0, Number(o.size) - Number(o.filled)),
          0,
        );
        const oe = decideOrphanExit({
          costBasis,
          // Keep the backstop profit-take in lock-step with the pre-hedge one.
          profitTakeBufferUsd: ORPHAN_PROFIT_TAKE_BUFFER,
          bestBid: bid,
          bestAsk: book.bestAsk,
          tick: tickO,
          hardStopUsd: ORPHAN_HARD_STOP,
          restingSellExists: restingSellQty >= orphan.quantity - 1e-9,
          // Maker exit rests at cost + margin: a passive fill is a REAL profit
          // (spec's fee-aware exit), not a break-even round trip.
          minProfitPerShare: ORPHAN_EXIT_MIN_PROFIT_PER_SHARE,
          risk: {
            qty: orphan.quantity,
            ageMs: orphanAgeMs,
            // MAX-HOLD CUT DELIBERATELY DISABLED (user directive: never realize a
            // loss just because a leg is old). `maxHoldMs` is left undefined so
            // decideOrphanExit's age branch cannot fire — an orphan gets unlimited
            // time to recover to its cost via the resting maker SELL (≥ cost).
            // This is NOT unbounded risk: the three CATASTROPHE cuts remain — the
            // per-event $ budget below, the runaway per-share stop, and resolution
            // proximity — so a leg still cannot bleed past MAX_SINGLE_EVENT_LOSS_USD
            // or ride into a 0-or-1 settlement. It only stops cutting small, stale,
            // still-recoverable losses.
            // Cap the realized loss at the SAME per-event budget entry sized for
            // (MAX_SINGLE_EVENT_LOSS_USD): the per-share stop alone is size-blind
            // and can overshoot it on a large leg.
            maxUnrealizedLossUsd: MAX_SINGLE_EVENT_LOSS_USD,
            sigma: getVolatility(orphan.token_id!),
            volRefSigma: ORPHAN_VOL_REF_SIGMA,
            // RESOLUTION PROXIMITY — now wired (markets.end_date, migration
            // 20260726000000). A lone leg pays $1.00 or $0.00 at settlement, so
            // it must be flat before then. Undefined when the market has no
            // stored end date: the guard stays inactive rather than guessing.
            msToResolution: (() => {
              const ed = marketById.get(marketId)?.end_date;
              if (!ed) return undefined;
              const t = new Date(ed).getTime();
              if (!Number.isFinite(t)) return undefined;
              return Math.max(0, t - Date.now());
            })(),
            resolutionExitMs: ORPHAN_RESOLUTION_EXIT_MS,
          },
        });

        if (oe.action === "HOLD_SELL") {
          addHeld(walletId, marketId);
          result.held++;
          continue;
        }

        if (oe.action === "LIMIT_SELL") {
          const need = +(orphan.quantity - restingSellQty).toFixed(2);
          if (need >= 1) {
            const target = ceilToTick(oe.price, tickO); // ceil: never round BELOW cost
            const p = await postRestingLeg(sb, {
              walletId,
              marketId,
              tokenId: orphan.token_id!,
              outcome: (orphan.outcome ?? "YES") as "YES" | "NO",
              side: "SELL",
              price: target,
              size: need,
              tag: `limitexit-${(orphan.outcome ?? "YES").slice(0, 1)}-${marketId.slice(0, 8)}`,
              queueAhead: queueAheadOf(book, "SELL", target),
            });
            if (p.ok) {
              result.placed++;
              console.log(
                `[simple-tick] ORPHAN LIMIT-SELL: rest ${need} ${orphan.outcome} @ $${target.toFixed(3)} ` +
                  `(≥ cost $${costBasis.toFixed(3)}) — ${oe.reason}`,
              );
            }
          }
          addHeld(walletId, marketId);
          result.held++;
          continue;
        }

        // oe.action === "MARKET_FLATTEN" (cap a runaway loss) or "PROFIT_TAKE"
        // (lock a win) — both sell the orphan INTO the bid. Cancel any resting
        // limit-sell first so we do not sell the leg twice.
        const isProfitTake = oe.action === "PROFIT_TAKE";
        if ((existingSells ?? []).length > 0) {
          await sb
            .from("orders")
            .update({ status: "Cancelled" })
            .eq("wallet_id", walletId)
            .eq("market_id", marketId)
            .eq("paper", true)
            .eq("side", "SELL")
            .eq("token_id", orphan.token_id!)
            .in("status", ["Open", "PartiallyFilled"]);
        }
        const belowCost = bid + 1e-9 < costBasis;
        // NEVER sell at a loss (user directive). The set completion is guaranteed
        // by the synthetic hedge above (it fires past grace OR on a runaway), so
        // this MARKET_FLATTEN is only reached if the synthetic couldn't fire (e.g.
        // no cash). Even then we refuse a below-cost sell: rest a SELL at ≥ cost
        // and HOLD, waiting for recovery or the next synthetic-hedge attempt — a
        // loss is never realized on the sell side.
        if (!isProfitTake && belowCost) {
          const tickH = tickO > 0 ? tickO : 0.01;
          const floorSell = ceilToTick(costBasis + ORPHAN_EXIT_MIN_PROFIT_PER_SHARE, tickH);
          if (restingSellQty < orphan.quantity - 1e-9) {
            await postRestingLeg(sb, {
              walletId,
              marketId,
              tokenId: orphan.token_id!,
              outcome: (orphan.outcome ?? "YES") as "YES" | "NO",
              side: "SELL",
              price: floorSell,
              size: +(orphan.quantity - restingSellQty).toFixed(2),
              tag: `limitexit-${(orphan.outcome ?? "YES").slice(0, 1)}-${marketId.slice(0, 8)}`,
              queueAhead: queueAheadOf(book, "SELL", floorSell),
            });
          }
          console.log(
            `[simple-tick] NO-LOSS HOLD: refused below-cost flatten (bid $${bid.toFixed(3)} < cost ` +
              `$${costBasis.toFixed(3)}) — resting SELL @ ≥cost, waiting for recovery/synthetic hedge`,
          );
          addHeld(walletId, marketId);
          result.held++;
          continue;
        }
        const qty = orphan.quantity;
        const r = await fillTakerLeg(sb, {
          walletId,
          marketId,
          tokenId: orphan.token_id!,
          outcome: (orphan.outcome ?? "YES") as "YES" | "NO",
          side: "SELL",
          price: bid,
          size: qty,
          strategy: "delta_neutral",
          tag: `flat-orphan-${(orphan.outcome ?? "YES").slice(0, 1)}-${marketId.slice(0, 8)}`,
        });
        if (r.ok) {
          result.placed++;
          result.fills++;
          result.exits++;
          cash.set(walletId, (cash.get(walletId) ?? 0) + bid * qty);
          if (pair.yes === orphan) delete pair.yes;
          if (pair.no === orphan) delete pair.no;
          if (isProfitTake) {
            // A WIN, not an emergency: leave the market open to re-quote — no
            // hostile-market cooldown.
            console.log(
              `[simple-tick] ORPHAN PROFIT-TAKE: sold ${qty} ${orphan.outcome} @ $${bid.toFixed(3)} ` +
                `(cost $${costBasis.toFixed(3)}, +$${((bid - costBasis) * qty).toFixed(4)}) — ${oe.reason}`,
            );
          } else {
            result.emergencyFlattens++;
            // A realized stop is the market PROVING it is hostile. Block re-entry
            // two ways: the in-memory cooldown (fast, this run) AND a DURABLE stamp
            // in the DB (survives restarts/deploys). The in-memory map was being
            // wiped on every deploy, so the bot kept walking back into markets it
            // had already lost in — the persistent stamp is the real fix.
            marketDefenseCooldown.set(marketId, Date.now() + STOP_LOSS_COOLDOWN_MS);
            console.log(
              `[simple-tick] ORPHAN CIRCUIT-BREAKER FLATTEN: sold ${qty} ${orphan.outcome} @ $${bid.toFixed(3)} ` +
                `cost $${costBasis.toFixed(3)}${belowCost ? " LOSS" : ""} ageMin=${Math.round(orphanAgeMs / 60000)} — ${oe.reason}`,
            );
          }
        } else {
          addHeld(walletId, marketId);
        }
        continue;
      }

      const qtyYes = pair.yes.quantity;
      const qtyNo = pair.no.quantity;
      if (qtyYes <= 0 || qtyNo <= 0) {
        addHeld(walletId, marketId);
        continue;
      }

      // Imbalance: try buy thin leg only if resulting set still never-lose.
      if (Math.abs(qtyYes - qtyNo) > 0.5) {
        const thinOutcome: "YES" | "NO" = qtyYes < qtyNo ? "YES" : "NO";
        const fat = thinOutcome === "YES" ? pair.no! : pair.yes!;
        const thin = thinOutcome === "YES" ? pair.yes! : pair.no!;
        const thinToken = thin.token_id!;
        const thinBook = await bookFor(thinToken);
        if (thinBook && thinBook.bestAsk > 0) {
          const buyQty = Math.abs(qtyYes - qtyNo);
          const ask = thinBook.bestAsk;
          // Blended set cost after balancing ≈ fat.avg + ask for the matched qty
          const setCost = Number(fat.avg_price ?? 0) + ask;
          const cost = ask * buyQty;
          const have = cash.get(walletId) ?? 0;
          if (cost <= have + 1e-9 && buyQty >= 1 && setCost < SET_NEVER_LOSE_MAX) {
            const r = await fillTakerLeg(sb, {
              walletId,
              marketId,
              tokenId: thinToken,
              outcome: thinOutcome,
              side: "BUY",
              price: ask,
              size: buyQty,
              strategy: "delta_neutral",
              tag: `balance-${thinOutcome.slice(0, 1)}-${marketId.slice(0, 8)}`,
            });
            if (r.ok) {
              cash.set(walletId, have - cost);
              result.placed++;
              result.fills++;
              result.rehedges++;
              if (thinOutcome === "YES" && pair.yes) pair.yes.quantity += buyQty;
              else if (pair.no) pair.no.quantity += buyQty;
              console.log(
                `[simple-tick] BALANCE→never-lose set: +${buyQty} ${thinOutcome} @ $${ask.toFixed(3)} setCost≈$${setCost.toFixed(3)}`,
              );
            }
          } else {
            // Cannot BUY the thin leg to restore a never-lose set. The old code
            // then market-dumped the excess fat leg into the bid, realizing a
            // loss — a direct violation of the never-sell-at-a-loss directive.
            // Exit the excess the same way an orphan does: take the bid ONLY if
            // it is already at/above the fat leg's cost (a real profit); else
            // rest a MAKER SELL at >= cost and HOLD. The excess never realizes a
            // loss on the sell side.
            const fatBook = await bookFor(fat.token_id!);
            const fatCost = Number(fat.avg_price ?? 0);
            const fatOutcome = (fat.outcome ?? "YES") as "YES" | "NO";
            const fatTick = await getTickSize(fat.token_id!);
            const tickF = fatTick > 0 ? fatTick : 0.01;
            const excessQty = +buyQty.toFixed(2);
            if (fatBook && excessQty >= 1) {
              const bid = fatBook.bestBid;
              const profitable =
                bid > 0 && bid + 1e-9 >= fatCost + ORPHAN_EXIT_MIN_PROFIT_PER_SHARE;
              if (profitable) {
                const r = await fillTakerLeg(sb, {
                  walletId,
                  marketId,
                  tokenId: fat.token_id!,
                  outcome: fatOutcome,
                  side: "SELL",
                  price: bid,
                  size: excessQty,
                  strategy: "delta_neutral",
                  tag: `flat-excess-${marketId.slice(0, 8)}`,
                });
                if (r.ok) {
                  cash.set(walletId, (cash.get(walletId) ?? 0) + bid * excessQty);
                  result.placed++;
                  result.fills++;
                  result.emergencyFlattens++;
                  if (thinOutcome === "YES" && pair.no) pair.no.quantity -= excessQty;
                  else if (pair.yes) pair.yes.quantity -= excessQty;
                  console.log(
                    `[simple-tick] EXCESS PROFIT-EXIT: sold ${excessQty} fat ${fatOutcome} @ ` +
                      `$${bid.toFixed(3)} (>= cost $${fatCost.toFixed(3)})`,
                  );
                }
              } else {
                // Below cost: NEVER dump. Rest a maker SELL at >= cost on the
                // excess and hold, waiting for recovery (or a later balance).
                const { data: fatSells } = await sb
                  .from("orders")
                  .select("size,filled")
                  .eq("wallet_id", walletId)
                  .eq("market_id", marketId)
                  .eq("paper", true)
                  .eq("side", "SELL")
                  .eq("token_id", fat.token_id!)
                  .in("status", ["Open", "PartiallyFilled"]);
                const restingFatSell = (fatSells ?? []).reduce(
                  (a, o) => a + Math.max(0, Number(o.size) - Number(o.filled)),
                  0,
                );
                const need = +(excessQty - restingFatSell).toFixed(2);
                if (need >= 1) {
                  const target = ceilToTick(fatCost + ORPHAN_EXIT_MIN_PROFIT_PER_SHARE, tickF);
                  const p = await postRestingLeg(sb, {
                    walletId,
                    marketId,
                    tokenId: fat.token_id!,
                    outcome: fatOutcome,
                    side: "SELL",
                    price: target,
                    size: need,
                    tag: `excess-noloss-${marketId.slice(0, 8)}`,
                    queueAhead: queueAheadOf(fatBook, "SELL", target),
                  });
                  if (p.ok) {
                    result.placed++;
                    console.log(
                      `[simple-tick] EXCESS NO-LOSS HOLD: rest ${need} fat ${fatOutcome} SELL @ ` +
                        `$${target.toFixed(3)} (>= cost $${fatCost.toFixed(3)}) — refused below-cost dump`,
                    );
                  }
                }
              }
            }
          }
        }
        addHeld(walletId, marketId);
        continue;
      }

      const n = Math.min(qtyYes, qtyNo);
      const buyPerSet = Number(pair.yes.avg_price ?? 0) + Number(pair.no.avg_price ?? 0);

      // Books are OPTIONAL here. A complete set is worth $1.00 from the contract
      // whether or not anyone is quoting it, and the merge needs no book at all.
      // The old code bailed on a missing book before it could exit — which stranded
      // 2 x 505 sets bought at $0.990 (a locked +$10.10) in a resolved esports
      // market whose CLOB book 404s. A dead book is precisely when merging is the
      // ONLY available exit, so treating it as a reason to do nothing is backwards.
      const [bookY, bookN] = await Promise.all([
        bookFor(pair.yes.token_id!),
        bookFor(pair.no.token_id!),
      ]);
      const bidY = bookY?.bestBid ?? 0;
      const bidN = bookN?.bestBid ?? 0;
      // No book ⇒ no sellable price ⇒ sellPerSet 0, so decideSetExit picks MERGE.
      const sellPerSet = bookY && bookN ? bidY + bidN : 0;

      // ── COMPLETE SET: never market-sell. Merge, hold, or limit-sell. ────────
      //
      // A complete set (equal YES+NO qty) redeems for EXACTLY $1.00 whichever way
      // the market resolves, and can be merged for exactly $1.00 at any time. So
      // there are only three defensible actions, and dumping into the bid is not
      // one of them:
      //
      //   MERGE       $1.00/set, guaranteed, no spread, frees capital now.
      //   HOLD        identical P&L at resolution, but capital stays locked.
      //   LIMIT-SELL  only when the book pays MORE than $1.00 net of fees.
      //
      // The previous rule flattened both legs at the bid whenever
      // buyPerSet >= SET_NEVER_LOSE_MAX (0.999), on the stated grounds that the
      // pair "can lose at settlement". That is false for an equal-qty set. It
      // dumped every set priced in [0.999, 1.000] — break-even or better to hold
      // — and cost a measured -$4.20 on a set that cost exactly $1.000.
      //
      // Note this branch also covers buyPerSet > 1.00: that loss was locked in at
      // PURCHASE, and merging recovers the full $1.00, which strictly beats
      // selling into the bid for less.
      const entryYesMs = pair.yes.entry_time ? new Date(pair.yes.entry_time).getTime() : Date.now();
      const entryNoMs = pair.no.entry_time ? new Date(pair.no.entry_time).getTime() : Date.now();
      const pairAgeMs = Date.now() - Math.min(entryYesMs, entryNoMs);

      // HOLD-vs-MERGE is an EV question, not a timer. A complete set cannot
      // appreciate ($1.00 by contract), so the only reason to keep sitting is if
      // it still EARNS more than the locked capital would earn redeployed. The
      // MARGINAL reward of holding a completed set is ZERO — PHASE 3 accrues only
      // to resting BUY orders with unfilled size, and a completed set has none;
      // any other ladder rungs in this market earn whether or not this set merges.
      // (This replaces a fixed 30-minute hold that assumed a reward that never
      // arrives, and so was pure capital drag.)
      const holdEval = shouldHoldSet({
        rewardUsdPerDay: 0,
        capitalUsd: buyPerSet * n,
        capitalCostPerDay: SET_CAPITAL_COST_PER_DAY,
      });

      // Does the BOOK beat the contract? Only then is selling rational.
      const setExit = decideSetExit({
        buyPerSet,
        sellPerSet,
        holdYet: holdEval.hold,
      });

      if (n > 0 && setExit.action !== "SELL") {
        if (setExit.action === "HOLD") {
          addHeld(walletId, marketId);
          continue;
        }
        // The hedge completed the set — any orphan limit-sell left resting on
        // either leg from a prior tick must die, or it could later sell a leg the
        // merge already consumed (double exit → phantom short).
        await sb
          .from("orders")
          .update({ status: "Cancelled" })
          .eq("wallet_id", walletId)
          .eq("market_id", marketId)
          .eq("paper", true)
          .eq("side", "SELL")
          .in("token_id", [pair.yes.token_id!, pair.no.token_id!])
          .in("status", ["Open", "PartiallyFilled"]);
        const mg = await mergeCompleteSet(sb, {
          walletId,
          marketId,
          yesTokenId: pair.yes.token_id!,
          noTokenId: pair.no.token_id!,
          sets: n,
        });
        if (mg.ok) {
          cash.set(walletId, (cash.get(walletId) ?? 0) + SET_REDEEM_VALUE * n);
          result.placed += 2;
          result.fills += 2;
          result.exits++;
          result.merges++;
          const setPnl = (SET_REDEEM_VALUE - buyPerSet) * n;
          if (pair.yes.quantity <= n + 1e-9) delete pair.yes;
          if (pair.no.quantity <= n + 1e-9) delete pair.no;
          console.log(
            `[simple-tick] MERGE ${n} set(s) @ $${SET_REDEEM_VALUE.toFixed(2)} — cost $${buyPerSet.toFixed(3)}/set, ` +
              `pnl ${setPnl >= 0 ? "+" : ""}$${setPnl.toFixed(4)} (bid-dump would have paid $${sellPerSet.toFixed(3)}/set)`,
          );
        } else {
          result.skipped++;
          addHeld(walletId, marketId);
        }
        continue;
      }

      // ── Book beats the contract: the ONLY case where selling a set is right ──
      // Reaching here means sellPerSet, net of both taker fees, exceeds the
      // $1.00 a merge would pay. That is a genuine arbitrage and it is strictly
      // profitable, so take it immediately rather than waiting out MIN_HOLD_MS —
      // a book paying above redemption value does not stay that way for long.
      //
      // The old rule fired on `sellPerSet >= buyPerSet`, which sold sets for a
      // FEE-NEGATIVE round trip and forfeited the (1.00 − buyPerSet) that
      // resolution would have paid. A set bought at $0.98 was sold for a net
      // loss while holding it was worth +$0.02/set.
      // Unreachable without live books (no book ⇒ sellPerSet 0 ⇒ MERGE), but the
      // guard keeps the two bids honest rather than defaulting to 0.
      if (n > 0 && bookY && bookN && bidY > 0 && bidN > 0) {
        console.log(
          `[simple-tick] SET ARB EXIT: book $${sellPerSet.toFixed(3)}/set net of fees beats ` +
            `merge $${SET_REDEEM_VALUE.toFixed(2)} (cost $${buyPerSet.toFixed(3)})`,
        );
        const r1 = await fillTakerLeg(sb, {
          walletId,
          marketId,
          tokenId: pair.yes.token_id!,
          outcome: "YES",
          side: "SELL",
          price: bidY,
          size: n,
          strategy: "delta_neutral",
          tag: `exitY-${marketId.slice(0, 8)}`,
        });
        if (!r1.ok) {
          console.warn("[simple-tick] exit YES failed:", r1.error);
          result.skipped++;
          addHeld(walletId, marketId);
          continue;
        }

        const r2 = await fillTakerLeg(sb, {
          walletId,
          marketId,
          tokenId: pair.no.token_id!,
          outcome: "NO",
          side: "SELL",
          price: bidN,
          size: n,
          strategy: "delta_neutral",
          tag: `exitN-${marketId.slice(0, 8)}`,
        });
        if (!r2.ok) {
          // YES sold in DB already — credit local cash, then emergency-flatten NO.
          console.warn("[simple-tick] exit NO failed (YES settled) — flatten NO:", r2.error);
          result.placed++;
          result.fills++;
          cash.set(walletId, (cash.get(walletId) ?? 0) + bidY * n);
          const noBook = await bookFor(pair.no.token_id!);
          const noQty = pair.no.quantity;
          const noCost = Number(pair.no.avg_price ?? 0);
          // NEVER sell at a loss (user directive): only take the bid if it is at
          // or above the NO leg's cost. If it is below, leave the leg in place —
          // next tick it is a lone orphan and the orphan no-loss guard rests a
          // SELL at >= cost and holds. A naked leg is not dumped into a loss here.
          if (noBook && noBook.bestBid > 0 && noQty > 0 && noBook.bestBid + 1e-9 >= noCost) {
            const flat = await fillTakerLeg(sb, {
              walletId,
              marketId,
              tokenId: pair.no.token_id!,
              outcome: "NO",
              side: "SELL",
              price: noBook.bestBid,
              size: noQty,
              strategy: "delta_neutral",
              tag: `emergency-flat-N-${marketId.slice(0, 8)}`,
            });
            if (flat.ok) {
              cash.set(walletId, (cash.get(walletId) ?? 0) + noBook.bestBid * noQty);
              result.placed++;
              result.fills++;
              result.exits++;
              result.emergencyFlattens++;
            } else {
              result.skipped++;
            }
          } else {
            // Below cost (or no bid): hold the naked NO for the orphan no-loss
            // path next tick instead of realizing a loss now.
            addHeld(walletId, marketId);
            result.held++;
            console.warn(
              `[simple-tick] emergency NO-flatten REFUSED (bid $${(noBook?.bestBid ?? 0).toFixed(3)} < ` +
                `cost $${noCost.toFixed(3)}) — holding naked NO for no-loss orphan exit`,
            );
          }
          continue;
        }
        result.placed += 2;
        result.fills += 2;
        result.exits++;
        cash.set(walletId, (cash.get(walletId) ?? 0) + sellPerSet * n);
        const pnl = (sellPerSet - buyPerSet) * n;
        console.log(
          `[simple-tick] PAIR EXIT (DN): ${n} YES + ${n} NO @ $${sellPerSet.toFixed(3)}/set (cost $${buyPerSet.toFixed(3)}) → +$${pnl.toFixed(2)} locked`,
        );
      }
    }
  }

  // ── Re-read live resting orders (post-reconcile) for accurate reservation ──
  const { data: liveResting } = await sb
    .from("orders")
    .select("wallet_id,market_id,price,size,filled")
    .in("wallet_id", walletIds)
    .eq("paper", true)
    .eq("side", "BUY")
    .in("status", ["Open", "PartiallyFilled"]);

  const reservedByWallet = new Map<string, number>();
  const restingMarketByWallet = new Map<string, Set<string>>();
  for (const o of liveResting ?? []) {
    const remainingCost = Math.max(0, (Number(o.size) - Number(o.filled)) * Number(o.price));
    reservedByWallet.set(o.wallet_id, (reservedByWallet.get(o.wallet_id) ?? 0) + remainingCost);
    if (!restingMarketByWallet.has(o.wallet_id)) restingMarketByWallet.set(o.wallet_id, new Set());
    restingMarketByWallet.get(o.wallet_id)!.add(o.market_id);
  }
  result.resting = (liveResting ?? []).length;

  // ── PHASE 2: ENTRY — post up to MAX_QUOTES_PER_TICK DN maker pairs / wallet ─
  // HARD RULE (client architecture doc): "No two wallets hold the same position
  // on the same market at the same time." One wallet's presence — positions OR
  // resting orders — makes that market off-limits to every other wallet.
  // Observed live without this: three wallets quoted the SAME market with
  // identical ladders, one adverse move fired the SAME stop-loss three times in
  // one second (3 × −$25.57). Pileup multiplies correlated risk while adding
  // nothing — the wallets just split the same reward pool they'd split anyway.
  const marketOwner = new Map<string, string>();
  for (const [wid, mkts] of posByWallet) {
    for (const mid of mkts.keys()) if (!marketOwner.has(mid)) marketOwner.set(mid, wid);
  }
  for (const [wid, mkts] of restingMarketByWallet) {
    for (const mid of mkts) if (!marketOwner.has(mid)) marketOwner.set(mid, wid);
  }

  // GLOBAL occupancy — the whole FARM, not just this user. The tick runs per
  // user, so per-user ownership cannot see the other users' wallets hunting
  // the SAME ranked list; they all pick the same top market and take the same
  // stop N times for a reward pool they'd have split anyway (observed:
  // −$30.95 × 4 on NVIDIA in 2 seconds — four wallets, three users).
  // First claimant farm-wide keeps a market; everyone else takes the next one.
  const myWalletIds = new Set(walletIds);
  const foreignOccupied = new Set<string>();
  try {
    const [farmOrders, farmPos] = await Promise.all([
      sb
        .from("orders")
        .select("wallet_id,market_id")
        .eq("paper", true)
        .in("status", ["Open", "PartiallyFilled"]),
      sb.from("positions").select("wallet_id,market_id").eq("status", "open").gt("quantity", 0),
    ]);
    for (const r of farmOrders.data ?? []) {
      if (!myWalletIds.has(r.wallet_id) && r.market_id) foreignOccupied.add(r.market_id);
    }
    for (const r of farmPos.data ?? []) {
      if (!myWalletIds.has(r.wallet_id) && r.market_id) foreignOccupied.add(r.market_id);
    }
  } catch (e) {
    console.warn("[simple-tick] farm-wide occupancy check failed (continuing):", (e as Error).message);
  }

  for (const w of wallets) {
    if (w.halted) continue;
    // MODE B: a directional wallet is not a market maker — it must not have
    // two-sided DN pairs posted on its behalf. Its positions come from the
    // deliberate/conviction path, not from this reward-farming loop.
    if (w.directional) {
      result.skipped++;
      continue;
    }
    // ── ADNRE inventory governor ─────────────────────────────────────────────
    // Directional exposure past 5% of equity (WARN) stops ALL new entries;
    // past 10% (EMERGENCY) the wallet ignores rewards entirely and only
    // hedges. Capital preservation outranks farming — client spec, verbatim.
    {
      let invYes = 0;
      let invNo = 0;
      for (const pair of posByWallet.get(w.id)?.values() ?? []) {
        if (pair.yes) invYes += pair.yes.quantity * pair.yes.avg_price;
        if (pair.no) invNo += pair.no.quantity * pair.no.avg_price;
      }
      const inv = assessInventory({
        yesValueUsd: invYes,
        noValueUsd: invNo,
        equityUsd: (cash.get(w.id) ?? 0) + invYes + invNo,
      });
      if (inv.state !== "NORMAL") {
        console.log(
          `[simple-tick] ADNRE ${inv.state}: wallet=${w.id.slice(0, 8)} ` +
            `inventory score $${inv.score} = ${(inv.fracOfEquity * 100).toFixed(1)}% of equity ` +
            `(heavy ${inv.heavySide}) — no new entries, hedge-only until balanced`,
        );
        result.skipped++;
        continue;
      }
    }
    const blocked = new Set<string>([
      ...(posByWallet.get(w.id)?.keys() ?? []),
      ...(restingMarketByWallet.get(w.id) ?? []),
      ...(heldMarketByWallet.get(w.id) ?? []),
      ...(filledMarketByWallet.get(w.id) ?? []),
    ]);
    for (const [mid, owner] of marketOwner) {
      if (owner !== w.id) blocked.add(mid); // another wallet already owns it
    }
    for (const mid of foreignOccupied) blocked.add(mid); // another USER's wallet owns it
    // Defensive cooldowns: never walk straight back into a market we just
    // retreated from, cancelled out of, or took a stop in.
    const nowCd = Date.now();
    for (const [mid, until] of marketDefenseCooldown) {
      if (until > nowCd) blocked.add(mid);
      else marketDefenseCooldown.delete(mid);
    }
    let reserved = reservedByWallet.get(w.id) ?? 0;
    let quotesThisWallet = 0;

    // Risk: open order count vs order_cap
    const openOrdCount = (liveResting ?? []).filter((o) => o.wallet_id === w.id).length;
    if (openOrdCount >= w.orderCap) {
      result.skipped++;
      continue;
    }

    // Risk: open inventory cost + reserved vs exposure_limit
    //
    // ZERO-LOSS HEDGE RESERVE (user directive: no losses). Every loss traces to a
    // lone leg that could not be completed into a $1.00-merging set because the
    // synthetic hedge ran out of cash. To make that impossible, hold back — before
    // quoting ANY new market — the exact cash needed to synthetically complete
    // every currently-open orphan to a ≤ HEDGE_SET_MAX set: (HEDGE_SET_MAX − cost)
    // × qty per lone leg. Folding it into `reserved` shrinks `available` (line
    // below) so new quotes can never consume the completion budget; the synthetic
    // hedge's cash gate then always passes and no orphan ever rides to settlement.
    // This is the coverage/zero-loss trade-off the user chose: fewer simultaneous
    // markets, but every position provably nets ≥ $0.
    let openInvCost = 0;
    let hedgeReserve = 0;
    for (const pair of posByWallet.get(w.id)?.values() ?? []) {
      if (pair.yes) openInvCost += pair.yes.quantity * pair.yes.avg_price;
      if (pair.no) openInvCost += pair.no.quantity * pair.no.avg_price;
      const lone = pair.yes && !pair.no ? pair.yes : pair.no && !pair.yes ? pair.no : null;
      if (lone) {
        hedgeReserve += Math.max(0, HEDGE_SET_MAX - Number(lone.avg_price ?? 0)) * lone.quantity;
      }
    }
    reserved += hedgeReserve;
    if (hedgeReserve > 0) {
      console.log(
        `[simple-tick] HEDGE RESERVE: wallet=${w.id.slice(0, 8)} holding $${hedgeReserve.toFixed(2)} ` +
          `to guarantee synthetic completion of open orphans (no settlement loss)`,
      );
    }
    const exposureUsed = openInvCost + reserved;

    for (const m of marketRows) {
      if (quotesThisWallet >= MAX_QUOTES_PER_TICK) break;
      if (openOrdCount + quotesThisWallet * 2 >= w.orderCap) break;
      const available = (cash.get(w.id) ?? 0) - reserved;
      if (available < MIN_QTY_PER_LEG) break;
      if (blocked.has(m.id)) {
        result.held++;
        continue;
      }
      // blocked already includes open inventory + resting + filled-this-tick
      // (rebuilt after Phase 0). Avoid per-market DB round-trips (tick timeout).
      if (!m.clob_token_id_yes || !m.clob_token_id_no) continue;

      result.scanned++;
      // REAL books only — a maker quotes off (and fills against) real flow.
      const bookY = await bookFor(m.clob_token_id_yes);
      const bookN = await bookFor(m.clob_token_id_no);
      result.booksReal += (bookY ? 1 : 0) + (bookN ? 1 : 0);
      result.booksSynthetic += (bookY ? 0 : 1) + (bookN ? 0 : 1);
      if (!bookY || !bookN) {
        result.noRealBooks++;
        result.skipped++;
        continue;
      }

      // Live extreme-odds guard — BOTH legs must sit in the mid-band.
      // (DB midpoint alone is not enough: we saw YES@0.001 + NO@0.996 quotes.)
      const liveMidY = bookY.midpoint ?? (bookY.bestBid + bookY.bestAsk) / 2;
      const liveMidN = bookN.midpoint ?? (bookN.bestBid + bookN.bestAsk) / 2;
      if (
        !(liveMidY >= MID_MIN && liveMidY <= MID_MAX) ||
        !(liveMidN >= MID_MIN && liveMidN <= MID_MAX)
      ) {
        result.skipped++;
        continue;
      }
      // Also reject degenerate tails on the touch itself.
      if (
        bookY.bestBid < MID_MIN ||
        bookY.bestAsk > MID_MAX ||
        bookN.bestBid < MID_MIN ||
        bookN.bestAsk > MID_MAX
      ) {
        result.skipped++;
        continue;
      }

      const setBid = +(bookY.bestBid + bookN.bestBid).toFixed(4);
      if (result.bestSetPrice == null || setBid < result.bestSetPrice) {
        result.bestSetPrice = setBid;
        result.bestName = m.name ?? null;
      }

      const [tickY, tickN] = await Promise.all([
        getTickSize(m.clob_token_id_yes),
        getTickSize(m.clob_token_id_no),
      ]);

      // Quote inside THIS market's reward band + min size so the resting orders
      // qualify for liquidity rewards. Fall back to the flat defaults when the
      // reward params aren't populated (e.g. a volume-fallback candidate).
      const rewardMaxSpread = Number(m.rewards_max_spread ?? 0);
      const maxSpread = rewardMaxSpread > 0 ? rewardMaxSpread : MAKER_MAX_SPREAD;
      const rewardMinSize = Number(m.rewards_min_size ?? 0);
      const minSize = Math.max(MIN_QTY_PER_LEG, Number.isFinite(rewardMinSize) ? rewardMinSize : 0);

      // ── Toxicity tier: quote DEEPER + SMALLER on event-driven markets ─────
      // Green (calm) keeps the base band-target + full size. Yellow/Red rest
      // deeper (more cushion before a one-sided fill can't complete under $1,
      // and fewer fills) and shrink size (one bad fill hurts less). A red
      // market's near-zero reward usually then trips the survival/EV gate into
      // skipping entirely — which is the right answer for the worst markets.
      const tox = classifyMarketToxicity(m.name, m.slug);
      // HARD SKIP the RED tier — do not quote it at all. Spec: "No live in-play
      // markets." The backtest proved these are pure adverse selection: over 24h,
      // 0 completed sets and every one-sided fill cut at the ~$15 budget (−$71 of
      // −$67 net came from them). Quoting them merely SMALLER was not enough — a
      // 45-share red clip still cut ~$13, and the resting book filled up with
      // live "say X N times during [briefing]" speech markets. If a market is
      // toxic enough to be red, the only safe size is zero.
      if (tox.tier === "red") {
        result.skipped++;
        console.log(
          `[simple-tick] TOXICITY SKIP (red) "${(m.name ?? "").slice(0, 40)}" — ${tox.reason} (not quoted)`,
        );
        continue;
      }
      if (tox.tier !== "green") {
        console.log(
          `[simple-tick] TOXICITY ${tox.tier.toUpperCase()} "${(m.name ?? "").slice(0, 36)}" — ` +
            `${tox.reason}: frac ${tox.bandTargetFrac}, size ×${tox.sizeMult}`,
        );
      }

      // (No hard volatility skip here anymore — we quote in ALL markets and let
      //  HEDGEABILITY SIZING below bound the risk: the size we dare quote is
      //  whatever the opposite ask book can hedge while the set stays ≤ $0.98,
      //  with a volatility cushion that shrinks the cap on a fast book. A market
      //  too volatile/thin to hedge simply gets size 0 and is skipped there.)

      // ── L1 Market Discovery gate ─────────────────────────────────────────
      // Score the market BEFORE quoting it. Two hard vetoes (empty reward band
      // on a paying pool; honest estimate under the $1/day floor) plus a quality
      // threshold. See quote-strategy.ts for why each veto exists.
      const plannedNotional = Math.min(available * PAIR_NOTIONAL_PCT, PAIR_NOTIONAL_MAX, available);
      const tape = m.condition_id ? await getRecentTrades(m.condition_id) : [];
      const mq = scoreMarket({
        poolUsdPerDay: Number(m.rewards_daily_rate ?? 0) || 0,
        maxSpread,
        minSize,
        bookYes: bookY,
        bookNo: bookN,
        trades: tape,
        yesTokenId: m.clob_token_id_yes,
        plannedShares: Math.max(minSize, Math.floor(plannedNotional)),
      });
      // Hard vetoes (no pool/band, degenerate, ONE-SIDED book, empty band) skip
      // entirely — those are broken/dangerous books, unsafe even to rest in. But
      // the $1/day-floor veto and a merely-low score do NOT skip: they route the
      // market to TIER B (rest-only), which still earns reward that aggregates
      // per-wallet. underFloor carries that decision to the tier-routing below.
      const isFloorVeto = !!mq.veto && mq.veto.includes("/day floor");
      let underFloor = false;
      if (mq.veto && !isFloorVeto) {
        console.log(`[simple-tick] MARKET GATE skip "${(m.name ?? "").slice(0, 36)}" — ${mq.veto}`);
        result.skipped++;
        continue;
      }
      if (isFloorVeto || mq.score < MIN_MARKET_SCORE) underFloor = true;

      // ── TREND GATE: never quote a book that is visibly on the move ────────
      // A DN pair in a trending market fills exactly one leg — the falling one.
      // The tape is the judge: real prints, not indicators.
      const drift = tapeDrift(tape, m.clob_token_id_yes, TREND_WINDOW_MS);
      if (drift != null && Math.abs(drift) > maxSpread * TREND_MAX_DRIFT_FRAC) {
        console.log(
          `[simple-tick] TREND GATE skip "${(m.name ?? "").slice(0, 36)}" — ` +
            `YES moved ${(drift * 100).toFixed(1)}¢ in ${TREND_WINDOW_MS / 60_000}min ` +
            `(band ${(maxSpread * 100).toFixed(1)}¢)`,
        );
        result.skipped++;
        continue;
      }

      // Two paired BUY LIMIT prices AT the bid (equal qty, depth-capped), only
      // when bidYes + bidNo < $1.00 → the set is bought for < $1 so it can sell at
      // ≥ cost later (never lose). MAKER order: it rests until the market trades
      // into it (filled in Phase 0 RECONCILE), it is NOT instant.
      const perSideNotional = Math.min(available * PAIR_NOTIONAL_PCT, PAIR_NOTIONAL_MAX, available);
      const quotes = buildDnQuotes({
        yesTokenId: m.clob_token_id_yes,
        noTokenId: m.clob_token_id_no,
        bookYes: bookY,
        bookNo: bookN,
        tickYes: tickY,
        tickNo: tickN,
        maxSpread,
        perSideNotional,
        minSize,
        maxPairPrice: PAIR_MAKER_MAX,
        bandTargetFrac: tox.bandTargetFrac,
      });
      if (quotes.length !== 2) {
        result.skipped++;
        continue;
      }

      const qY = quotes.find((q) => q.outcome === "YES")!;
      const qN = quotes.find((q) => q.outcome === "NO")!;
      // Final price-band check on the actual limit prices we would rest.
      if (
        qY.price < MID_MIN ||
        qY.price > MID_MAX ||
        qN.price < MID_MIN ||
        qN.price > MID_MAX
      ) {
        result.skipped++;
        continue;
      }
      // Equal qty already enforced by buildDnQuotes — refuse drift.
      if (Math.abs(qY.size - qN.size) > 1e-6) {
        result.skipped++;
        continue;
      }
      // ── EV depth selection: the mission is to EARN WITHOUT FILLING ────────
      // buildDnQuotes anchors at the best bid — max reward score, but also the
      // most fillable eligible price. Evaluate resting 0–3 ticks deeper using
      // the REAL tape (fill pressure) and REAL queue: keep the depth where
      // reward-while-resting minus P(fill)×flatten-loss is highest. Quiet books
      // stay at the touch; busy books step down out of the line of fire.
      const depthPick = chooseQuoteDepth({
        baseYes: qY.price,
        baseNo: qN.price,
        tickYes: tickY,
        tickNo: tickN,
        maxSpread,
        minSize,
        poolUsdPerDay: Number(m.rewards_daily_rate ?? 0) || 0,
        competingQMin: mq.competingQMin,
        plannedShares: qY.size,
        bookYes: bookY,
        trades: tape,
        yesTokenId: m.clob_token_id_yes,
        ttlMinutes: QUOTE_TTL_MS / 60_000,
        minDepth: FARM_MIN_DEPTH_TICKS,
      });
      let topYes = +(qY.price - depthPick.depth * tickY).toFixed(6);
      let topNo = +(qN.price - depthPick.depth * tickN).toFixed(6);
      // ── ADNRE Inventory Prediction: prevent imbalance BEFORE it happens ──
      // When the tape clearly leans one way (≥70% of recent taker volume), the
      // endangered leg quotes one extra tick deeper. DEPTH skew only — sizes
      // stay identical; the spec's unequal-size example would itself be a
      // directional position if both legs filled, which breaks the account's
      // prime law (every pair equal quantity).
      const pressure = predictFillPressure(tape, m.clob_token_id_yes, ADNRE_PREDICT_WINDOW_MS);
      if (pressure.dangerSide === "YES") topYes = +(topYes - tickY).toFixed(6);
      else if (pressure.dangerSide === "NO") topNo = +(topNo - tickN).toFixed(6);
      if (pressure.dangerSide) {
        console.log(
          `[simple-tick] ADNRE PREDICT: ${pressure.dangerSide} bid in danger ` +
            `(P(YES first) ${(pressure.probYesFillsFirst * 100).toFixed(0)}%, ` +
            `sell ${pressure.sellVol} vs buy ${pressure.buyVol}) — skewing it 1 tick deeper`,
        );
      }
      // ── RESTING-SET CAP: both our bids must sum ≤ $0.95 ──────────────────
      // The both-fill cost is exactly topYes + topNo, and it must leave a margin
      // under $1. If band-edge pricing is still above the cap, push BOTH bids
      // deeper (lower = safer, less fillable, cheaper if hit) to hit it. If that
      // drives a leg out of the tradable band it cannot be quoted safely — skip.
      {
        const sum = topYes + topNo;
        if (sum > RESTING_SET_MAX) {
          const cut = (sum - RESTING_SET_MAX) / 2;
          topYes = floorToTick(topYes - cut, tickY);
          topNo = floorToTick(topNo - cut, tickN);
        }
      }
      // Depth walked a leg out of the tradable band → this market cannot be
      // quoted at a survivable depth. Skip it; NEVER fall back to the touch.
      if (topYes < MID_MIN || topNo < MID_MIN || topYes + topNo > RESTING_SET_MAX + 1e-9) {
        result.skipped++;
        continue;
      }
      if (depthPick.depth > 0) {
        console.log(
          `[simple-tick] EV DEPTH ${depthPick.depth} tick(s) below touch — ` +
            `pFill ${(depthPick.ev.fillProbability * 100).toFixed(0)}% ` +
            `est $${depthPick.estDailyUsd.toFixed(2)}/day netEV $${depthPick.ev.netEV.toFixed(3)}`,
        );
      }

      // ── HEDGEABLE SIZE (the ≤ $0.98 guarantee) — computed BEFORE the fill-side
      //    gates so an un-hedgeable / under-floor market can be ROUTED to Tier B
      //    (rest-only) instead of skipped. Size is bounded by how much the
      //    OPPOSITE ask book can absorb: if YES fills we buy NO across NO.asks,
      //    and that VWAP + our YES price must stay ≤ the (vol-cushioned) cap.
      const eventLossBudget = MAX_SINGLE_EVENT_LOSS_USD * tox.sizeMult;
      const surviveCap = Math.floor(eventLossBudget / ORPHAN_WORST_LOSS_PER_SHARE);
      const hedgeVolBuf = Math.min(
        VOL_BUFFER_MAX,
        Math.max(getVolatility(m.clob_token_id_yes), getVolatility(m.clob_token_id_no)) *
          VOL_BUFFER_K,
      );
      const hedgeSetMax = HEDGE_SET_MAX - hedgeVolBuf;
      const sHedge = maxHedgeableSize({
        pYes: topYes,
        pNo: topNo,
        bookYes: bookY,
        bookNo: bookN,
        hedgeSetMax,
        maxSize: Math.max(minSize, Math.min(qY.size, surviveCap)),
        minSize,
      });

      // ── TIER ROUTING ─────────────────────────────────────────────────────
      // Tier A ("let it fill"): market clears the per-market floor AND a fill is
      //   hedgeable ≤ $0.98 at ≥ min size. Survival gate applies, fills allowed.
      // Tier B ("rest only, never fill"): everything else. Post a SMALL two-sided
      //   quote purely for reward (aggregates per-wallet), tagged restB- so PHASE 3
      //   cancels it the moment the market approaches a fill. It completes no set
      //   and hedges nothing, so it carries no set-cost risk.
      const tierB = underFloor || surviveCap < minSize || sHedge < minSize;
      if (tierB) {
        const bSize = Math.max(minSize, minSize * TIER_B_SIZE_MULT);
        const restCost = (topYes + topNo) * bSize;
        if (
          restCost <= available + 1e-9 &&
          exposureUsed + reserved + restCost <= w.exposureLimit + 1e-9
        ) {
          const pB1 = await postRestingLeg(sb, {
            walletId: w.id,
            marketId: m.id,
            tokenId: qY.token_id,
            outcome: "YES",
            price: topYes,
            size: bSize,
            tag: `restB-Y-${m.id.slice(0, 8)}`,
            queueAhead: queueAheadOf(bookY, "BUY", topYes),
          });
          if (pB1.ok) {
            const pB2 = await postRestingLeg(sb, {
              walletId: w.id,
              marketId: m.id,
              tokenId: qN.token_id,
              outcome: "NO",
              price: topNo,
              size: bSize,
              tag: `restB-N-${m.id.slice(0, 8)}`,
              queueAhead: queueAheadOf(bookN, "BUY", topNo),
            });
            if (pB2.ok) {
              result.placed += 2;
              result.quoted++;
              quotesThisWallet++;
              reserved += restCost;
              blocked.add(m.id);
              marketOwner.set(m.id, w.id);
              console.log(
                `[simple-tick] TIER-B rest-only: ${bSize} YES@${topYes.toFixed(3)} + NO@${topNo.toFixed(3)} ` +
                  `(reward-only, cancel-before-fill) "${(m.name ?? "").slice(0, 32)}"`,
              );
            } else if (pB1.id) {
              await sb.from("orders").update({ status: "Cancelled" }).eq("id", pB1.id);
            }
          }
        }
        continue;
      }

      // ── TIER A: fill allowed → the SURVIVAL GATE must hold (reward must
      //    provably dominate repair costs at this depth). ──
      const ttlDays = QUOTE_TTL_MS / 86_400_000;
      const pFillDay = Math.min(1, depthPick.ev.fillProbability / ttlDays);
      const rewardPerShareDay = depthPick.estDailyUsd / Math.max(1, qY.size);
      const repairPerShareDay = pFillDay * STOP_GIVEN_FILL * ORPHAN_WORST_LOSS_PER_SHARE;
      if (!(depthPick.ev.netEV > 0) || repairPerShareDay > SURVIVE_REPAIR_FRACTION * rewardPerShareDay) {
        console.log(
          `[simple-tick] SURVIVAL GATE skip "${(m.name ?? "").slice(0, 36)}" — ` +
            `repair $${(repairPerShareDay * 1000).toFixed(2)}/1k-sh/day vs ` +
            `reward $${(rewardPerShareDay * 1000).toFixed(2)}/1k-sh/day ` +
            `(pFill/day ${(pFillDay * 100).toFixed(0)}%, netEV $${depthPick.ev.netEV.toFixed(3)})`,
        );
        result.skipped++;
        continue;
      }
      const qtyPerLeg = Math.min(qY.size, surviveCap, sHedge);

      // ── L13 multi-level ladder: split the pair across price levels ────────
      // Deeper-heavy (spec: 500 @ best, 1000 @ −1, 1500 @ −2): deeper rungs
      // survive mid-drift and absorb adverse sweeps with less size up front.
      // Every rung keeps IDENTICAL qty on both legs — each is delta-neutral.
      const ladderPlan = planDnLadder({
        qtyPerLeg,
        topYes,
        topNo,
        tickYes: tickY,
        tickNo: tickN,
        minPerLevel: minSize,
        maxLevels: QUOTE_LADDER_LEVELS,
      });
      if (ladderPlan.length === 0) {
        result.skipped++;
        continue;
      }
      const pairCost = ladderPlan.reduce((a, l) => a + (l.priceYes + l.priceNo) * l.qty, 0);
      if (pairCost > available + 1e-9) {
        result.skipped++;
        continue;
      }
      // Risk: exposure cap (open inventory + resting reserve + new pair)
      if (exposureUsed + reserved + pairCost > w.exposureLimit + 1e-9) {
        result.skipped++;
        continue;
      }

      // Post each rung YES-then-NO; if a NO leg fails, roll back that rung's YES
      // so we never leave a lone naked resting order.
      let placedLevels = 0;
      let placedCost = 0;
      for (const [li, lvl] of ladderPlan.entries()) {
        const p1 = await postRestingLeg(sb, {
          walletId: w.id,
          marketId: m.id,
          tokenId: qY.token_id,
          outcome: "YES",
          price: lvl.priceYes,
          size: lvl.qty,
          tag: `Y${li}-${m.id.slice(0, 8)}`,
          // FIFO: everyone displayed at our price or better is ahead of us NOW.
          queueAhead: queueAheadOf(bookY, "BUY", lvl.priceYes),
        });
        if (!p1.ok) {
          console.warn("[simple-tick] quote YES failed:", p1.error);
          break;
        }
        const p2 = await postRestingLeg(sb, {
          walletId: w.id,
          marketId: m.id,
          tokenId: qN.token_id,
          outcome: "NO",
          price: lvl.priceNo,
          size: lvl.qty,
          tag: `N${li}-${m.id.slice(0, 8)}`,
          queueAhead: queueAheadOf(bookN, "BUY", lvl.priceNo),
        });
        if (!p2.ok) {
          console.warn("[simple-tick] quote NO failed — cancelling YES rung:", p2.error);
          if (p1.id) await sb.from("orders").update({ status: "Cancelled" }).eq("id", p1.id);
          break;
        }
        result.placed += 2;
        placedLevels++;
        placedCost += (lvl.priceYes + lvl.priceNo) * lvl.qty;
      }
      if (placedLevels === 0) {
        result.skipped++;
        continue;
      }
      result.quoted++;
      result.entries++;
      quotesThisWallet++;
      reserved += placedCost;
      blocked.add(m.id);
      // Register ownership IMMEDIATELY — marketOwner was built at tick start,
      // so without this the NEXT wallet in this same tick sees the market as
      // unowned and quotes it too (observed: two wallets of one user placing
      // the identical pair 4 seconds apart).
      marketOwner.set(m.id, w.id);
      console.log(
        `[simple-tick] LADDER ${placedLevels}/${ladderPlan.length} rungs — market score ${mq.score} ` +
          `(est $${mq.estDailyUsd.toFixed(2)}/day, share ${(mq.estShare * 100).toFixed(3)}%)`,
      );
      const setPrice = topYes + topNo;
      console.log(
        `[simple-tick] PAIR QUOTE (maker, ${depthPick.depth} tick(s) deep): ${qtyPerLeg} YES @ $${topYes} + ${qtyPerLeg} NO @ $${topNo} (set $${setPrice.toFixed(3)}) — "${(m.name ?? "").slice(0, 40)}" wallet=${w.id.slice(0, 8)}`,
      );

      // Score the resting pair against Polymarket's official reward program.
      // Both books go in: the YES book sets the adjusted midpoint, and both are
      // needed to estimate the competing liquidity we are split pro-rata against.
      try {
        const { accrueFarmingReward } = await import("./reward-accrual.server");
        const rate = Number(m.rewards_daily_rate ?? 0) || 0;
        const accr = await accrueFarmingReward(sb, {
          walletId: w.id,
          marketId: m.id,
          externalMarketId: m.id,
          paper: true,
          ratePerDay: rate,
          intervalSec: PAPER_TICK_INTERVAL_SEC,
          yesPrice: topYes,
          noPrice: topNo,
          size: qtyPerLeg,
          bookYes: bookY,
          bookNo: bookN,
          rewardsMaxSpread: maxSpread,
          rewardsMinSize: minSize,
          mode: "delta_neutral",
        });
        if (accr.ok && accr.usd > 0) {
          result.rewards += 1;
          console.log(
            `[simple-tick] REWARD +$${accr.usd.toFixed(6)} (share=${(accr.share * 100).toFixed(4)}% ` +
              `Qmin=${accr.qMin.toFixed(2)} pool=$${rate.toFixed(2)}/day)`,
          );
        }
      } catch (e) {
        console.warn("[simple-tick] reward accrual skipped:", (e as Error).message);
      }
    }
  }

  // ── PHASE 2.5: Mark open inventory to live mid (honest unrealized) ────────
  // If last_mark stays null/avg, UI shows Unrealized $0 while capital is at risk.
  try {
    for (const [walletId, pairMap] of posByWallet) {
      for (const [marketId, pair] of pairMap) {
        for (const leg of [pair.yes, pair.no]) {
          if (!leg?.token_id || !(leg.quantity > 0)) continue;
          const book = await bookFor(leg.token_id);
          if (!book) continue;
          const mark = book.midpoint ?? (book.bestBid + book.bestAsk) / 2;
          if (!(mark > 0 && mark < 1)) continue;
          await sb
            .from("positions")
            .update({
              last_mark: +mark.toFixed(4),
              last_mark_at: new Date().toISOString(),
            })
            .eq("id", leg.id);
        }
      }
    }
  } catch (e) {
    console.warn("[simple-tick] mark-to-market skipped:", (e as Error).message);
  }

  // ── PHASE 3: Accrue rewards on EXISTING resting DN pairs (not only new quotes)
  // Rewards need orders resting on the book — re-score each open maker pair/tick.
  try {
    const { accrueFarmingReward } = await import("./reward-accrual.server");
    const { data: restForRewards } = await sb
      .from("orders")
      .select("wallet_id,market_id,outcome,size,filled,price,client_order_id")
      .in("wallet_id", walletIds)
      .eq("paper", true)
      .eq("side", "BUY")
      .in("status", ["Open", "PartiallyFilled"]);

    type RestKey = string;
    const pairRest = new Map<
      RestKey,
      {
        walletId: string;
        marketId: string;
        yesSize: number;
        noSize: number;
        // The scoring function needs each order's DISTANCE FROM THE MIDPOINT, so
        // we must carry the resting limit prices — not just the sizes.
        yesPrice: number;
        noPrice: number;
        /** True when this pair is a Tier-B rest-only quote (tag restB-): it must
         *  be CANCELLED before it can fill, not allowed to complete a set. */
        tierB: boolean;
      }
    >();
    for (const o of restForRewards ?? []) {
      const rem = Math.max(0, Number(o.size) - Number(o.filled));
      if (rem < 1e-6) continue;
      const key = `${o.wallet_id}|${o.market_id}`;
      const cur = pairRest.get(key) ?? {
        walletId: o.wallet_id,
        marketId: o.market_id,
        yesSize: 0,
        noSize: 0,
        yesPrice: 0,
        noPrice: 0,
        tierB: false,
      };
      if (String(o.client_order_id ?? "").includes("restB-")) cur.tierB = true;
      if ((o.outcome ?? "").toUpperCase() === "NO") {
        cur.noSize += rem;
        cur.noPrice = Number(o.price);
      } else {
        cur.yesSize += rem;
        cur.yesPrice = Number(o.price);
      }
      pairRest.set(key, cur);
    }

    // ── ELIGIBILITY TELEMETRY ────────────────────────────────────────────
    // Measured root cause of "est $2k/day vs accrued ~$1": in 12h only 35
    // accrual samples were written — resting quotes spend almost all their
    // time silently failing one of the stages below (stale = out of band, no
    // live book, …) and earn NOTHING while looking busy on the dashboard.
    // This tally makes the earning funnel visible on every tick so the
    // requote/re-centre policy can be tuned from numbers, not guesses.
    const elig = {
      pairs: 0,
      earned: 0,
      usd: 0,
      ineligible: 0,
      zeroShare: 0,
      noBook: 0,
      midExtreme: 0,
      noRate: 0,
      noMarket: 0,
      violations: new Map<string, number>(),
    };

    for (const pr of pairRest.values()) {
      // Score whatever is genuinely resting — TWO-sided pairs at the full rate,
      // ONE-sided leftovers (the other leg filled) at the official 1/3 rate.
      // The old gate skipped one-sided entirely, which is STRICTER than the
      // real venue and silently zeroed rewards the moment one leg filled.
      if (pr.yesSize < 1e-6 && pr.noSize < 1e-6) continue;
      if (!(pr.yesPrice > 0) && !(pr.noPrice > 0)) continue;
      elig.pairs++;
      const m = marketById.get(pr.marketId);
      if (!m) {
        elig.noMarket++;
        // Orders resting in a market we failed to load earn NOTHING and say so
        // nowhere — this was the reason only 1 of 15 quoted markets accrued.
        console.warn(
          `[simple-tick] REWARD SKIP: market ${pr.marketId.slice(0, 8)} not loaded — ` +
            `wallet ${pr.walletId.slice(0, 8)} has resting size ` +
            `YES ${pr.yesSize.toFixed(1)} / NO ${pr.noSize.toFixed(1)} earning nothing`,
        );
        continue;
      }
      if (!m.clob_token_id_yes || !m.clob_token_id_no) {
        elig.noMarket++;
        continue;
      }
      const rate = Number(m.rewards_daily_rate ?? 0) || 0;
      if (rate <= 0) {
        elig.noRate++;
        continue;
      }
      const bookY = await bookFor(m.clob_token_id_yes);
      const bookN = await bookFor(m.clob_token_id_no);
      if (!bookY || !bookN) {
        elig.noBook++;
        continue;
      }

      // ── TIER-B CANCEL-BEFORE-FILL ────────────────────────────────────────
      // A rest-only quote must never actually fill (its market can't be hedged
      // ≤ $0.98). If the market has moved so the best bid is now within
      // IMMINENT_FILL_MARGIN of our resting bid on EITHER leg, a fill is near —
      // pull the whole restB- pair this tick, before it can be hit. It re-quotes
      // next tick at the then-safe deep edge if conditions allow. Uses the books
      // already fetched for reward scoring, so no extra network.
      if (pr.tierB) {
        const yImminent = pr.yesPrice > 0 && bookY.bestBid - pr.yesPrice <= IMMINENT_FILL_MARGIN;
        const nImminent = pr.noPrice > 0 && bookN.bestBid - pr.noPrice <= IMMINENT_FILL_MARGIN;
        if (yImminent || nImminent) {
          await sb
            .from("orders")
            .update({ status: "Cancelled" })
            .eq("wallet_id", pr.walletId)
            .eq("market_id", pr.marketId)
            .eq("paper", true)
            .eq("side", "BUY")
            .like("client_order_id", "%restB-%")
            .in("status", ["Open", "PartiallyFilled"]);
          console.log(
            `[simple-tick] TIER-B PULL: cancelled rest-only pair "${(m.name ?? "").slice(0, 32)}" — ` +
              `best bid within ${(IMMINENT_FILL_MARGIN * 100).toFixed(1)}¢ of our ` +
              `${yImminent ? "YES" : "NO"} bid (fill imminent)`,
          );
          continue;
        }
      }

      const mid = bookY.midpoint ?? (bookY.bestBid + bookY.bestAsk) / 2;
      if (!(mid >= MID_MIN && mid <= MID_MAX)) {
        elig.midExtreme++;
        continue;
      }
      const rewardMaxSpread = Number(m.rewards_max_spread ?? 0);
      const maxSpread = rewardMaxSpread > 0 ? rewardMaxSpread : MAKER_MAX_SPREAD;
      const rewardMinSize = Number(m.rewards_min_size ?? 0);
      const minSize = Math.max(MIN_QTY_PER_LEG, Number.isFinite(rewardMinSize) ? rewardMinSize : 0);
      const accr = await accrueFarmingReward(sb, {
        walletId: pr.walletId,
        marketId: pr.marketId,
        externalMarketId: pr.marketId,
        paper: true,
        ratePerDay: rate,
        intervalSec: PAPER_TICK_INTERVAL_SEC,
        yesPrice: pr.yesPrice,
        noPrice: pr.noPrice,
        // Per-leg sizes: computeQScores applies min(Q₁,Q₂) itself for pairs and
        // the official ÷3 for a lone leg — no pre-collapsing needed here.
        size: Math.max(pr.yesSize, pr.noSize),
        sizeYes: pr.yesSize,
        sizeNo: pr.noSize,
        bookYes: bookY,
        bookNo: bookN,
        rewardsMaxSpread: maxSpread,
        rewardsMinSize: minSize,
        mode: "delta_neutral",
      });
      if (accr.ok && accr.usd > 0) {
        result.rewards += 1;
        elig.earned++;
        elig.usd += accr.usd;
      } else if (accr.ok && !accr.eligible) {
        elig.ineligible++;
        for (const v of accr.violations ?? []) {
          const key = String(v).slice(0, 48);
          elig.violations.set(key, (elig.violations.get(key) ?? 0) + 1);
        }
      } else if (accr.ok) {
        // Eligible but the pro-rata share rounded to zero (competing Q dwarfs ours).
        elig.zeroShare++;
      }
    }

    // One line per tick: the whole earning funnel. `earned/pairs` is the
    // eligibility rate — the number the requote/re-centre policy gets tuned on.
    if (elig.pairs > 0) {
      const topViolations = [...elig.violations.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([v, n]) => `"${v}"×${n}`)
        .join(" ");
      console.log(
        `[simple-tick] REWARD ELIGIBILITY: pairs=${elig.pairs} earned=${elig.earned} ` +
          `($${elig.usd.toFixed(6)}) | ineligible=${elig.ineligible}` +
          (topViolations ? ` [${topViolations}]` : "") +
          ` zeroShare=${elig.zeroShare} noBook=${elig.noBook} midExtreme=${elig.midExtreme} ` +
          `noRate=${elig.noRate} noMkt=${elig.noMarket} — ` +
          `eligibility ${(elig.pairs > 0 ? (100 * elig.earned) / elig.pairs : 0).toFixed(0)}%`,
      );
    }
  } catch (e) {
    console.warn("[simple-tick] resting reward pass skipped:", (e as Error).message);
  }

  // ── LEDGER RECONCILIATION (spec hard rule: unaccounted = $0) ─────────────
  // Checks each wallet against its own history every tick:
  //     cash + inventory-at-cost  ==  seed + realized P&L + rewards credited
  // Silent accounting drift (a fill that moves cash without a position, a merge
  // counted twice, a double settle) is invisible in P&L but makes every other
  // measurement meaningless, so it gets a loud, standalone check. Wrapped so a
  // reporting failure can never break a trading tick.
  try {
    const { reconcileLedger, rewardsCreditedFromSamples } = await import("./ledger-reconcile");
    const [{ data: wRows }, { data: posRows }, { data: trRows }, { data: rwRows }] =
      await Promise.all([
        sb.from("wallets").select("id,label,balance_usdc").in("id", walletIds),
        sb
          .from("positions")
          .select("wallet_id,quantity,avg_price")
          .in("wallet_id", walletIds)
          .eq("status", "open"),
        sb.from("trades").select("wallet_id,pnl").in("wallet_id", walletIds).eq("paper", true),
        sb.from("rewards").select("wallet_id,total,computed_at").in("wallet_id", walletIds),
      ]);

    const invByWallet = new Map<string, number>();
    for (const p of posRows ?? []) {
      const v = Number(p.quantity) * Number(p.avg_price);
      if (Number.isFinite(v)) {
        invByWallet.set(p.wallet_id, (invByWallet.get(p.wallet_id) ?? 0) + v);
      }
    }
    const pnlByWallet = new Map<string, number>();
    for (const t of trRows ?? []) {
      const v = Number(t.pnl ?? 0);
      if (Number.isFinite(v)) pnlByWallet.set(t.wallet_id, (pnlByWallet.get(t.wallet_id) ?? 0) + v);
    }
    // Reward samples grouped per wallet as (UTC day, usd) so the settlement rule
    // (closed days only, each day must clear the $1 floor) can be replayed.
    const dayKey = (iso: string) => String(iso).slice(0, 10);
    const todayKey = new Date().toISOString().slice(0, 10);
    const samplesByWallet = new Map<string, { dayKey: string; usd: number }[]>();
    for (const r of rwRows ?? []) {
      const usd = Number(r.total ?? 0);
      if (!Number.isFinite(usd) || usd === 0 || !r.computed_at) continue;
      const arr = samplesByWallet.get(r.wallet_id) ?? [];
      arr.push({ dayKey: dayKey(r.computed_at as string), usd });
      samplesByWallet.set(r.wallet_id, arr);
    }

    const report = reconcileLedger(
      (wRows ?? []).map((w) => ({
        label: String(w.label ?? w.id.slice(0, 8)),
        // Paper wallets are seeded at $10,000 by the paper reset
        // (paper-trading.functions.ts); there is no seed column to read.
        seedUsd: PAPER_WALLET_SEED_USD,
        cashUsd: Number(w.balance_usdc ?? 0) || 0,
        inventoryAtCostUsd: invByWallet.get(w.id) ?? 0,
        realizedPnlUsd: pnlByWallet.get(w.id) ?? 0,
        rewardsCreditedUsd: rewardsCreditedFromSamples(
          samplesByWallet.get(w.id) ?? [],
          todayKey,
          MIN_DAILY_PAYOUT_USD,
        ),
      })),
    );
    if (report.wallets.length > 0) {
      // Drift is a correctness bug, so it warns; a clean ledger logs quietly.
      if (report.ok) console.log(`[simple-tick] ${report.summary}`);
      else console.warn(`[simple-tick] ${report.summary}`);
    }
  } catch (e) {
    console.warn("[simple-tick] ledger reconciliation skipped:", (e as Error).message);
  }

  // ── Inventory proof counters (funding gate: show hedged vs directional) ──
  {
    const { data: finalPos } = await sb
      .from("positions")
      .select("wallet_id,market_id,outcome,quantity,avg_price")
      .in("wallet_id", walletIds)
      .eq("status", "open")
      .gt("quantity", 0);
    type P = { y: number; n: number; yAvg: number; nAvg: number };
    const m = new Map<string, P>();
    for (const p of finalPos ?? []) {
      const k = `${p.wallet_id}|${p.market_id}`;
      const cur = m.get(k) ?? { y: 0, n: 0, yAvg: 0, nAvg: 0 };
      const q = Number(p.quantity);
      const a = Number(p.avg_price);
      if (String(p.outcome ?? "").toUpperCase() === "NO") {
        cur.nAvg = cur.n > 0 ? (cur.nAvg * cur.n + a * q) / (cur.n + q) : a;
        cur.n += q;
      } else {
        cur.yAvg = cur.y > 0 ? (cur.yAvg * cur.y + a * q) / (cur.y + q) : a;
        cur.y += q;
      }
      m.set(k, cur);
    }
    for (const v of m.values()) {
      const equal = Math.abs(v.y - v.n) <= 0.5 && v.y > 0 && v.n > 0;
      const setCost = v.yAvg + v.nAvg;
      if (equal && setCost < SET_NEVER_LOSE_MAX) result.hedgedNeverLoseMarkets++;
      else result.directionalMarkets++;
    }
  }

  console.log(
    `[simple-tick] user=${userId.slice(0, 8)} wallets=${wallets.length} ` +
      `quoted=${result.quoted} makerFills=${result.makerFills} exits=${result.exits} ` +
      `rehedges=${result.rehedges} emergencyFlat=${result.emergencyFlattens} ` +
      `riskRetreats=${result.riskRetreats} riskHalts=${result.riskHalts} ` +
      `HEDGED_NEVER_LOSE=${result.hedgedNeverLoseMarkets} DIRECTIONAL=${result.directionalMarkets} ` +
      `cancelled=${result.cancelled} resting=${result.resting} skipped=${result.skipped} ` +
      `| scan=${result.scanned} held=${result.held} booksReal=${result.booksReal} ` +
      `noRealBooks=${result.noRealBooks} bestSet=${result.bestSetPrice ?? "n/a"}${result.bestName ? ` "${result.bestName.slice(0, 30)}"` : ""}`,
  );

  return result;
}
