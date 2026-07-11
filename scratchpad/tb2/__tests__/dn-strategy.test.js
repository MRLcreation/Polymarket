"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Standalone runner — `bun run src/lib/__tests__/dn-strategy.test.ts`.
// Validates the paired-outcome Delta-Neutral quote builder (Layer 3 + Layer 4).
// Plain assertion harness so we don't pull in a test framework.
const node_assert_1 = require("node:assert");
const dn_strategy_1 = require("../dn-strategy");
const YES = "tok_yes_111";
const NO = "tok_no_222";
function book(bestBid, bestAsk) {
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
const tests = [];
const test = (name, run) => tests.push({ name, run });
test("returns two BUY quotes on DISTINCT YES/NO token ids", () => {
    const quotes = (0, dn_strategy_1.buildDnQuotes)({
        yesTokenId: YES, noTokenId: NO,
        bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
        tickYes: 0.01, tickNo: 0.01,
        maxSpread: 0.05, perSideNotional: 200,
    });
    node_assert_1.strict.equal(quotes.length, 2);
    node_assert_1.strict.ok(quotes.every((q) => q.side === "BUY"));
    node_assert_1.strict.notEqual(quotes[0].token_id, quotes[1].token_id);
    const outcomes = new Set(quotes.map((q) => q.outcome));
    node_assert_1.strict.ok(outcomes.has("YES") && outcomes.has("NO"));
});
test("never crosses the ask on either leg (strictly passive)", () => {
    const bookYes = book(0.55, 0.60);
    const bookNo = book(0.40, 0.45);
    const quotes = (0, dn_strategy_1.buildDnQuotes)({
        yesTokenId: YES, noTokenId: NO,
        bookYes, bookNo,
        tickYes: 0.01, tickNo: 0.01,
        maxSpread: 0.05, perSideNotional: 200,
    });
    const qYes = quotes.find((q) => q.outcome === "YES");
    const qNo = quotes.find((q) => q.outcome === "NO");
    node_assert_1.strict.ok(qYes.price < bookYes.bestAsk, "YES leg crossed ask");
    node_assert_1.strict.ok(qNo.price < bookNo.bestAsk, "NO leg crossed ask");
    node_assert_1.strict.ok(qYes.price <= bookYes.bestBid, "YES leg stepped over best bid");
    node_assert_1.strict.ok(qNo.price <= bookNo.bestBid, "NO leg stepped over best bid");
});
test("prices are exact multiples of their tick (floor-snapped)", () => {
    const quotes = (0, dn_strategy_1.buildDnQuotes)({
        yesTokenId: YES, noTokenId: NO,
        bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
        tickYes: 0.01, tickNo: 0.01,
        maxSpread: 0.05, perSideNotional: 200,
    });
    for (const q of quotes) {
        const ratio = q.price / 0.01;
        node_assert_1.strict.ok(Math.abs(ratio - Math.round(ratio)) < 1e-6, `price ${q.price} not on tick`);
    }
});
test("aborts BOTH legs when one leg's book is degenerate (no naked side)", () => {
    const quotes = (0, dn_strategy_1.buildDnQuotes)({
        yesTokenId: YES, noTokenId: NO,
        bookYes: book(0.55, 0.60),
        bookNo: book(0.40, 0.401), // spread < tick
        tickYes: 0.01, tickNo: 0.01,
        maxSpread: 0.05, perSideNotional: 200,
    });
    node_assert_1.strict.equal(quotes.length, 0);
});
test("computeDnLegPrice returns null on empty/inverted book", () => {
    const r = (0, dn_strategy_1.computeDnLegPrice)({
        book: { ...book(0, 0), bestBid: 0, bestAsk: 0 },
        tick: 0.01, maxSpread: 0.05,
    });
    node_assert_1.strict.equal(r, null);
});
test("uses equal token quantity — both legs same size, settlement profit always positive", () => {
    const quotes = (0, dn_strategy_1.buildDnQuotes)({
        yesTokenId: YES, noTokenId: NO,
        bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
        tickYes: 0.01, tickNo: 0.01,
        maxSpread: 0.05, perSideNotional: 400,
    });
    const qYes = quotes.find((q) => q.outcome === "YES");
    const qNo = quotes.find((q) => q.outcome === "NO");
    // Both legs must have identical quantity (true delta-neutral)
    node_assert_1.strict.equal(qYes.size, qNo.size, "YES and NO must have equal token quantity");
    // Total cost = qty × (pYes + pNo) ≈ perSideNotional (within 2% rounding)
    const totalCost = qYes.price * qYes.size + qNo.price * qNo.size;
    node_assert_1.strict.ok(Math.abs(totalCost - 400) / 400 < 0.02, `total cost ${totalCost.toFixed(2)} deviated >2% from budget 400`);
    // Proof: profit at settlement = qty × (1 − pYes − pNo) > 0 regardless of winner
    const settlementProfit = qYes.size * (1 - qYes.price - qNo.price);
    node_assert_1.strict.ok(settlementProfit > 0, `settlement profit ${settlementProfit.toFixed(4)} must be positive`);
});
test("total pair cost is within ~1% of perSideNotional budget", () => {
    const quotes = (0, dn_strategy_1.buildDnQuotes)({
        yesTokenId: YES, noTokenId: NO,
        bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
        tickYes: 0.01, tickNo: 0.01,
        maxSpread: 0.05, perSideNotional: 200,
    });
    const totalCost = quotes.reduce((s, q) => s + q.price * q.size, 0);
    const diff = Math.abs(totalCost - 200);
    node_assert_1.strict.ok(diff / 200 < 0.01, `cost ${totalCost} deviated >1% from budget`);
});
test("refuses to quote when yes/no token ids collide", () => {
    const quotes = (0, dn_strategy_1.buildDnQuotes)({
        yesTokenId: YES, noTokenId: YES,
        bookYes: book(0.55, 0.60), bookNo: book(0.40, 0.45),
        tickYes: 0.01, tickNo: 0.01,
        maxSpread: 0.05, perSideNotional: 200,
    });
    node_assert_1.strict.equal(quotes.length, 0);
});
function bookWithDepth(bestBid, bestAsk, askDepth) {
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
    const quotes = (0, dn_strategy_1.buildDnQuotes)({
        yesTokenId: YES, noTokenId: NO,
        bookYes: bookWithDepth(0.55, 0.60, 100), // YES has only 100 available
        bookNo: bookWithDepth(0.40, 0.45, 150), // NO has 150
        tickYes: 0.01, tickNo: 0.01,
        maxSpread: 0.05, perSideNotional: 100000, // budget far exceeds depth
    });
    node_assert_1.strict.equal(quotes.length, 2);
    node_assert_1.strict.equal(quotes[0].size, 100, "pair must be capped at the thinner leg's depth");
    node_assert_1.strict.equal(quotes[1].size, 100, "both legs identical at the cap");
});
test("DEPTH CAP: market too thin for minSize is skipped entirely (no partial pair)", () => {
    const quotes = (0, dn_strategy_1.buildDnQuotes)({
        yesTokenId: YES, noTokenId: NO,
        bookYes: bookWithDepth(0.55, 0.60, 3), // only 3 available < minSize 5
        bookNo: bookWithDepth(0.40, 0.45, 150),
        tickYes: 0.01, tickNo: 0.01,
        maxSpread: 0.05, perSideNotional: 200, minSize: 5,
    });
    node_assert_1.strict.equal(quotes.length, 0);
});
let failed = 0;
for (const t of tests) {
    try {
        t.run();
        console.log(`  ok  ${t.name}`);
    }
    catch (e) {
        failed++;
        console.error(`  FAIL  ${t.name}\n        ${e.message}`);
    }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
if (failed > 0)
    process.exit(1);
