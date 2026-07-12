// Standalone runner — validates the delta-neutral MAKER machinery that the
// paper tick relies on:
//   (1) simulateMakerFill — a resting order fills at ITS OWN LIMIT (never the
//       book's price) and only after the queue ahead of it is exhausted;
//   (2) buildDnQuotes' `maxPairPrice` ceiling, which keeps a set's cost < $1.00.
//
// NOTE: an earlier version of this file asserted `vwap < limit` — "through-fill
// is strictly cheaper than the limit". That test was WRONG, and it locked in the
// bug it was supposed to catch: it demanded that a maker receive price
// improvement it can never actually get. A maker is the passive side. A seller
// crosses the spread and hits our bid AT OUR BID. Booking the ask price instead
// handed the paper engine free money on every fill, which is a large part of why
// paper looked like it could never lose.
//
// Plain assertion harness — no test framework.
import { strict as assert } from "node:assert";
import { simulateFill, simulateMakerFill } from "../paper-matcher.server";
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

// ── MAKER fill honesty ──────────────────────────────────────────────────────

test("MAKER pays its OWN LIMIT, never the book's better price", () => {
  // The market trades down into our bid: ask 0.024 < our limit 0.025.
  // The OLD model booked this at 0.024 — free price improvement a maker never
  // gets. A seller crossing the spread hits our resting bid AT 0.025.
  const book = ladder([[0.023, 0]], [[0.024, 80]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.025, remaining: 100, book });
  assert.equal(r.price, 0.025, "maker must pay its own limit, not the ask");
  assert.ok(r.filledSize > 0, "should fill — sellers are offering below our bid");
});

test("MAKER does NOT fill when the market never comes to us (ask above limit)", () => {
  // Our bid 0.025, best ask 0.026 → nobody is willing to sell at our price.
  const book = ladder([[0.025, 500]], [[0.026, 500]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.025, remaining: 100, book });
  assert.equal(r.filledSize, 0, "no fill until someone offers at or below our bid");
});

test("MAKER waits behind the QUEUE at its own price", () => {
  // 500 shares already bid at 0.025 — they were there first and fill first.
  // Only 80 of sell flow arrives, so the queue eats all of it and we get nothing.
  const book = ladder([[0.025, 500]], [[0.025, 80]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.025, remaining: 100, book });
  assert.equal(r.queueAhead, 500, "all resting bids at our price are ahead of us");
  assert.equal(r.filledSize, 0, "the queue in front absorbed the entire sell flow");
});

test("MAKER fills only the flow that SURVIVES the queue", () => {
  // Queue ahead = 30. Sell flow = 100. We get the 70 that is left over.
  const book = ladder([[0.025, 30]], [[0.025, 100]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.025, remaining: 100, book });
  assert.equal(r.queueAhead, 30);
  assert.equal(r.filledSize, 70, "fillable = flow(100) − queueAhead(30)");
  assert.equal(r.price, 0.025, "still at our own limit");
});

test("MAKER fill is capped by the order's own remaining size", () => {
  // Huge sell flow, empty queue — but we only ever wanted 10 shares.
  const book = ladder([[0.02, 0]], [[0.024, 5000]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.025, remaining: 10, book });
  assert.equal(r.filledSize, 10, "never fills more than we asked for");
});

test("MAKER SELL mirrors the model — fills at own limit, behind the queue", () => {
  // Resting SELL @ 0.60. Buyers bidding 0.61 (above our ask) would lift us, but
  // 200 shares are already offered at/below 0.60 and fill first.
  const book = ladder([[0.61, 150]], [[0.60, 200]]);
  const r = simulateMakerFill({ side: "SELL", limitPrice: 0.6, remaining: 100, book });
  assert.equal(r.price, 0.6, "maker sells at its own limit, not the higher bid");
  assert.equal(r.queueAhead, 200, "asks at or below our price are ahead of us");
  assert.equal(r.filledSize, 0, "queue absorbed the buy flow");
});

test("TAKER (contrast) DOES pay the book — that is what crossing the spread means", () => {
  const book = ladder([[0.024, 500]], [[0.022, 60]]);
  const r = simulateFill({ side: "BUY", limitPrice: 0.025, size: 100, book });
  assert.equal(r.filledSize, 60, "taker lifts the offer");
  assert.equal(r.vwap, 0.022, "taker DOES get the book's price — it is the aggressor");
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
