// Standalone runner — `bun run src/lib/__tests__/dn-strategy.test.ts`.
// Validates the paired-outcome Delta-Neutral quote builder (Layer 3 + Layer 4).
// Plain assertion harness so we don't pull in a test framework.
import { strict as assert } from "node:assert";
import { buildDnQuotes, computeDnLegPrice } from "../dn-strategy";
import type { LiveBook } from "../market-data.server";

const YES = "tok_yes_111";
const NO = "tok_no_222";

function book(bestBid: number, bestAsk: number): LiveBook {
  return {
    bids: [{ price: bestBid, size: 1000 }],
    asks: [{ price: bestAsk, size: 1000 }],
    bestBid,
    bestAsk,
    midpoint: +((bestBid + bestAsk) / 2).toFixed(4),
    spread: +(bestAsk - bestBid).toFixed(4),
    ts: 0,
  };
}

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

test("returns two BUY quotes on DISTINCT YES/NO token ids", () => {
  const quotes = buildDnQuotes({
    yesTokenId: YES, noTokenId: NO,
    bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
    tickYes: 0.01, tickNo: 0.01,
    maxSpread: 0.05, perSideNotional: 200,
  });
  assert.equal(quotes.length, 2);
  assert.ok(quotes.every((q) => q.side === "BUY"));
  assert.notEqual(quotes[0].token_id, quotes[1].token_id);
  const outcomes = new Set(quotes.map((q) => q.outcome));
  assert.ok(outcomes.has("YES") && outcomes.has("NO"));
});

test("never crosses the ask on either leg (strictly passive)", () => {
  const bookYes = book(0.55, 0.60);
  const bookNo = book(0.40, 0.45);
  const quotes = buildDnQuotes({
    yesTokenId: YES, noTokenId: NO,
    bookYes, bookNo,
    tickYes: 0.01, tickNo: 0.01,
    maxSpread: 0.05, perSideNotional: 200,
  });
  const qYes = quotes.find((q) => q.outcome === "YES")!;
  const qNo = quotes.find((q) => q.outcome === "NO")!;
  // "Passive" means NEVER CROSSING THE ASK. It does NOT mean staying at/below
  // the best bid: on a book wider than the reward band, resting at the bid
  // scores exactly zero, so the maker is expected to quote INSIDE the spread.
  assert.ok(qYes.price < bookYes.bestAsk, "YES leg crossed ask");
  assert.ok(qNo.price < bookNo.bestAsk, "NO leg crossed ask");
});

// ── Reward-band pricing (regression: quotes used to always rest at bestBid) ──

test("wide book: prices at the reward-band target, INSIDE the spread", () => {
  // Book 0.40/0.60 -> mid 0.50, half-spread 0.10. Reward band v = 0.045.
  // Old behaviour returned bestBid 0.40 -> s = 0.10 -> s/v = 2.2 -> score ZERO.
  const b = book(0.4, 0.6);
  const p = computeDnLegPrice({ book: b, tick: 0.001, maxSpread: 0.045 });
  assert.ok(p != null, "should quote a wide book");
  assert.ok(p! > b.bestBid, `expected a price inside the spread, got ${p} (bestBid ${b.bestBid})`);
  assert.ok(p! < b.bestAsk, "must never cross the ask");

  const s = Math.abs(b.midpoint - p!);
  const v = 0.045;
  assert.ok(s < v, `distance from mid ${s} must be INSIDE the reward band ${v}`);
  // S = ((v - s)/v)^2 must be a real score, not the ~0 the old code produced.
  const S = ((v - s) / v) ** 2;
  assert.ok(S > 0.25, `reward score ${S.toFixed(3)} too low — quote is near the band edge`);
});

test("tight book: band target falls behind the bid, so join the bid", () => {
  // Book 0.499/0.501 is far tighter than the band; mid - 0.4v = 0.482 would sit
  // behind the queue for no reward gain. Joining the bid scores ~0.96 anyway.
  const b = book(0.499, 0.501);
  const p = computeDnLegPrice({ book: b, tick: 0.001, maxSpread: 0.045 });
  assert.equal(p, 0.499, `expected to join the best bid, got ${p}`);
});

test("bandTargetFrac is honoured (0 = at the midpoint)", () => {
  const b = book(0.4, 0.6);
  const p = computeDnLegPrice({ book: b, tick: 0.001, maxSpread: 0.045, bandTargetFrac: 0 });
  assert.ok(Math.abs(p! - b.midpoint) <= 0.001 + 1e-9, `expected ~mid, got ${p}`);
});

test("prices are exact multiples of their tick (floor-snapped)", () => {
  const quotes = buildDnQuotes({
    yesTokenId: YES, noTokenId: NO,
    bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
    tickYes: 0.01, tickNo: 0.01,
    maxSpread: 0.05, perSideNotional: 200,
  });
  for (const q of quotes) {
    const ratio = q.price / 0.01;
    assert.ok(Math.abs(ratio - Math.round(ratio)) < 1e-6, `price ${q.price} not on tick`);
  }
});

