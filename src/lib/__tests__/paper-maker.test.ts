// Standalone runner — validates the delta-neutral MAKER machinery the paper
// tick relies on:
//   (1) simulateMakerFillFromTrades — the TRADE-TAPE fill model the engine uses;
//   (2) simulateMakerFill — the price-through approximation;
//   (3) buildDnQuotes' `maxPairPrice` ceiling (set cost strictly < $1.00).
//
// REGRESSION GUARD. Two earlier models are memorialized here so they cannot
// come back:
//   • Filling a maker at the book's vwap = free price improvement a resting
//     order never receives — the phantom edge that made paper look never-lose.
//   • Deciding a BUY filled by looking for ASKS at or below our bid: the taker
//     who hits your bid REMOVES liquidity and never posts an ask. On an
//     uncrossed book ask > bid always, so that model filled 0 of 55 live books
//     and froze paper trading solid.
//
// Plain assertion harness — no test framework.
import { strict as assert } from "node:assert";
import {
  encodeQueueTag,
  parseQueueTag,
  simulateFill,
  simulateMakerFill,
  simulateMakerFillFromTrades,
  queueAheadOf,
} from "../paper-matcher.server";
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

// ── MAKER fill (price-through approximation) ─────────────────────────────────

test("BUY FILLS when the market trades DOWN THROUGH our price", () => {
  // We rest at 0.55. The market has since traded down: best bid is now 0.54.
  // To get there, every order at 0.55 was consumed — ours included.
  const book = ladder([[0.54, 500]], [[0.56, 500]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.55, remaining: 100, book });
  assert.equal(r.reason, "traded-through");
  assert.equal(r.filledSize, 100);
  assert.equal(r.price, 0.55, "maker pays its OWN limit, never the book's price");
});

test("BUY does NOT fill while the market stays ABOVE our price", () => {
  const book = ladder([[0.55, 500]], [[0.56, 500]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.5, remaining: 100, book });
  assert.equal(r.reason, "market-away");
  assert.equal(r.filledSize, 0);
});

test("BUY at the TOUCH does not fill — we are behind an unseen queue", () => {
  const book = ladder([[0.55, 500]], [[0.56, 500]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.55, remaining: 100, book });
  assert.equal(r.reason, "at-touch-queued");
  assert.equal(r.filledSize, 0);
});

test("BUY fills when the book CROSSES our order outright", () => {
  const book = ladder([[0.53, 500]], [[0.54, 80]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.55, remaining: 100, book });
  assert.equal(r.reason, "crossed");
  assert.ok(r.filledSize > 0);
  assert.equal(r.price, 0.55, "STILL our own limit — no free price improvement");
});

test("REGRESSION: a normal uncrossed book must still be able to fill a BUY", () => {
  // The exact shape the ask-ladder model could never fill: ask(0.56) > bid(0.54),
  // no asks at or below our 0.55 bid — yet the market clearly traded through us.
  const book = ladder([[0.54, 500]], [[0.56, 500]]);
  const r = simulateMakerFill({ side: "BUY", limitPrice: 0.55, remaining: 100, book });
  assert.ok(r.filledSize > 0, "an uncrossed book MUST be able to fill a resting bid");
});

test("SELL mirrors it — fills when the market trades UP THROUGH our ask", () => {
  const book = ladder([[0.61, 500]], [[0.62, 500]]);
  const r = simulateMakerFill({ side: "SELL", limitPrice: 0.6, remaining: 100, book });
  assert.ok(r.filledSize > 0);
  assert.equal(r.price, 0.6, "maker sells at its own limit, not the higher bid");
});

test("ADVERSE SELECTION is reproduced: we fill on the leg moving AGAINST us", () => {
  // YES fell 0.55 -> 0.54, so NO rose 0.45 -> 0.46. Our YES bid @0.55 is traded
  // through (filled); our NO bid @0.45 is not — NO ran away upward. ONE leg
  // fills — the losing one. This is why a DN pair ends up orphaned.
  const yesBook = ladder([[0.54, 500]], [[0.56, 500]]);
  const noBook = ladder([[0.46, 500]], [[0.48, 500]]);
  const yesFill = simulateMakerFill({ side: "BUY", limitPrice: 0.55, remaining: 100, book: yesBook });
  const noFill = simulateMakerFill({ side: "BUY", limitPrice: 0.45, remaining: 100, book: noBook });
  assert.ok(yesFill.filledSize > 0, "YES filled — price came down into our bid");
  assert.equal(noFill.filledSize, 0, "NO did NOT fill — price ran away from our bid");
});

