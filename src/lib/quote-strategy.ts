// Professional reward-farming strategy brain — pure math, no I/O.
//
// Implements the decision core of the 18-level architecture:
//   L1  Market Discovery : scoreMarket() — quality score + HARD VETOES
//   L2-3 Queue/Fill      : flowPerMinute(), expectedFillMinutes()
//   L5-6 Fill/Snapshot EV: quoteEV() — snapshots earned vs adverse loss risked
//   L13 Multi-level      : planDnLadder() — spec-shaped, min-size aware
//
// Two vetoes the original spec is missing, both measured on live Polymarket:
//
//   THE $1/DAY FLOOR. Polymarket pays NOTHING for a day under $1, and it does
//   not roll over. Capital split across ten sub-$1/day markets earns exactly
//   zero from all ten. A market must clear the floor AT OUR SIZE or it is not
//   a market — it is decoration.
//
//   THE EMPTY-BAND TRAP. A fat pool with ZERO qualifying competing makers is
//   not free money — it is every professional refusing the risk. Measured live:
//   a $1,000/day pool on a war market with $163 of in-band depth and not one
//   order meeting min_size. The empty band IS the market pricing the danger.
//   Zero competition on a paying pool is a danger signal, never an opportunity.
import {
  adjustedMidpoint,
  competingQMin,
  computeQScores,
  dnQuoteSet,
  qNormal,
  MIN_DAILY_PAYOUT_USD,
  type RewardParams,
} from "./reward-engine";
import { queueAheadOf } from "./paper-matcher.server";
import type { LiveBook, LiveBookRow, TradePrint } from "./market-data.server";

/** VWAP to fill `qty` by walking book levels. Infinity when the side is too thin —
 *  the honest answer, and the one that stops a caller inventing a fill the book
 *  cannot actually provide. Lives here (the lower utility layer) so both the
 *  hedge decision and the hedgeable-size gate can share it without a cycle. */
export function vwapToFill(levels: LiveBookRow[], qty: number): number {
  if (!(qty > 0)) return Infinity;
  let remaining = qty;
  let cost = 0;
  for (const lvl of levels) {
    if (remaining <= 1e-9) break;
    const take = Math.min(remaining, lvl.size);
    cost += take * lvl.price;
    remaining -= take;
  }
  if (remaining > 1e-9) return Infinity; // not enough depth to complete the clip
  return cost / qty;
}

// ── Hedgeability sizing — guarantee every set completes ≤ HEDGE cap ──────────
//
// THE HARD RULE: a completed set (YES+NO) must never cost more than the hedge
// cap ($0.98). Our two RESTING bids we price ourselves (their sum is the
// both-fill cost, ≤ $0.95). The dangerous case is a ONE-sided fill: if YES fills
// we must buy NO, and the price we actually pay is whatever the NO ASK book
// offers for our size — walking deeper into the book costs more. So the size we
// dare quote is bounded by how much the opposite ask book can hedge while the
// set stays ≤ cap. Deep book ⇒ big size; thin book ⇒ small size or zero.
//
// vwapToFill walks the ask book and returns Infinity past its depth, so an
// un-hedgeable clip fails the test outright. VWAP is monotonic non-decreasing in
// size, so the feasible sizes form a prefix [minSize .. S*]; we return S*.

export function maxHedgeableSize(opts: {
  /** Our intended YES bid price. */
  pYes: number;
  /** Our intended NO bid price. */
  pNo: number;
  bookYes: LiveBook;
  bookNo: LiveBook;
  /** Set may not exceed this after a worst-case taker hedge (0.98). */
  hedgeSetMax: number;
  /** Largest size we would otherwise quote (surviveCap / planned). */
  maxSize: number;
  /** Reward min size; below this a quote is pointless, so return 0. */
  minSize: number;
}): number {
  const { pYes, pNo, bookYes, bookNo, hedgeSetMax, maxSize, minSize } = opts;
  if (!(maxSize >= minSize) || minSize <= 0) return 0;

  // Feasible at size S iff BOTH one-sided hedges keep the set ≤ cap:
  //   YES fills → buy NO across NO.asks : pYes + vwap(NO.asks, S) ≤ cap
  //   NO  fills → buy YES across YES.asks: pNo  + vwap(YES.asks, S) ≤ cap
  const feasible = (s: number): boolean =>
    pYes + vwapToFill(bookNo.asks, s) <= hedgeSetMax + 1e-9 &&
    pNo + vwapToFill(bookYes.asks, s) <= hedgeSetMax + 1e-9;

  if (!feasible(minSize)) return 0; // cannot even hedge the smallest clip

  // Binary-search the largest feasible size in [minSize, maxSize].
  let lo = minSize;
  let hi = maxSize;
  // Integer shares: search to 1-share resolution.
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (feasible(mid)) lo = mid;
    else hi = mid;
  }
  return feasible(hi) ? hi : lo;
}

