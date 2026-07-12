// Standalone runner — validates the delta-neutral MAKER machinery that the
// paper tick relies on: (1) simulateFill's CONSERVATIVE strictCross model — a
// resting BUY fills ONLY when the ask trades strictly THROUGH its price, never
// at-touch; and (2) buildDnQuotes' relaxed `maxPairPrice` ceiling that lets tight
// real books (bids summing to 0.999) qualify at a strict, never-lose profit.
// Plain assertion harness — no test framework.
import { strict as assert } from "node:assert";
import { simulateFill } from "../paper-matcher.server";
import { buildDnQuotes } from "../dn-strategy";
import type { LiveBook } from "../market-data.server";

const YES = "tok_yes_111";
const NO = "tok_no_222";

/** A book with explicit ladders so we can test fill depth precisely. */
function ladder(bids: [number, number][], asks: [number, number][]): LiveBook {
  const b = bids.map(([price, size]) => ({ price, size }));
  const a = asks.map(([price, size]) => ({ price, size }));
  return {
    bids: b,
    asks: a,
    bestBid: b[0]?.price ?? 0,
    bestAsk: a[0]?.price ?? 0,
    midpoint: +(((b[0]?.price ?? 0) + (a[0]?.price ?? 0)) / 2).toFixed(4),
    spread: +((a[0]?.price ?? 0) - (b[0]?.price ?? 0)).toFixed(4),
    ts: 0,
  };
}

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

// ── strictCross maker-fill honesty ──────────────────────────────────────────

test("strictCross: resting BUY does NOT fill AT-TOUCH (ask == limit)", () => {
  // Resting BUY @ 0.025; best ask sits AT 0.025 → queue position unknown, no fill.
  const book = ladder([[0.024, 500]], [[0.025, 500]]);
  const r = simulateFill({ side: "BUY", limitPrice: 0.025, size: 100, book, strictCross: true });
  assert.equal(r.filledSize, 0, "must not fill at-touch under strictCross");
});

test("strictCross: resting BUY does NOT fill when ask is ABOVE limit", () => {
  // Morocco-style tight book: our bid 0.025, ask 0.026 → market hasn't come to us.
  const book = ladder([[0.025, 500]], [[0.026, 500]]);
  const r = simulateFill({ side: "BUY", limitPrice: 0.025, size: 100, book, strictCross: true });
  assert.equal(r.filledSize, 0, "no fill until the ask trades strictly through");
});

test("strictCross: resting BUY FILLS only when ask trades THROUGH (ask < limit)", () => {
  // The market moved down into our bid: ask 0.024 < our 0.025 → we fill.
  const book = ladder([[0.023, 500]], [[0.024, 80]]);
  const r = simulateFill({ side: "BUY", limitPrice: 0.025, size: 100, book, strictCross: true });
  assert.equal(r.filledSize, 80, "fills the through-priced ask depth");
  assert.ok(r.vwap <= 0.025 + 1e-9, "maker never pays more than its limit");
  assert.ok(r.vwap < 0.025, "through-fill is strictly cheaper than the limit");
});

test("strictCross fill VWAP never exceeds the limit across multiple levels", () => {
  const book = ladder(
    [[0.02, 500]],
    [
      [0.022, 40],
      [0.024, 40],
      [0.03, 999],
    ],
  );
  const r = simulateFill({ side: "BUY", limitPrice: 0.025, size: 100, book, strictCross: true });
  // Fills 0.022 (40) + 0.024 (40) = 80; 0.030 is above limit → stops.
  assert.equal(r.filledSize, 80);
  assert.ok(r.vwap <= 0.025 + 1e-9, `vwap ${r.vwap} exceeded limit`);
});

test("non-strict (taker) DOES fill at-touch — contrast baseline", () => {
  const book = ladder([[0.024, 500]], [[0.025, 60]]);
  const r = simulateFill({ side: "BUY", limitPrice: 0.025, size: 100, book, strictCross: false });
  assert.equal(r.filledSize, 60, "taker crosses at-touch");
});

// ── maxPairPrice ceiling on buildDnQuotes ───────────────────────────────────

function tightBook(bestBid: number, bestAsk: number): LiveBook {
  return ladder([[bestBid, 1000]], [[bestAsk, 1000]]);
}

test("tight real book (bids sum 0.999): DEFAULT ceiling 0.995 REFUSES", () => {
  // YES bid 0.025 / NO bid 0.974 → set 0.999. Default maxPairPrice 0.995 blocks it.
  const quotes = buildDnQuotes({
    yesTokenId: YES,
    noTokenId: NO,
    bookYes: tightBook(0.025, 0.026),
    bookNo: tightBook(0.974, 0.975),
    tickYes: 0.001,
    tickNo: 0.001,
    maxSpread: 0.06,
    perSideNotional: 200,
  });
  assert.equal(quotes.length, 0, "default ceiling correctly refuses thin-margin sets");
});

test("tight real book (bids sum 0.999): relaxed ceiling 1.0 QUOTES at a strict profit", () => {
  const quotes = buildDnQuotes({
    yesTokenId: YES,
    noTokenId: NO,
    bookYes: tightBook(0.025, 0.026),
    bookNo: tightBook(0.974, 0.975),
    tickYes: 0.001,
    tickNo: 0.001,
    maxSpread: 0.06,
    perSideNotional: 200,
    maxPairPrice: 1.0,
  });
  assert.equal(quotes.length, 2, "relaxed ceiling admits the never-lose set");
  const qY = quotes.find((q) => q.outcome === "YES")!;
  const qN = quotes.find((q) => q.outcome === "NO")!;
  const setPrice = qY.price + qN.price;
  assert.ok(setPrice < 1.0, `set price ${setPrice} must be < $1.00 (profit at merge)`);
  assert.equal(qY.size, qN.size, "equal quantity — true delta-neutral");
  assert.ok(qY.price <= 0.026 - 1e-9 && qN.price <= 0.975 - 1e-9, "never crosses the ask");
  // Settlement profit strictly positive regardless of winner.
  assert.ok(qY.size * (1 - setPrice) > 0, "settlement profit must be positive");
});

test("a set that reaches $1.00 is refused even at the relaxed ceiling (never break-even-negative)", () => {
  // Construct bids that sum to exactly 1.000 → no positive edge → refuse.
  const quotes = buildDnQuotes({
    yesTokenId: YES,
    noTokenId: NO,
    bookYes: tightBook(0.5, 0.501),
    bookNo: tightBook(0.5, 0.501),
    tickYes: 0.001,
    tickNo: 0.001,
    maxSpread: 0.06,
    perSideNotional: 200,
    maxPairPrice: 1.0,
  });
  assert.equal(quotes.length, 0, "sum == 1.00 has no edge → refused");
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