test("TAKER (contrast) DOES pay the book — that is what crossing the spread means", () => {
  const book = ladder([[0.024, 500]], [[0.022, 60]]);
  const r = simulateFill({ side: "BUY", limitPrice: 0.025, size: 100, book });
  assert.equal(r.filledSize, 60, "taker lifts the offer");
  assert.equal(r.vwap, 0.022, "taker DOES get the book's price — it is the aggressor");
});

// ── TRADE-TAPE fill model (what the engine actually uses) ────────────────────

const T0 = 1_000_000;
const print = (side: "BUY" | "SELL", price: number, size: number, at = T0 + 1000, asset = YES) =>
  ({ asset, side, price, size, timestampMs: at }) as const;

test("TAPE: a resting BUY is filled by SELL prints at or below its limit", () => {
  const r = simulateMakerFillFromTrades({
    side: "BUY", limitPrice: 0.55, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0, queueAhead: 0,
    trades: [print("SELL", 0.55, 40), print("SELL", 0.54, 30)],
  });
  assert.equal(r.qualifyingVolume, 70);
  assert.equal(r.filledSize, 70);
  assert.equal(r.price, 0.55, "maker fills at its OWN limit");
});

test("TAPE: SELL prints ABOVE our bid do not touch us (they hit a better bid)", () => {
  const r = simulateMakerFillFromTrades({
    side: "BUY", limitPrice: 0.55, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0, queueAhead: 0,
    trades: [print("SELL", 0.56, 500), print("SELL", 0.60, 500)],
  });
  assert.equal(r.filledSize, 0);
});

test("TAPE: BUY prints never fill a resting BUY — they lift asks, not bids", () => {
  const r = simulateMakerFillFromTrades({
    side: "BUY", limitPrice: 0.55, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0, queueAhead: 0,
    trades: [print("BUY", 0.50, 900)],
  });
  assert.equal(r.filledSize, 0);
});

test("TAPE: the QUEUE ahead of us eats the flow first", () => {
  const r = simulateMakerFillFromTrades({
    side: "BUY", limitPrice: 0.55, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0, queueAhead: 500,
    trades: [print("SELL", 0.55, 300)],
  });
  assert.equal(r.filledSize, 0, "we are behind 500 shares — nothing reaches us");
});

// ── Resting SELL (the orphan limit-exit) — the mirror image of a resting BUY ──

test("TAPE: a resting SELL is filled by BUY prints at or above its limit", () => {
  const r = simulateMakerFillFromTrades({
    side: "SELL", limitPrice: 0.32, tokenId: YES,
    orderSize: 39, alreadyFilled: 0, placedAtMs: T0, queueAhead: 0,
    trades: [print("BUY", 0.32, 20), print("BUY", 0.34, 30)],
  });
  assert.equal(r.qualifyingVolume, 50);
  assert.equal(r.filledSize, 39, "the whole orphan leg exits at its own limit");
  assert.equal(r.price, 0.32, "maker SELL fills at its OWN limit — never below");
});

test("TAPE: BUY prints BELOW our SELL limit do not fill us (never sell under cost)", () => {
  const r = simulateMakerFillFromTrades({
    side: "SELL", limitPrice: 0.32, tokenId: YES,
    orderSize: 39, alreadyFilled: 0, placedAtMs: T0, queueAhead: 0,
    trades: [print("BUY", 0.30, 500), print("BUY", 0.28, 500)],
  });
  assert.equal(r.filledSize, 0, "market never lifted to our cost — the exit rests, no loss");
});

test("TAPE: we fill only the flow that SURVIVES the queue", () => {
  const r = simulateMakerFillFromTrades({
    side: "BUY", limitPrice: 0.55, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0, queueAhead: 500,
    trades: [print("SELL", 0.55, 560)],
  });
  assert.equal(r.filledSize, 60, "560 traded − 500 queue = 60 for us");
});