// ── L2/L3: queue + fill-time from the REAL trade tape ───────────────────────

/** Taker flow (shares/min) that would hit a resting order at `limitPrice`.
 *  For a BUY that is SELL prints at or below the limit; measured over the span
 *  of the tape we actually have. Returns 0 when the tape shows none. */
export function flowPerMinute(
  trades: TradePrint[],
  tokenId: string,
  side: "BUY" | "SELL",
  limitPrice: number,
  nowMs = Date.now(),
): number {
  let vol = 0;
  let oldest = nowMs;
  for (const t of trades) {
    if (t.asset !== tokenId) continue;
    if (t.timestampMs < oldest) oldest = t.timestampMs;
    const hits =
      side === "BUY"
        ? t.side === "SELL" && t.price <= limitPrice + 1e-9
        : t.side === "BUY" && t.price >= limitPrice - 1e-9;
    if (hits) vol += t.size;
  }
  const windowMin = Math.max(1, (nowMs - oldest) / 60_000);
  return vol / windowMin;
}

/** Minutes until incoming flow chews through the queue ahead of us.
 *  Infinity when there is no qualifying flow — the honest answer for a market
 *  where nobody is trading into our side. */
export function expectedFillMinutes(queueAhead: number, flowPerMin: number): number {
  if (!(flowPerMin > 0)) return Infinity;
  return Math.max(0, queueAhead) / flowPerMin;
}

/** Signed price drift of a token over the trailing window, from the REAL tape:
 *  last print − first print inside the window. A market that has moved most of
 *  a reward band in an hour is TRENDING — quoting into it is how DN bids get
 *  filled one-sided (the falling leg fills, the other never does). Returns
 *  null when the tape is too thin to judge (fewer than 2 prints in-window):
 *  silence is not evidence of a trend, and callers must not treat it as one. */
export function tapeDrift(
  trades: TradePrint[],
  tokenId: string,
  windowMs: number,
  nowMs = Date.now(),
): number | null {
  const cutoff = nowMs - windowMs;
  let first: TradePrint | null = null;
  let last: TradePrint | null = null;
  for (const t of trades) {
    if (t.asset !== tokenId || t.timestampMs < cutoff) continue;
    if (!first || t.timestampMs < first.timestampMs) first = t;
    if (!last || t.timestampMs >= last.timestampMs) last = t;
  }
  if (!first || !last || first === last) return null;
  return last.price - first.price;
}

// ── L5/L6: expected value of ONE candidate quote ────────────────────────────

export type QuoteEV = {
  /** Minutes the quote is expected to survive (fill or TTL, whichever first). */
  expectedLifetimeMin: number;
  /** Reward snapshots ≈ 1/min on Polymarket. */
  expectedSnapshots: number;
  /** $ earned from rewards over the expected lifetime. */
  expectedRewardUsd: number;
  /** Probability the quote fills within the TTL (crude linear hazard). */
  fillProbability: number;
  /** $ lost if filled adversely and flattened: ~half the spread × size. */
  adverseLossUsd: number;
  /** The number that decides: reward − pFill × adverseLoss. */
  netEV: number;
};

/**
 * The spec's Quote A vs Quote B, made precise:
 *   A: 18% fill, $0.80 reward, $0.04 loss → EV ≈ +$0.79   ← better
 *   B: 75% fill, $0.20 reward, $0.30 loss → EV ≈ −$0.03
 * The best quote is NOT the one most likely to fill — for a reward farmer a
 * fill is usually the bad outcome. We are paid to rest, not to trade.
 */