test("aborts BOTH legs when one leg's book is degenerate (no naked side)", () => {
  const quotes = buildDnQuotes({
    yesTokenId: YES, noTokenId: NO,
    bookYes: book(0.55, 0.60),
    bookNo: book(0.40, 0.401), // spread < tick
    tickYes: 0.01, tickNo: 0.01,
    maxSpread: 0.05, perSideNotional: 200,
  });
  assert.equal(quotes.length, 0);
});

test("computeDnLegPrice returns null on empty/inverted book", () => {
  const r = computeDnLegPrice({
    book: { ...book(0, 0), bestBid: 0, bestAsk: 0 },
    tick: 0.01, maxSpread: 0.05,
  });
  assert.equal(r, null);
});

test("uses equal token quantity — both legs same size, settlement profit always positive", () => {
  const quotes = buildDnQuotes({
    yesTokenId: YES, noTokenId: NO,
    bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
    tickYes: 0.01, tickNo: 0.01,
    maxSpread: 0.05, perSideNotional: 400,
  });
  const qYes = quotes.find((q) => q.outcome === "YES")!;
  const qNo = quotes.find((q) => q.outcome === "NO")!;
  // Both legs must have identical quantity (true delta-neutral)
  assert.equal(qYes.size, qNo.size, "YES and NO must have equal token quantity");
  // Total cost = qty × (pYes + pNo) ≈ perSideNotional (within 2% rounding)
  const totalCost = qYes.price * qYes.size + qNo.price * qNo.size;
  assert.ok(Math.abs(totalCost - 400) / 400 < 0.02,
    `total cost ${totalCost.toFixed(2)} deviated >2% from budget 400`);
  // Proof: profit at settlement = qty × (1 − pYes − pNo) > 0 regardless of winner
  const settlementProfit = qYes.size * (1 - qYes.price - qNo.price);
  assert.ok(settlementProfit > 0, `settlement profit ${settlementProfit.toFixed(4)} must be positive`);
});

test("total pair cost is within ~1% of perSideNotional budget", () => {
  const quotes = buildDnQuotes({
    yesTokenId: YES, noTokenId: NO,
    bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
    tickYes: 0.01, tickNo: 0.01,
    maxSpread: 0.05, perSideNotional: 200,
  });
  const totalCost = quotes.reduce((s, q) => s + q.price * q.size, 0);
  const diff = Math.abs(totalCost - 200);
  assert.ok(diff / 200 < 0.01, `cost ${totalCost} deviated >1% from budget`);
});

test("refuses to quote when yes/no token ids collide", () => {
  const quotes = buildDnQuotes({
    yesTokenId: YES, noTokenId: YES,
    bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
    tickYes: 0.01, tickNo: 0.01,
    maxSpread: 0.05, perSideNotional: 200,
  });
  assert.equal(quotes.length, 0);
});

function bookWithDepth(bestBid: number, bestAsk: number, askDepth: number): LiveBook {
  return {
    bids: [{ price: bestBid, size: 1000 }],
    asks: [{ price: bestAsk, size: askDepth }],
    bestBid, bestAsk,
    midpoint: +((bestBid + bestAsk) / 2).toFixed(4),
    spread: +(bestAsk - bestBid).toFixed(4),
    ts: 0,
  };
}

test("DEPTH CAP: pair sized to the THINNER leg (100 YES / 150 NO → 100/100)", () => {
  const quotes = buildDnQuotes({
    yesTokenId: YES, noTokenId: NO,
    bookYes: bookWithDepth(0.55, 0.60, 100), // YES has only 100 available
    bookNo: bookWithDepth(0.40, 0.45, 150),  // NO has 150
    tickYes: 0.01, tickNo: 0.01,
    maxSpread: 0.05, perSideNotional: 100_000, // budget far exceeds depth
  });
  assert.equal(quotes.length, 2);
  assert.equal(quotes[0].size, 100, "pair must be capped at the thinner leg's depth");
  assert.equal(quotes[1].size, 100, "both legs identical at the cap");
});

test("DEPTH CAP: market too thin for minSize is skipped entirely (no partial pair)", () => {
  const quotes = buildDnQuotes({
    yesTokenId: YES, noTokenId: NO,
    bookYes: bookWithDepth(0.55, 0.60, 3), // only 3 available < minSize 5
    bookNo: bookWithDepth(0.40, 0.45, 150),
    tickYes: 0.01, tickNo: 0.01,
    maxSpread: 0.05, perSideNotional: 200, minSize: 5,
  });
  assert.equal(quotes.length, 0);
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