test("TAPE: prints from BEFORE we placed cannot fill us", () => {
  const r = simulateMakerFillFromTrades({
    side: "BUY", limitPrice: 0.55, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0, queueAhead: 0,
    trades: [print("SELL", 0.55, 999, T0 - 5000)],
  });
  assert.equal(r.filledSize, 0);
});

test("TAPE: prints on the OTHER outcome token do not fill us", () => {
  const r = simulateMakerFillFromTrades({
    side: "BUY", limitPrice: 0.55, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0, queueAhead: 0,
    trades: [print("SELL", 0.55, 999, T0 + 100, NO)],
  });
  assert.equal(r.filledSize, 0);
});

test("TAPE: IDEMPOTENT — re-running a tick cannot double-fill", () => {
  const args = {
    side: "BUY" as const, limitPrice: 0.55, tokenId: YES,
    orderSize: 100, placedAtMs: T0, queueAhead: 0,
    trades: [print("SELL", 0.55, 70)],
  };
  const first = simulateMakerFillFromTrades({ ...args, alreadyFilled: 0 });
  assert.equal(first.filledSize, 70);
  const second = simulateMakerFillFromTrades({ ...args, alreadyFilled: 70 });
  assert.equal(second.filledSize, 0, "recomputing must not fill again");
});

test("TAPE: a fill can never exceed the order size", () => {
  const r = simulateMakerFillFromTrades({
    side: "BUY", limitPrice: 0.55, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0, queueAhead: 0,
    trades: [print("SELL", 0.55, 100_000)],
  });
  assert.equal(r.filledSize, 100);
});

test("TAPE: a resting SELL is filled by BUY prints at or above its limit", () => {
  const r = simulateMakerFillFromTrades({
    side: "SELL", limitPrice: 0.60, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0, queueAhead: 0,
    trades: [print("BUY", 0.60, 25), print("BUY", 0.61, 25), print("BUY", 0.59, 500)],
  });
  assert.equal(r.filledSize, 50, "only the BUYs at or above 0.60 lift us");
  assert.equal(r.price, 0.60);
});

test("QUEUE TAG: placement queue round-trips through client_order_id", () => {
  // FIFO protection must be the queue AT PLACEMENT — maker churn collapses the
  // displayed queue for a moment, and a current-book barrier fills paper orders
  // in minutes on markets whose true time-to-fill is hours.
  const id = `simple-quote-Y0-abc12345-${encodeQueueTag(14418.7)}-1720000000000-42`;
  assert.equal(parseQueueTag(id), 14419);
  assert.equal(parseQueueTag("simple-quote-N1-x-170-9"), null, "legacy ids → null (fallback)");
  assert.equal(parseQueueTag(null), null);
  assert.equal(encodeQueueTag(-5), "qa0", "never negative");
});

test("QUEUE TAG: placement barrier holds even when the current book churns to empty", () => {
  // 10,000 ahead at placement; 3,000 traded since. Current displayed queue is
  // irrelevant — refills join BEHIND us, cancels ahead don't hand us their flow.
  const r = simulateMakerFillFromTrades({
    side: "BUY", limitPrice: 0.55, tokenId: YES,
    orderSize: 100, alreadyFilled: 0, placedAtMs: T0,
    queueAhead: 10_000, // from the tag, NOT from today's book
    trades: [print("SELL", 0.55, 3000)],
  });
  assert.equal(r.filledSize, 0, "3,000 of flow cannot reach us behind 10,000");
});

test("queueAheadOf: every bid at or above our price is in front of us", () => {
  const book = ladder([[0.56, 100], [0.55, 400], [0.54, 900]], [[0.57, 100]]);
  assert.equal(queueAheadOf(book, "BUY", 0.55), 500, "0.56 (better) + 0.55 (same price)");
  assert.equal(queueAheadOf(book, "BUY", 0.56), 100, "only the 0.56 level");
});

// ── maxPairPrice ceiling on buildDnQuotes ───────────────────────────────────

function tightBook(bestBid: number, bestAsk: number): LiveBook {
  return ladder([[bestBid, 1000]], [[bestAsk, 1000]]);
}

test("tight real book (bids sum 0.999): DEFAULT ceiling 0.995 REFUSES", () => {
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
  assert.ok(qY.size * (1 - setPrice) > 0, "settlement profit must be positive");
});

test("a set that reaches $1.00 is refused even at the relaxed ceiling", () => {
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
