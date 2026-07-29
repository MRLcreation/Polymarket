// Standalone runner — `npx tsx src/lib/__tests__/hedgeable-size.test.ts`
// Pins maxHedgeableSize: the size we dare quote is bounded by how much the
// OPPOSITE ask book can absorb while a fill-then-taker-hedge keeps the set ≤ cap.
import { strict as assert } from "node:assert";
import { maxHedgeableSize } from "../quote-strategy";
import type { LiveBook } from "../market-data.server";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

// Minimal LiveBook with only the fields maxHedgeableSize reads (asks).
const book = (asks: [number, number][]): LiveBook =>
  ({
    bids: [],
    asks: asks.map(([price, size]) => ({ price, size })),
    bestBid: 0,
    bestAsk: asks[0]?.[0] ?? 0,
    midpoint: 0.5,
    spread: 0,
    ts: Date.now(),
  }) as LiveBook;

// Symmetric 50/50: our bids 0.47 each. Cap 0.98 ⇒ each hedge VWAP may be ≤ 0.51.
const cap = 0.98;

test("deep book at a hedgeable price → full maxSize", () => {
  // NO asks and YES asks both sit at 0.50 with huge depth (≤ 0.51 allowed).
  const s = maxHedgeableSize({
    pYes: 0.47, pNo: 0.47,
    bookYes: book([[0.5, 100000]]),
    bookNo: book([[0.5, 100000]]),
    hedgeSetMax: cap, maxSize: 300, minSize: 5,
  });
  assert.equal(s, 300);
});

test("thin ask book → size trimmed to available depth", () => {
  // NO ask has only 40 sh total @ 0.50. Beyond 40 the book can't hedge at all
  // (vwapToFill → Infinity), so the max hedgeable size is exactly the depth, 40.
  const s = maxHedgeableSize({
    pYes: 0.47, pNo: 0.47,
    bookYes: book([[0.5, 100000]]),
    bookNo: book([[0.5, 40]]),
    hedgeSetMax: cap, maxSize: 300, minSize: 5,
  });
  assert.equal(s, 40);
});

test("ask book too expensive to hedge even minSize → 0 (skip)", () => {
  // NO ask starts at 0.55: 0.47 + 0.55 = 1.02 > cap for ANY size.
  const s = maxHedgeableSize({
    pYes: 0.47, pNo: 0.47,
    bookYes: book([[0.5, 100000]]),
    bookNo: book([[0.55, 100000]]),
    hedgeSetMax: cap, maxSize: 300, minSize: 5,
  });
  assert.equal(s, 0);
});

test("both sides checked — the WORSE (thinner) side bounds the size", () => {
  // NO side deep & cheap, but the YES ask book has only 25 sh total: the
  // NO-fills-then-hedge-YES path can complete at most 25, so that bounds it.
  const s = maxHedgeableSize({
    pYes: 0.47, pNo: 0.47,
    bookYes: book([[0.5, 25]]),
    bookNo: book([[0.5, 100000]]),
    hedgeSetMax: cap, maxSize: 300, minSize: 5,
  });
  assert.equal(s, 25);
});

test("insufficient total depth (book thinner than minSize) → 0", () => {
  const s = maxHedgeableSize({
    pYes: 0.47, pNo: 0.47,
    bookYes: book([[0.5, 2]]),
    bookNo: book([[0.5, 2]]),
    hedgeSetMax: cap, maxSize: 300, minSize: 5,
  });
  assert.equal(s, 0);
});

test("monotonic: a lower cap never allows a larger size", () => {
  const args = {
    pYes: 0.47, pNo: 0.47,
    bookYes: book([[0.5, 60], [0.55, 100000]]),
    bookNo: book([[0.5, 60], [0.55, 100000]]),
    maxSize: 300, minSize: 5,
  };
  const hi = maxHedgeableSize({ ...args, hedgeSetMax: 0.98 });
  const lo = maxHedgeableSize({ ...args, hedgeSetMax: 0.96 });
  assert.ok(lo <= hi, `tighter cap gave larger size: ${lo} > ${hi}`);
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
