// Standalone runner — `bun run src/lib/__tests__/reward-engine.test.ts`
//
// Pins the reward engine to Polymarket's OFFICIAL spec:
//   https://docs.polymarket.com/market-makers/liquidity-rewards
//
// Every assertion below is traceable to a documented equation. If Polymarket
// changes the program, these tests are what should fail first.
import { strict as assert } from "node:assert";
import {
  REWARD_SCALING_C,
  MIN_DAILY_PAYOUT_USD,
  orderScore,
  adjustedMidpoint,
  computeQScores,
  dnQuoteSet,
  competingQMin,
  qNormal,
  accrueReward,
  payableToday,
  type RewardParams,
} from "../reward-engine";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

const near = (a: number, b: number, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) < eps, `expected ${b}, got ${a}`);

// ── Eq. 1: S(v, s) = ((v − s)/v)² · b ───────────────────────────────────────

test("Eq1: an order AT the midpoint scores the maximum, 1.0", () => {
  near(orderScore(0.03, 0), 1);
});

test("Eq1: at HALF the max spread the score is 0.25 — NOT 0.75", () => {
  // This is the exact bug in the old engine. It computed 1 − (s/v)² = 0.75.
  // The spec is ((v − s)/v)² = (1 − 0.5)² = 0.25. A 3× overstatement.
  near(orderScore(0.03, 0.015), 0.25);
  assert.notEqual(orderScore(0.03, 0.015), 0.75);
});

test("Eq1: the max-spread band is a HARD cutoff — at or beyond v scores zero", () => {
  assert.equal(orderScore(0.03, 0.03), 0, "at the boundary → 0");
  assert.equal(orderScore(0.03, 0.05), 0, "beyond it → 0, never positive again");
});

test("Eq1: the promo multiplier b scales the score linearly", () => {
  near(orderScore(0.03, 0.015, 2), 0.5);
});

// ── Size-cutoff-adjusted midpoint ───────────────────────────────────────────

test("adjusted midpoint IGNORES dust levels below min_incentive_size", () => {
  // A 1-share dust bid at 0.60 must not drag the midpoint; the real bid is 0.50.
  const bids = [{ price: 0.6, size: 1 }, { price: 0.5, size: 500 }];
  const asks = [{ price: 0.52, size: 500 }];
  near(adjustedMidpoint(bids, asks, 100)!, 0.51);
});

// ── Eqs. 2–4: Q_one / Q_two / Q_min ─────────────────────────────────────────

const P: RewardParams = { midYes: 0.5, maxSpread: 0.03, minSize: 5 };

test("BUY NO counts as an ASK on YES — so DN (BUY YES + BUY NO) is TWO-SIDED", () => {
  // This is the load-bearing fact for the whole strategy. YES bid @0.485 and
  // NO bid @0.485 (NO mid = 0.5) are each 0.015 from their midpoint.
  const q = computeQScores(dnQuoteSet(0.485, 0.485, 100), P);
  assert.ok(q.qOne > 0, "BUY YES lands in Q_one");
  assert.ok(q.qTwo > 0, "BUY NO lands in Q_two — NOT in Q_one");
  near(q.qOne, q.qTwo);
  // Each side: S(0.03, 0.015) = 0.25, × 100 shares = 25.
  near(q.qOne, 25);
  // Balanced → min(25,25)=25 beats max(25/3,25/3)=8.33 → Q_min = 25.
  near(q.qMin, 25);
  assert.ok(q.eligible);
});

test("Eq4 in-range: one-sided liquidity still scores, but only at 1/c", () => {
  const oneSided = computeQScores(
    { bidsYes: [{ price: 0.485, size: 100 }], asksYes: [], bidsNo: [], asksNo: [] },
    P,
  );
  near(oneSided.qOne, 25);
  near(oneSided.qTwo, 0);
  // max( min(25,0), max(25/3, 0) ) = max(0, 8.333…) = 8.333…
  near(oneSided.qMin, 25 / REWARD_SCALING_C);
  assert.ok(oneSided.qMin < 25, "one-sided is penalised versus two-sided");
});

test("Eq4 EXTREME midpoint: one-sided liquidity scores exactly ZERO", () => {
  const extreme: RewardParams = { ...P, midYes: 0.05 }; // below 0.10
  const q = computeQScores(
    { bidsYes: [{ price: 0.045, size: 100 }], asksYes: [], bidsNo: [], asksNo: [] },
    extreme,
  );
  assert.ok(q.twoSidedRequired, "tails require two-sided");
  assert.equal(q.qMin, 0, "min(Q_one, 0) = 0 — no reward at all");
  assert.equal(q.eligible, false);
});