export function quoteEV(opts: {
  /** Honest $/day this quote earns while resting (pool × our pro-rata share). */
  estDailyRewardUsd: number;
  expectedFillMinutes: number;
  ttlMinutes: number;
  /** Book spread on this leg — the bound on a flatten loss. */
  spread: number;
  sizeShares: number;
}): QuoteEV {
  const ttl = Math.max(1, opts.ttlMinutes);
  const fillMin = Math.max(0.01, opts.expectedFillMinutes);
  const expectedLifetimeMin = Math.min(ttl, fillMin);
  const expectedSnapshots = Math.floor(expectedLifetimeMin);
  const expectedRewardUsd = opts.estDailyRewardUsd * (expectedLifetimeMin / 1440);
  const fillProbability = Number.isFinite(fillMin) ? Math.min(1, ttl / fillMin) : 0;
  // If filled, the fill was adverse more often than not (that is what being a
  // maker means); bound the loss at the grace-policy flatten: ~half the spread.
  const adverseLossUsd = (Math.max(0, opts.spread) / 2) * opts.sizeShares;
  const netEV = expectedRewardUsd - fillProbability * adverseLossUsd;
  return {
    expectedLifetimeMin,
    expectedSnapshots,
    expectedRewardUsd,
    fillProbability,
    adverseLossUsd,
    netEV,
  };
}

// ── L1: Market Discovery — quality score with hard vetoes ───────────────────

export type MarketScoreInput = {
  /** Market's daily reward pool in USD (rewards_daily_rate). */
  poolUsdPerDay: number;
  /** rewards_max_spread in PRICE units (0.035 = 3.5¢). */
  maxSpread: number;
  /** rewards_min_size (shares). */
  minSize: number;
  bookYes: LiveBook;
  bookNo: LiveBook;
  /** Recent tape for the market (both tokens). */
  trades: TradePrint[];
  yesTokenId: string;
  /** Shares per leg we intend to quote. */
  plannedShares: number;
  nowMs?: number;
};

export type MarketScore = {
  /** 0–100. Zero when vetoed. */
  score: number;
  /** Human-readable reason this market must NOT be traded, or null. */
  veto: string | null;
  /** Honest $/day at our size, after the pro-rata denominator. */
  estDailyUsd: number;
  /** Our modelled pro-rata share, 0..1. */
  estShare: number;
  competingQMin: number;
  /** Taker flow into a bid at the YES touch, shares/min (fill pressure). */
  flowPerMin: number;
  components: {
    efficiency: number;
    validation: number;
    stability: number;
    patience: number;
  };
};

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** Order-book one-sidedness ∈ [−1, 1]: (bidDepth − askDepth)/(bidDepth + askDepth).
 *  Negative = ask-heavy (sellers stacked; our BUY bid is run over as price falls);
 *  positive = bid-heavy (buyers stacked; the other leg's bid is run over as price
 *  rises). Either extreme is the "one leg fills, the other never does" trap.
 *  Mirrors engine/market/analyzers.ts so the LIVE path uses the same measure. */
export function bookDepthImbalance(book: LiveBook): number {
  const bid = book.bids.reduce((a, l) => a + l.size, 0);
  const ask = book.asks.reduce((a, l) => a + l.size, 0);
  return bid + ask > 0 ? (bid - ask) / (bid + ask) : 0;
}

/** A book more one-sided than this (in EITHER direction) is refused at entry.
 *  Back to 0.6: hedgeability sizing is the safety guarantee now, so this only
 *  vetoes strongly skewed books (a wall of asks whose thin bids would make even
 *  a small clip un-hedgeable) — moderate skews are handled by the size gate. */
export const MAX_BOOK_IMBALANCE = 0.6;

