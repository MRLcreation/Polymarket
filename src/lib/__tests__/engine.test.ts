// Standalone runner — `bun run src/lib/__tests__/engine.test.ts`
//
// Proves the service architecture's promises:
//   • Decision Engine and Strategy Engine are PURE — full behavior table tested
//     with plain numbers, no DB, no network, no clock.
//   • The container assembles with INJECTED fakes — MarketService scores a
//     market end-to-end through the DI seam without touching any database.
import { strict as assert } from "node:assert";
import { createDecisionEngine } from "../../engine/decision-engine";
import { createStrategyEngine } from "../../engine/strategy-engine";
import {
  createAnalyticsEngine,
  createEngine,
  createMemorySnapshotEngine,
  createQuoteEngine,
} from "../../engine/container";
import type { MarketDataPort } from "../../engine/types";
import type { LiveBook } from "../market-data.server";

const tests: { name: string; run: () => void | Promise<void> }[] = [];
const test = (name: string, run: () => void | Promise<void>) => tests.push({ name, run });

function book(bids: [number, number][], asks: [number, number][]): LiveBook {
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

// ── Decision Engine (pure) ──────────────────────────────────────────────────

const decisions = createDecisionEngine();

test("DECIDE order: young + in-band → KEEP (never burn queue priority)", () => {
  const d = decisions.decideOrder({
    ageMs: 60_000,
    ttlMs: 6 * 60 * 60_000,
    priceDistFromMid: 0.01,
    rewardBand: 0.035,
  });
  assert.equal(d.action, "KEEP");
});

test("DECIDE order: outside 80% of the reward band → REPLACE even when young", () => {
  const d = decisions.decideOrder({
    ageMs: 1_000,
    ttlMs: 6 * 60 * 60_000,
    priceDistFromMid: 0.03, // > 0.8 × 0.035 = 0.028
    rewardBand: 0.035,
  });
  assert.equal(d.action, "REPLACE");
  assert.match(d.reason, /reward band/);
});

test("DECIDE order: TTL expiry → REPLACE", () => {
  const d = decisions.decideOrder({
    ageMs: 7 * 60 * 60_000,
    ttlMs: 6 * 60 * 60_000,
    priceDistFromMid: 0.005,
    rewardBand: 0.035,
  });
  assert.equal(d.action, "REPLACE");
  assert.match(d.reason, /TTL/);
});

test("DECIDE pair: one leg imminent, other unreachable → RETREAT (predicted orphan)", () => {
  const d = decisions.decidePair({ etaYesMin: 4, etaNoMin: Infinity });
  assert.equal(d.action, "RETREAT");
});

test("DECIDE pair: BOTH legs imminent is a paired fill under $1 → KEEP", () => {
  const d = decisions.decidePair({ etaYesMin: 4, etaNoMin: 7 });
  assert.equal(d.action, "KEEP", "never retreat from the profitable outcome");
});

test("DECIDE pair: both legs far away → KEEP farming", () => {
  const d = decisions.decidePair({ etaYesMin: 500, etaNoMin: 900 });
  assert.equal(d.action, "KEEP");
});

// ── Strategy Engine (pure) — the orphan policy priority ladder ──────────────

const strategy = createStrategyEngine();
const orphanBase = {
  orphanAvgPrice: 0.55,
  orphanQty: 100,
  orphanAgeMs: 60_000,
  orphanBid: 0.54,
  missingAsk: null as number | null,
  missingBid: 0.43,
  tick: 0.01,
  restingHedgeQty: 0,
  cashAvailable: 10_000,
};

test("ORPHAN 1: taker-heal when the completed set still costs < $1 (locked profit)", () => {
  const p = strategy.planOrphan({ ...orphanBase, missingAsk: 0.44 }); // 0.55+0.44 = 0.99
  assert.deepEqual(p, { action: "TAKER_HEAL", price: 0.44, qty: 100 });
});

test("ORPHAN 2: heal impossible → rest a hedge CAPPED so healing stays a win", () => {
  const p = strategy.planOrphan({ ...orphanBase, missingAsk: 0.47 }); // set 1.02 → no heal
  assert.equal(p.action, "REST_HEDGE");
  if (p.action === "REST_HEDGE") {
    assert.ok(0.55 + p.price < 0.999, "hedge priced so the set stays under $1");
    assert.equal(p.qty, 100);
  }
});

test("ORPHAN 3: hedge already resting + inside grace → HOLD", () => {
  const p = strategy.planOrphan({ ...orphanBase, missingAsk: 0.47, restingHedgeQty: 100 });
  assert.equal(p.action, "HOLD");
});

test("ORPHAN 4a: hard stop hit → FLATTEN immediately, bounded loss", () => {
  const p = strategy.planOrphan({
    ...orphanBase,
    missingAsk: 0.47,
    restingHedgeQty: 100,
    orphanBid: 0.5, // 0.55 − 0.04 = 0.51 ≥ 0.50 → stop
  });
  assert.deepEqual(p, { action: "FLATTEN", reason: "stop-loss" });
});

test("ORPHAN 4b: grace expired → FLATTEN", () => {
  const p = strategy.planOrphan({
    ...orphanBase,
    missingAsk: 0.47,
    restingHedgeQty: 100,
    orphanAgeMs: 46 * 60_000,
  });
  assert.deepEqual(p, { action: "FLATTEN", reason: "grace-expired" });
});

test("ORPHAN: no bid at all → HOLD honestly (never invent an exit)", () => {
  const p = strategy.planOrphan({
    ...orphanBase,
    missingAsk: 0.47,
    restingHedgeQty: 100,
    orphanBid: null,
  });
  assert.equal(p.action, "HOLD");
});

// ── Container: DI assembly with fakes, zero database ────────────────────────

const fakeData: MarketDataPort = {
  getBook: async (tokenId) =>
    tokenId === "yes"
      ? book([[0.485, 5000], [0.48, 8000]], [[0.515, 5000], [0.52, 8000]])
      : book([[0.485, 5000]], [[0.515, 5000]]),
  getTape: async () => [],
  getTickSize: async () => 0.01,
};

test("CONTAINER: assembles with an injected fake data port (no DB touched)", async () => {
  const engine = createEngine({
    db: {} as never, // never dereferenced by the services this test exercises
    overrides: { data: fakeData },
  });
  const sc = await engine.markets.score(
    {
      id: "m1",
      name: "test market",
      conditionId: "0x0",
      yesTokenId: "yes",
      noTokenId: "no",
      poolUsdPerDay: 300,
      maxSpread: 0.03,
      minSize: 5,
      midpoint: 0.5,
    },
    1000,
  );
  assert.equal(sc.veto, null);
  assert.ok(sc.score > 0 && sc.estDailyUsd >= 1, "scored through the DI seam");
});

test("CONTAINER: quote engine ladders through the seam (pure delegation)", () => {
  const q = createQuoteEngine();
  const lv = q.ladder({
    qtyPerLeg: 3000,
    topYes: 0.58,
    topNo: 0.41,
    tickYes: 0.001,
    tickNo: 0.001,
    minPerLevel: 200,
  });
  assert.equal(lv.reduce((a, l) => a + l.qty, 0), 3000);
});

test("SNAPSHOT: memory engine captures and bounds its buffer", async () => {
  const snap = createMemorySnapshotEngine(2);
  for (let i = 0; i < 3; i++) {
    await snap.capture({ atMs: i, marketId: "m", bookYes: null, bookNo: null, tapeLen: 0 });
  }
  assert.equal(snap.all().length, 2, "ring buffer holds capacity");
  assert.equal(snap.all()[0].atMs, 1, "oldest evicted");
});

test("ANALYTICS: netEdge = money received + realized P&L (the go-live number)", () => {
  const a = createAnalyticsEngine();
  const net = a.netEdge({
    quoted: 0,
    makerFills: 0,
    rewardsAccrued: 0,
    rewardsPaid: 12.5,
    rewardsForfeited: 3.1,
    realizedPnl: -4.25,
    riskRetreats: 0,
    hedgedMarkets: 0,
    directionalMarkets: 0,
  });
  assert.equal(net, 8.25);
});

// Wrapped runner (no top-level await — keeps the CJS test bundle happy).
(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.run();
      console.log(`  ok  ${t.name}`);
    } catch (e) {
      failed++;
      console.error(`  FAIL  ${t.name}\n        ${(e as Error).message}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  if (failed > 0) process.exit(1);
})();