test("orders below min_incentive_size do not score", () => {
  const q = computeQScores(dnQuoteSet(0.485, 0.485, 2), { ...P, minSize: 5 });
  assert.equal(q.qMin, 0, "2 shares < min size 5 → nothing scores");
});

test("an order outside the max-spread band contributes nothing", () => {
  // 0.04 away from a 0.03 band.
  const q = computeQScores(dnQuoteSet(0.46, 0.46, 100), P);
  assert.equal(q.qMin, 0);
});

test("score scales LINEARLY with size (the old engine capped it at 1)", () => {
  const small = computeQScores(dnQuoteSet(0.485, 0.485, 100), P);
  const big = computeQScores(dnQuoteSet(0.485, 0.485, 1000), P);
  near(big.qMin, small.qMin * 10);
});

test("tighter quotes beat wider ones QUADRATICALLY", () => {
  const tight = computeQScores(dnQuoteSet(0.495, 0.495, 100), P); // 0.005 out
  const wide = computeQScores(dnQuoteSet(0.475, 0.475, 100), P); // 0.025 out
  // S(0.005) = (1 - 1/6)² = 0.6944…  ; S(0.025) = (1 - 5/6)² = 0.02777…
  near(tight.qMin, 100 * Math.pow((0.03 - 0.005) / 0.03, 2));
  near(wide.qMin, 100 * Math.pow((0.03 - 0.025) / 0.03, 2));
  assert.ok(tight.qMin > wide.qMin * 20, "quadratic decay is steep");
});

// ── Eq. 5–7: pro-rata share ─────────────────────────────────────────────────

test("Eq5: our share is diluted by the competing book — the missing denominator", () => {
  const ours = computeQScores(dnQuoteSet(0.485, 0.485, 100), P).qMin; // 25
  // A deep competing book at the same distance.
  const book = { bids: [{ price: 0.485, size: 9900 }], asks: [{ price: 0.515, size: 9900 }] };
  const competing = competingQMin(book, book, P);
  const share = qNormal(ours, competing);
  assert.ok(share > 0 && share < 0.02, `tiny share expected, got ${share}`);
  // The old model effectively used share = 1 — i.e. it paid us the WHOLE pool.
  assert.ok(share < 0.5, "we are not the only maker in the market");
});

test("Eq5: with no competition our share is 1", () => {
  const ours = computeQScores(dnQuoteSet(0.485, 0.485, 100), P).qMin;
  near(qNormal(ours, 0), 1);
});

test("accrual pro-rates the daily pool over the interval", () => {
  // $100/day pool, 10% share, one hour → 100 × 0.10 × (3600/86400) = $0.4166…
  near(accrueReward(100, 0.1, 3600), 100 * 0.1 * (3600 / 86_400));
});

// ── The $1/day floor ────────────────────────────────────────────────────────

test("a day below $1 pays NOTHING — and does not roll over", () => {
  assert.equal(payableToday(0.99), 0, "sub-$1 days are simply not paid");
  assert.equal(payableToday(0.04), 0);
  assert.equal(payableToday(MIN_DAILY_PAYOUT_USD), MIN_DAILY_PAYOUT_USD);
  assert.equal(payableToday(2.5), 2.5);
});

test("REALITY CHECK: a small wallet on a busy market earns nothing", () => {
  // $500 wallet quoting 100 shares/side into a market with a $50/day pool and a
  // deep competing book. This is the honest number the old engine hid behind a
  // $15/day cap — which on a $500 wallet implied over 1,000% APY.
  const ours = computeQScores(dnQuoteSet(0.485, 0.485, 100), P).qMin;
  const book = { bids: [{ price: 0.485, size: 50_000 }], asks: [{ price: 0.515, size: 50_000 }] };
  const share = qNormal(ours, competingQMin(book, book, P));
  const daily = accrueReward(50, share, 86_400);
  assert.ok(daily < 1, `honest daily reward ${daily.toFixed(4)} is under the $1 floor`);
  assert.equal(payableToday(daily), 0, "…so Polymarket pays ZERO");
});

let failed = 0;
for (const t of tests) {
  try {
    t.run();
    console.log(`  ok  ${t.name}`);
  } catch (e) {
    failed++;
    console.error(`  FAIL  ${t.name}\n        ${(e as Error).message}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