export function scoreMarket(input: MarketScoreInput): MarketScore {
  const now = input.nowMs ?? Date.now();
  const zero = (veto: string): MarketScore => ({
    score: 0,
    veto,
    estDailyUsd: 0,
    estShare: 0,
    competingQMin: 0,
    flowPerMin: 0,
    components: { efficiency: 0, validation: 0, stability: 0, patience: 0 },
  });

  if (!(input.poolUsdPerDay > 0)) return zero("no reward pool");
  if (!(input.maxSpread > 0)) return zero("no reward band");

  const mid =
    adjustedMidpoint(input.bookYes.bids, input.bookYes.asks, input.minSize) ??
    input.bookYes.midpoint;
  if (!(mid > 0 && mid < 1)) return zero("degenerate book");

  // VETO: a heavily ONE-SIDED book. When one side's resting depth dwarfs the
  // other, price is about to run that way — a delta-neutral pair then fills only
  // the losing (falling) leg while the other never completes under $1, forcing an
  // expensive hedge or below-cost flatten. This is the exact microstructure that
  // produced the $1.065 Israel×Iran ceasefire completion (bids ~980 vs asks
  // ~6,660 sh ⇒ imbalance −0.74). Refuse it here rather than pay for it later.
  // Both legs' books are checked; complementary tokens mirror, but a stale
  // snapshot may not, so we take the worse of the two.
  const imbYes = bookDepthImbalance(input.bookYes);
  const imbNo = bookDepthImbalance(input.bookNo);
  const worstImb = Math.abs(imbYes) >= Math.abs(imbNo) ? imbYes : imbNo;
  if (Math.abs(worstImb) > MAX_BOOK_IMBALANCE) {
    return zero(
      `ONE-SIDED BOOK (imbalance ${worstImb.toFixed(2)}, |·| > ${MAX_BOOK_IMBALANCE}) — ` +
        `price about to run; a DN pair fills only the losing leg`,
    );
  }

  const params: RewardParams = { midYes: mid, maxSpread: input.maxSpread, minSize: input.minSize };
  const competing = competingQMin(input.bookYes, input.bookNo, params);

  // VETO: the empty-band trap. A paying pool nobody will quote is professionals
  // refusing the risk — the reward exists BECAUSE the danger does.
  if (!(competing > 0)) {
    return zero("EMPTY REWARD BAND on a paying pool — pros refused this risk; so do we");
  }

  // Our planned two-sided quote at half the band (the tick quotes at the bid,
  // which is usually tighter — this is the conservative estimate).
  const halfBand = input.maxSpread / 2;
  const ours = computeQScores(
    dnQuoteSet(mid - halfBand, 1 - mid - halfBand, input.plannedShares),
    params,
  );
  const share = qNormal(ours.qMin, competing);
  const estDailyUsd = input.poolUsdPerDay * share;

  // VETO: the $1/day floor. Under it, Polymarket pays exactly zero — forever.
  if (estDailyUsd < MIN_DAILY_PAYOUT_USD) {
    return {
      ...zero(
        `under the $${MIN_DAILY_PAYOUT_USD}/day floor at our size ` +
          `($${estDailyUsd.toFixed(2)}/day) — pays ZERO; concentrate capital or skip`,
      ),
      estDailyUsd,
      estShare: share,
      competingQMin: competing,
    };
  }

  // Components, each 0..1 --------------------------------------------------
  // Efficiency: honest reward per dollar locked (~$1/set per share pair).
  const capital = Math.max(1, input.plannedShares);
  const apy = (estDailyUsd * 365) / capital;
  const efficiency = clamp01(apy / 0.25); // 25%+ APY = full marks

  // Validation: qualifying competition proves professionals accept the risk.
  // Log-scaled; ~50k score-units of competing Q_min = full marks.
  const validation = clamp01(Math.log10(competing + 1) / Math.log10(50_000));

  // Stability: realized price range on the tape, relative to mid.
  const prices = input.trades
    .filter((t) => t.asset === input.yesTokenId)
    .map((t) => t.price);
  let stability = 0.5; // no tape → neutral, not perfect
  if (prices.length >= 3) {
    const range = Math.max(...prices) - Math.min(...prices);
    stability = clamp01(1 - range / Math.max(0.01, mid) / 0.05); // 5% range → 0
  }

  // Patience: how long a bid at the touch survives before flow reaches it.
  // Slow fills are GOOD for a farmer. ≥6h expected fill = full marks.
  const queue = input.bookYes.bids
    .filter((l) => l.price >= input.bookYes.bestBid - 1e-9)
    .reduce((a, l) => a + l.size, 0);
  const flow = flowPerMinute(input.trades, input.yesTokenId, "BUY", input.bookYes.bestBid, now);
  const fillMin = expectedFillMinutes(queue, flow);
  const patience = Number.isFinite(fillMin) ? clamp01(fillMin / 360) : 1;

  const score = Math.round(
    100 * (0.35 * efficiency + 0.2 * validation + 0.25 * stability + 0.2 * patience),
  );

  return {
    score,
    veto: null,
    estDailyUsd,
    estShare: share,
    competingQMin: competing,
    flowPerMin: flow,
    components: {
      efficiency: Math.round(efficiency * 100),
      validation: Math.round(validation * 100),
      stability: Math.round(stability * 100),
      patience: Math.round(patience * 100),
    },
  };
}

