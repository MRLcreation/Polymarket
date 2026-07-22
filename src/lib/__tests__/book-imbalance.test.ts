// Standalone runner — `npx tsx src/lib/__tests__/book-imbalance.test.ts`
// (bun is not installed here). Pins the one-sided-book veto that stops the
// engine quoting into books like the Israel×Iran ceasefire market whose thin
// bids + wall of asks forced a $1.065 hedge completion.
import { strict as assert } from "node:assert";
import { bookDepthImbalance, MAX_BOOK_IMBALANCE, scoreMarket } from "../quote-strategy";
import type { LiveBook, LiveBookRow, TradePrint } from "../market-data.server";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

function book(bids: LiveBookRow[], asks: LiveBookRow[]): LiveBook {
  const bestBid = bids[0]?.price ?? 0;
  const bestAsk = asks[0]?.price ?? 0;
  return {
    bids, asks, bestBid, bestAsk,
    midpoint: (bestBid + bestAsk) / 2,
    spread: bestAsk - bestBid,
    ts: 0,
  };
}

// ── bookDepthImbalance ──────────────────────────────────────────────────────

test("balanced book ⇒ imbalance ~0", () => {
  const b = book([{ price: 0.49, size: 100 }], [{ price: 0.51, size: 100 }]);
  assert.equal(bookDepthImbalance(b), 0);
});

test("the real Israel×Iran YES book ⇒ strongly negative (ask-heavy)", () => {
  // From the order-book screenshot: bids ~980 sh, asks ~6,660 sh.
  const b = book(
    [{ price: 0.64, size: 8 }, { price: 0.63, size: 10 }, { price: 0.62, size: 21.4 }, { price: 0.61, size: 937.57 }],
    [{ price: 0.66, size: 22.27 }, { price: 0.67, size: 2946.02 }, { price: 0.68, size: 3408.14 }, { price: 0.69, size: 285.22 }],
  );
  const imb = bookDepthImbalance(b);
  assert.ok(imb < -0.6, `expected < −0.6, got ${imb.toFixed(3)}`);
  assert.ok(imb > -0.8); // ≈ −0.74
});

test("empty book ⇒ 0, no divide-by-zero", () => {
  assert.equal(bookDepthImbalance(book([], [])), 0);
});

// ── scoreMarket veto ────────────────────────────────────────────────────────

const tape: TradePrint[] = [];
const baseInput = (bookYes: LiveBook, bookNo: LiveBook) => ({
  poolUsdPerDay: 1000,
  maxSpread: 0.03,
  minSize: 5,
  bookYes,
  bookNo,
  trades: tape,
  yesTokenId: "yes",
  plannedShares: 100,
  nowMs: 0,
});

test("scoreMarket VETOES the one-sided Israel×Iran-style book", () => {
  const yesBook = book(
    [{ price: 0.64, size: 8 }, { price: 0.63, size: 10 }, { price: 0.62, size: 21.4 }, { price: 0.61, size: 937.57 }],
    [{ price: 0.66, size: 22.27 }, { price: 0.67, size: 2946.02 }, { price: 0.68, size: 3408.14 }],
  );
  // NO book mirrors (bid-heavy), also one-sided.
  const noBook = book(
    [{ price: 0.34, size: 22.27 }, { price: 0.33, size: 2946.02 }],
    [{ price: 0.36, size: 8 }, { price: 0.37, size: 10 }],
  );
  const s = scoreMarket(baseInput(yesBook, noBook));
  assert.equal(s.score, 0);
  assert.ok(s.veto && s.veto.includes("ONE-SIDED"), `expected one-sided veto, got: ${s.veto}`);
});

test("scoreMarket does NOT veto a healthy two-sided book on imbalance", () => {
  const yesBook = book(
    [{ price: 0.49, size: 500 }, { price: 0.48, size: 400 }],
    [{ price: 0.51, size: 480 }, { price: 0.52, size: 420 }],
  );
  const noBook = book(
    [{ price: 0.49, size: 480 }, { price: 0.48, size: 420 }],
    [{ price: 0.51, size: 500 }, { price: 0.52, size: 400 }],
  );
  const s = scoreMarket(baseInput(yesBook, noBook));
  // It may still be vetoed for OTHER reasons, but never the one-sided one.
  assert.ok(!(s.veto ?? "").includes("ONE-SIDED"), `should not fire imbalance veto, got: ${s.veto}`);
});

test("threshold constant is in the sane (0,1) range", () => {
  assert.ok(MAX_BOOK_IMBALANCE > 0 && MAX_BOOK_IMBALANCE < 1);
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
