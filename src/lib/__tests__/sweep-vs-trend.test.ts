// Standalone runner — `bun run src/lib/__tests__/sweep-vs-trend.test.ts`
// (bun is not installed here; use `npx tsx` instead).
// Pins the PURE flow-feature arithmetic: persistence sign, acceleration, drift,
// and the provisional adverse-trend score. These features are logged in shadow
// mode next to each fill's markout; nothing here drives a live decision yet.
import { strict as assert } from "node:assert";
import { flowFeatures, adverseTrendScore, FLOW_WINDOW_MS } from "../sweep-vs-trend";
import type { TradePrint } from "../market-data.server";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

const TOK = "tok_yes";
const NOW = 100_000_000;
const p = (side: "BUY" | "SELL", size: number, price: number, ageMs: number): TradePrint => ({
  asset: TOK,
  side,
  size,
  price,
  timestampMs: NOW - ageMs,
});

// ── flowFeatures ────────────────────────────────────────────────────────────

test("empty tape ⇒ neutral, zeroed features", () => {
  const f = flowFeatures([], TOK, { nowMs: NOW });
  assert.equal(f.n, 0);
  assert.equal(f.totalVol, 0);
  assert.equal(f.persistence, 0);
  assert.equal(f.acceleration, 1);
  assert.equal(f.drift, 0);
});

test("all-sell tape ⇒ persistence −1 (downward pressure)", () => {
  const f = flowFeatures(
    [p("SELL", 100, 0.5, 40_000), p("SELL", 100, 0.48, 10_000)],
    TOK,
    { nowMs: NOW },
  );
  assert.equal(f.persistence, -1);
  assert.equal(f.sellVol, 200);
  assert.equal(f.buyVol, 0);
  assert.equal(f.drift, +(0.48 - 0.5).toFixed(6)); // -0.02
});

test("all-buy tape ⇒ persistence +1 (upward pressure)", () => {
  const f = flowFeatures([p("BUY", 50, 0.5, 5_000)], TOK, { nowMs: NOW });
  assert.equal(f.persistence, 1);
});

test("balanced tape ⇒ persistence ~0", () => {
  const f = flowFeatures(
    [p("BUY", 100, 0.5, 30_000), p("SELL", 100, 0.5, 5_000)],
    TOK,
    { nowMs: NOW },
  );
  assert.equal(f.persistence, 0);
});

test("only-recent volume ⇒ acceleration reported as 2, not Infinity", () => {
  // Both prints in the second half of the window (age < windowMs/2).
  const f = flowFeatures(
    [p("SELL", 40, 0.5, 10_000), p("SELL", 60, 0.49, 5_000)],
    TOK,
    { nowMs: NOW, windowMs: FLOW_WINDOW_MS },
  );
  assert.equal(f.acceleration, 2);
});

test("accelerating sell burst ⇒ acceleration > 1", () => {
  // 20 early, 80 late ⇒ 80/20 = 4.
  const f = flowFeatures(
    [p("SELL", 20, 0.5, 45_000), p("SELL", 80, 0.47, 5_000)],
    TOK,
    { nowMs: NOW },
  );
  assert.equal(f.acceleration, 4);
});

test("trades on other tokens and outside the window are ignored", () => {
  const other: TradePrint = { asset: "tok_no", side: "SELL", size: 999, price: 0.5, timestampMs: NOW - 1000 };
  const stale = p("SELL", 999, 0.5, FLOW_WINDOW_MS + 5_000);
  const f = flowFeatures([other, stale, p("BUY", 10, 0.5, 1_000)], TOK, { nowMs: NOW });
  assert.equal(f.n, 1);
  assert.equal(f.buyVol, 10);
});

// ── adverseTrendScore ───────────────────────────────────────────────────────

test("sell-dominant flow scores HIGH adverse for a BUY fill", () => {
  const f = flowFeatures(
    [p("SELL", 30, 0.5, 45_000), p("SELL", 40, 0.48, 8_000), p("SELL", 90, 0.47, 5_000)],
    TOK,
    { nowMs: NOW },
  );
  const s = adverseTrendScore(f, "BUY");
  assert.ok(s > 0.9, `expected high adverse score, got ${s}`);
});

test("same sell-dominant flow is NOT adverse for a SELL fill", () => {
  const f = flowFeatures([p("SELL", 100, 0.47, 5_000)], TOK, { nowMs: NOW });
  assert.equal(adverseTrendScore(f, "SELL"), 0);
});

test("buy-dominant flow is favourable for a BUY fill ⇒ score 0", () => {
  const f = flowFeatures([p("BUY", 100, 0.53, 5_000)], TOK, { nowMs: NOW });
  assert.equal(adverseTrendScore(f, "BUY"), 0);
});

test("too few prints ⇒ score 0 (tape too thin to judge)", () => {
  const f = flowFeatures([p("SELL", 100, 0.4, 5_000)], TOK, { nowMs: NOW });
  assert.equal(adverseTrendScore(f, "BUY", 3), 0); // n=1 < minPrints 3
});

test("adverse score is always within [0,1]", () => {
  const f = flowFeatures(
    [p("SELL", 10, 0.6, 50_000), p("SELL", 500, 0.30, 1_000)],
    TOK,
    { nowMs: NOW },
  );
  const s = adverseTrendScore(f, "BUY");
  assert.ok(s >= 0 && s <= 1, `score out of range: ${s}`);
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