// ── EV-driven quote depth: earn WITHOUT filling ─────────────────────────────

export type DepthCandidate = {
  depth: number;
  priceYes: number;
  priceNo: number;
  estDailyUsd: number;
  fillProbability: number;
  netEV: number;
};

export type DepthChoice = {
  /** Ticks BELOW the base (touch-anchored) prices. 0 = quote at the base. */
  depth: number;
  ev: QuoteEV;
  estDailyUsd: number;
  evaluated: DepthCandidate[];
};

/**
 * The mission, made executable: REWARD FARMING wants orders that rest and earn,
 * not orders that fill. A fill converts a paying quote into inventory risk.
 *
 * The base quote (from buildDnQuotes) anchors AT the best bid — the highest
 * reward score but also the most fillable eligible price. Each tick deeper:
 *   • reward decays QUADRATICALLY  (S = ((v−s)/v)²  — the official formula)
 *   • fill risk drops FASTER: the queue ahead grows (everything above us fills
 *     first) while qualifying taker flow at or below our price shrinks — both
 *     measured from the live book and the real trade tape, not assumed.
 *
 * We evaluate depth 0..maxDepth and keep the argmax of
 *     netEV = reward-while-resting − P(fill) × flatten-loss.
 * Ties go DEEPER (safer). Quiet markets pick 0 (nothing to fear, take the full
 * score); busy books walk down until the fill risk stops paying for itself.
 */
export function chooseQuoteDepth(opts: {
  baseYes: number;
  baseNo: number;
  tickYes: number;
  tickNo: number;
  maxSpread: number;
  minSize: number;
  poolUsdPerDay: number;
  competingQMin: number;
  plannedShares: number;
  bookYes: LiveBook;
  trades: TradePrint[];
  yesTokenId: string;
  ttlMinutes: number;
  maxDepth?: number;
  /** Floor on depth. 1 = NEVER quote at the touch: the touch is the most
   *  fillable eligible price, and for a farmer a fill is the failure mode. */
  minDepth?: number;
  nowMs?: number;
}): DepthChoice {
  const maxDepth = Math.max(0, opts.maxDepth ?? 3);
  const minDepth = Math.min(Math.max(0, opts.minDepth ?? 0), maxDepth);
  const now = opts.nowMs ?? Date.now();
  const mid =
    adjustedMidpoint(opts.bookYes.bids, opts.bookYes.asks, opts.minSize) ??
    opts.bookYes.midpoint;
  const params: RewardParams = {
    midYes: mid,
    maxSpread: opts.maxSpread,
    minSize: opts.minSize,
  };

  const evaluated: DepthCandidate[] = [];
  let best: { cand: DepthCandidate; ev: QuoteEV } | null = null;

  for (let d = minDepth; d <= maxDepth; d++) {
    const priceYes = +(opts.baseYes - d * opts.tickYes).toFixed(6);
    const priceNo = +(opts.baseNo - d * opts.tickNo).toFixed(6);
    if (priceYes <= opts.tickYes || priceNo <= opts.tickNo) break;

    // Reward at this depth, honestly diluted by the competition.
    const q = computeQScores(dnQuoteSet(priceYes, priceNo, opts.plannedShares), params);
    if (!(q.qMin > 0)) break; // fell out of the reward band — deeper is pointless
    const share = qNormal(q.qMin, opts.competingQMin);
    const estDailyUsd = opts.poolUsdPerDay * share;

    // Fill risk at this depth, from the REAL book and the REAL tape.
    const queue = queueAheadOf(opts.bookYes, "BUY", priceYes);
    const flow = flowPerMinute(opts.trades, opts.yesTokenId, "BUY", priceYes, now);
    const ev = quoteEV({
      estDailyRewardUsd: estDailyUsd,
      expectedFillMinutes: expectedFillMinutes(queue, flow),
      ttlMinutes: opts.ttlMinutes,
      spread: opts.bookYes.spread,
      sizeShares: opts.plannedShares,
    });

    const cand: DepthCandidate = {
      depth: d,
      priceYes,
      priceNo,
      estDailyUsd,
      fillProbability: ev.fillProbability,
      netEV: ev.netEV,
    };
    evaluated.push(cand);
    // >= so that on a tie the DEEPER (safer) depth wins.
    if (!best || cand.netEV >= best.cand.netEV) best = { cand, ev };
  }

  if (!best) {
    // Nothing evaluable (degenerate) — stay at the base and let downstream
    // guards decide; zero-EV so callers can see this was a fallback.
    const ev = quoteEV({
      estDailyRewardUsd: 0,
      expectedFillMinutes: Infinity,
      ttlMinutes: opts.ttlMinutes,
      spread: opts.bookYes.spread,
      sizeShares: opts.plannedShares,
    });
    return { depth: minDepth, ev, estDailyUsd: 0, evaluated };
  }

  return {
    depth: best.cand.depth,
    ev: best.ev,
    estDailyUsd: best.cand.estDailyUsd,
    evaluated,
  };
}

