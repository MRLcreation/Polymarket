// Standalone runner — `npx tsx src/lib/__tests__/ledger-reconcile.test.ts`
// (bun is not installed here). Pins the spec's "unaccounted = $0" identity:
//     cash + inventory-at-cost  =  seed + realized P&L + rewards credited
import { strict as assert } from "node:assert";
import {
  reconcileWallet,
  reconcileLedger,
  rewardsCreditedFromSamples,
  RECONCILE_TOLERANCE_USD,
} from "../ledger-reconcile";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

// ── the identity ────────────────────────────────────────────────────────────

test("untouched seed reconciles exactly", () => {
  const r = reconcileWallet({
    label: "w1", seedUsd: 10000, cashUsd: 10000,
    inventoryAtCostUsd: 0, realizedPnlUsd: 0, rewardsCreditedUsd: 0,
  });
  assert.equal(r.unaccountedUsd, 0);
  assert.equal(r.ok, true);
});

test("an open BUY moves cash into inventory and equity is unchanged", () => {
  // Spent $60 of cash, holds $60 of shares at cost. Nothing realized yet.
  const r = reconcileWallet({
    label: "w1", seedUsd: 10000, cashUsd: 9940,
    inventoryAtCostUsd: 60, realizedPnlUsd: 0, rewardsCreditedUsd: 0,
  });
  assert.equal(r.unaccountedUsd, 0, "a buy must not change equity");
  assert.equal(r.ok, true);
});

test("a realized loss is explained by the pnl term", () => {
  // Bought $60, sold back for $59.80 → pnl −0.20, flat.
  const r = reconcileWallet({
    label: "w1", seedUsd: 10000, cashUsd: 9999.8,
    inventoryAtCostUsd: 0, realizedPnlUsd: -0.2, rewardsCreditedUsd: 0,
  });
  assert.equal(r.unaccountedUsd, 0);
});

test("credited rewards are explained by the rewards term", () => {
  const r = reconcileWallet({
    label: "w1", seedUsd: 10000, cashUsd: 10002.5,
    inventoryAtCostUsd: 0, realizedPnlUsd: 0, rewardsCreditedUsd: 2.5,
  });
  assert.equal(r.unaccountedUsd, 0);
});

test("cash appearing from nowhere is caught as unaccounted", () => {
  // A double-credited settle: +$5 of cash nothing in the history explains.
  const r = reconcileWallet({
    label: "w1", seedUsd: 10000, cashUsd: 10005,
    inventoryAtCostUsd: 0, realizedPnlUsd: 0, rewardsCreditedUsd: 0,
  });
  assert.equal(r.unaccountedUsd, 5);
  assert.equal(r.ok, false);
});

test("inventory vanishing without a booked sale is caught", () => {
  // Position deleted but no pnl booked → equity short by its cost.
  const r = reconcileWallet({
    label: "w1", seedUsd: 10000, cashUsd: 9940,
    inventoryAtCostUsd: 0, realizedPnlUsd: 0, rewardsCreditedUsd: 0,
  });
  assert.equal(r.unaccountedUsd, -60);
  assert.equal(r.ok, false);
});

test("float noise inside tolerance still reconciles", () => {
  const r = reconcileWallet({
    label: "w1", seedUsd: 10000, cashUsd: 10000 + RECONCILE_TOLERANCE_USD / 2,
    inventoryAtCostUsd: 0, realizedPnlUsd: 0, rewardsCreditedUsd: 0,
  });
  assert.equal(r.ok, true);
});

// ── report aggregation ──────────────────────────────────────────────────────

test("report is ok only when every wallet reconciles", () => {
  const good = { seedUsd: 10000, cashUsd: 10000, inventoryAtCostUsd: 0, realizedPnlUsd: 0, rewardsCreditedUsd: 0 };
  const ok = reconcileLedger([{ label: "a", ...good }, { label: "b", ...good }]);
  assert.equal(ok.ok, true);
  assert.equal(ok.totalUnaccountedUsd, 0);
  assert.match(ok.summary, /LEDGER OK/);

  const bad = reconcileLedger([{ label: "a", ...good }, { label: "b", ...good, cashUsd: 10003 }]);
  assert.equal(bad.ok, false);
  assert.equal(bad.totalUnaccountedUsd, 3);
  assert.match(bad.summary, /LEDGER DRIFT/);
  assert.match(bad.summary, /1\/2 wallet/);
});

test("opposite drifts do NOT cancel — that is two bugs, not zero", () => {
  const base = { seedUsd: 10000, inventoryAtCostUsd: 0, realizedPnlUsd: 0, rewardsCreditedUsd: 0 };
  const r = reconcileLedger([
    { label: "a", ...base, cashUsd: 10005 },
    { label: "b", ...base, cashUsd: 9995 },
  ]);
  assert.equal(r.totalUnaccountedUsd, 10, "must sum absolute values");
  assert.equal(r.ok, false);
});

// ── replaying the daily settlement rule ─────────────────────────────────────

test("only CLOSED days that cleared the $1 floor count as credited", () => {
  const credited = rewardsCreditedFromSamples(
    [
      { dayKey: "d1", usd: 0.7 }, { dayKey: "d1", usd: 0.6 }, // d1 total 1.30 → paid
      { dayKey: "d2", usd: 0.4 },                              // d2 total 0.40 → forfeited
      { dayKey: "today", usd: 5.0 },                           // still open → excluded
    ],
    "today",
  );
  assert.equal(credited, 1.3);
});

test("a day exactly at the floor is paid", () => {
  assert.equal(rewardsCreditedFromSamples([{ dayKey: "d1", usd: 1 }], "today"), 1);
});

test("no samples ⇒ nothing credited", () => {
  assert.equal(rewardsCreditedFromSamples([], "today"), 0);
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
