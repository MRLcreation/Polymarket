// Standalone runner — pins the ADNRE brain: inventory scoring, emergency
// thresholds, the adaptive repricing formula, hedge phases, fill prediction.
import { strict as assert } from "node:assert";
import {
  adaptiveHedgeBid,
  assessInventory,
  hedgePhase,
  inventoryRatio,
  inventoryScoreUsd,
  predictFillPressure,
} from "../adnre";
import type { TradePrint } from "../market-data.server";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

const YES = "tok_yes";
const NOW = 50_000_000;
const print = (side: "BUY" | "SELL", size: number, minsAgo: number): TradePrint => ({
  asset: YES,
  side,
  price: 0.5,
  size,
  timestampMs: NOW - minsAgo * 60_000,
});

// ── Inventory score & ratio (spec's own examples) ───────────────────────────

test("inventory score: spec examples ($10 healthy, $750 danger)", () => {
  assert.equal(inventoryScoreUsd(480, 470), 10);
  assert.equal(inventoryScoreUsd(1000, 250), 750);
});

test("inventory ratio: spec examples (5× aggressive, 1.1× gentle)", () => {
  assert.ok(Math.abs(inventoryRatio(500, 100) - 500 / 101) < 1e-9);
  assert.ok(inventoryRatio(500, 100) > 4.9);
  assert.ok(inventoryRatio(110, 100) < 1.1);
  // Symmetric: heavy side is heavy regardless of which leg it is.
  assert.equal(inventoryRatio(100, 500), inventoryRatio(500, 100));
});

test("emergency thresholds: >5% WARN, >10% EMERGENCY, else NORMAL", () => {
  const eq = 10_000;
  const normal = assessInventory({ yesValueUsd: 480, noValueUsd: 470, equityUsd: eq });
  assert.equal(normal.state, "NORMAL");
  const warn = assessInventory({ yesValueUsd: 900, noValueUsd: 300, equityUsd: eq });
  assert.equal(warn.state, "WARN");
  assert.equal(warn.heavySide, "YES");
  const emergency = assessInventory({ yesValueUsd: 250, noValueUsd: 1500, equityUsd: eq });
  assert.equal(emergency.state, "EMERGENCY");
  assert.equal(emergency.heavySide, "NO");
  // Balanced book has no heavy side.
  assert.equal(assessInventory({ yesValueUsd: 5, noValueUsd: 5, equityUsd: eq }).heavySide, null);
});

// ── Adaptive repricing formula ──────────────────────────────────────────────

test("repricing: high imbalance escalates faster than low imbalance", () => {
  const base = { currentBid: 0.39, tickSize: 0.002, capPrice: 0.45, fillProbability: 0.5 };
  const gentle = adaptiveHedgeBid({ ...base, invRatio: 1.1 });
  const aggressive = adaptiveHedgeBid({ ...base, invRatio: 5 });
  assert.ok(aggressive.steps > gentle.steps, "ratio 5 must step further than ratio 1.1");
  assert.ok(aggressive.price > gentle.price);
});

test("repricing: low fill probability escalates, high probability rests easy", () => {
  const base = { currentBid: 0.39, tickSize: 0.002, capPrice: 0.45, invRatio: 1 };
  const hopeless = adaptiveHedgeBid({ ...base, fillProbability: 0.12 });
  const confident = adaptiveHedgeBid({ ...base, fillProbability: 0.92 });
  assert.ok(hopeless.steps > confident.steps, "12% pFill must be more aggressive than 92%");
});

test("repricing: NEVER crosses the cap, always ≥1 tick, stays on grid", () => {
  const r = adaptiveHedgeBid({
    currentBid: 0.398,
    tickSize: 0.002,
    capPrice: 0.4,
    invRatio: 50,
    fillProbability: 0,
  });
  assert.ok(r.price <= 0.4 + 1e-9, "cap must hold under maximum aggression");
  const onGrid = Math.abs(r.price / 0.002 - Math.round(r.price / 0.002)) < 1e-6;
  assert.ok(onGrid, "price must sit on the tick grid");
  const single = adaptiveHedgeBid({
    currentBid: 0.39,
    tickSize: 0.002,
    capPrice: 0.45,
    invRatio: 0.1,
    fillProbability: 1,
  });
  assert.equal(single.steps, 1, "escalation always moves at least one tick");
});

// ── Hedge phases ────────────────────────────────────────────────────────────

test("hedge phases: REST → ESCALATE → AGGRESSIVE by age", () => {
  const cfg = { repriceEveryMs: 60_000, aggressiveAfterMs: 600_000 };
  assert.equal(hedgePhase({ orphanAgeMs: 5_000, ...cfg }), "REST");
  assert.equal(hedgePhase({ orphanAgeMs: 120_000, ...cfg }), "ESCALATE");
  assert.equal(hedgePhase({ orphanAgeMs: 900_000, ...cfg }), "AGGRESSIVE");
});

// ── Fill prediction ─────────────────────────────────────────────────────────

test("prediction: sell-heavy tape endangers the YES bid", () => {
  const p = predictFillPressure(
    [print("SELL", 900, 2), print("SELL", 600, 1), print("BUY", 100, 3)],
    YES,
    5 * 60_000,
    NOW,
  );
  assert.ok(p.probYesFillsFirst > 0.9);
  assert.equal(p.dangerSide, "YES");
});

test("prediction: buy-heavy tape endangers the NO bid", () => {
  const p = predictFillPressure(
    [print("BUY", 800, 2), print("SELL", 100, 1)],
    YES,
    5 * 60_000,
    NOW,
  );
  assert.ok(p.probYesFillsFirst < 0.3);
  assert.equal(p.dangerSide, "NO");
});

test("prediction: silence or noise → 0.5 and NO danger call", () => {
  assert.equal(predictFillPressure([], YES, 5 * 60_000, NOW).probYesFillsFirst, 0.5);
  assert.equal(predictFillPressure([], YES, 5 * 60_000, NOW).dangerSide, null);
  const noisy = predictFillPressure(
    [print("BUY", 100, 1), print("SELL", 120, 2)],
    YES,
    5 * 60_000,
    NOW,
  );
  assert.equal(noisy.dangerSide, null, "55/45 lean is noise, not a prediction");
  // Out-of-window prints must not count.
  const stale = predictFillPressure([print("SELL", 5000, 60)], YES, 5 * 60_000, NOW);
  assert.equal(stale.probYesFillsFirst, 0.5);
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