// ── L13: multi-level DN ladder ──────────────────────────────────────────────

export type LadderLevel = { priceYes: number; priceNo: number; qty: number };

/**
 * Split one DN pair across up to `maxLevels` price levels, DEEPER-HEAVY per the
 * spec (500 @ best, 1000 @ −1 tick, 1500 @ −2 ticks). Deeper levels survive
 * mid-drift (staying reward-eligible longer) and absorb adverse sweeps with
 * less size at the front — smoother fills, smaller inventory shock.
 *
 * Every level must independently meet `minPerLevel` (Polymarket scores each
 * ORDER against min_incentive_size). When qty can't support the full ladder,
 * levels collapse from the front until each survivor qualifies.
 *
 * Both legs keep IDENTICAL qty per level — each rung is itself delta-neutral.
 */
export function planDnLadder(opts: {
  qtyPerLeg: number;
  topYes: number;
  topNo: number;
  tickYes: number;
  tickNo: number;
  minPerLevel: number;
  maxLevels?: number;
  /** Front-to-back size split; spec-shaped default. */
  weights?: number[];
}): LadderLevel[] {
  const maxLevels = Math.max(1, opts.maxLevels ?? 3);
  const weights = opts.weights ?? [0.2, 0.3, 0.5];
  const { qtyPerLeg, topYes, topNo, tickYes, tickNo, minPerLevel } = opts;
  if (!(qtyPerLeg >= minPerLevel)) return [];

  // Try N levels, N-1, ... 1 until every level meets the per-order minimum and
  // every price stays positive.
  for (let n = Math.min(maxLevels, weights.length); n >= 1; n--) {
    const w = weights.slice(-n); // keep the deep-heavy tail of the split
    const wSum = w.reduce((a, b) => a + b, 0);
    const sizes = w.map((x) => Math.floor((qtyPerLeg * x) / wSum));
    // Put rounding remainder on the deepest (largest) level.
    sizes[sizes.length - 1] += qtyPerLeg - sizes.reduce((a, b) => a + b, 0);

    const levels: LadderLevel[] = [];
    let ok = true;
    for (let i = 0; i < n; i++) {
      const priceYes = +(topYes - i * tickYes).toFixed(6);
      const priceNo = +(topNo - i * tickNo).toFixed(6);
      const qty = +sizes[i].toFixed(2);
      if (qty < minPerLevel || priceYes <= tickYes || priceNo <= tickNo) {
        ok = false;
        break;
      }
      levels.push({ priceYes, priceNo, qty });
    }
    if (ok) return levels;
  }
  return [{ priceYes: topYes, priceNo: topNo, qty: +qtyPerLeg.toFixed(2) }];
}
