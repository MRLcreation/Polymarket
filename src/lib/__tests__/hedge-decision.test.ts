// Standalone runner — `bun run src/lib/__tests__/hedge-decision.test.ts`.
// Pins the post-fill hedge brain: the parity ceiling, the wait-vs-cross EV
// comparison, and the inventory short-circuits.
//
// T1 is the regression that matters: it reproduces the reported bug (hedge
// placed but never fills) and asserts the new ceiling reaches the market.
import { strict as assert } from "node:assert";
import {
  decideHedge,
  decideSetExit,
  decideOrphanExit,
  shouldHoldSet,
  vwapToFill,
  DEFAULT_HEDGE_CONFIG,
  SET_REDEEM_VALUE,
} from "../hedge-decision";
import type { HedgeDecisionInput } from "../hedge-decision";
import type { LiveBook, LiveBookRow, TradePrint } from "../market-data.server";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

const NOW = 50_000_000;
const YES_TOK = "tok_yes";
const NO_TOK = "tok_no";

/** The old, broken ceiling — kept here so T1 can assert we escaped it. */
const SET_NEVER_LOSE_MAX = 0.999;
const oldCap = (avg: number, tick: number) => SET_NEVER_LOSE_MAX - avg - tick;

function book(bids: LiveBookRow[], asks: LiveBookRow[]): LiveBook {
  const bestBid = bids[0]?.price ?? 0;
  const bestAsk = asks[0]?.price ?? 0;
  return {
    bids,
    asks,
    bestBid,
    bestAsk,
    midpoint: (bestBid + bestAsk) / 2,
    spread: bestAsk - bestBid,
    ts: NOW,
  };
}

const print = (
  asset: string,
  side: "BUY" | "SELL",
  price: number,
  size: number,
  minsAgo: number,
): TradePrint => ({ asset, side, price, size, timestampMs: NOW - minsAgo * 60_000 });

/** The reported scenario: bid YES/NO 0.485; YES fills; NO has risen to ~0.54. */
function bugScenario(over: Partial<HedgeDecisionInput> = {}): HedgeDecisionInput {
  return {
    orphan: { outcome: "YES", tokenId: YES_TOK, qty: 100, avgPrice: 0.485, ageMs: 0 },
    bookOrphan: book([{ price: 0.455, size: 5000 }], [{ price: 0.465, size: 5000 }]),
    bookMissing: book([{ price: 0.535, size: 5000 }], [{ price: 0.545, size: 5000 }]),
    missingTokenId: NO_TOK,
    tick: 0.001,
    trades: [],
    inventory: { yesValueUsd: 48.5, noValueUsd: 0, equityUsd: 10_000 },
    cashUsd: 5_000,
    nowMs: NOW,
    ...over,
  };
}

// ── T1: REGRESSION — the unfillable hedge ───────────────────────────────────

test("T1 regression: ceiling clears the legacy cap but never breaches $1.00", () => {
  const d = decideHedge(bugScenario());

  // The old formula produced 0.999 - 0.485 - 0.001 = 0.513, which sat BELOW the
  // entire NO book (bestBid 0.535) and so matched zero taker prints — the bug.
  const legacy = oldCap(0.485, 0.001);
  assert.ok(Math.abs(legacy - 0.513) < 1e-9, `legacy cap should be 0.513, got ${legacy}`);
  assert.ok(
    d.maxHedgePrice > legacy,
    `ceiling ${d.maxHedgePrice} must still clear the legacy cap ${legacy}`,
  );

  // With the SAFE default (hardMaxSetLossPerShare = 0) the binding bound is the
  // $1.00 rule, not parity: 1 - avg = 1 - 0.485 = 0.515 (parity would be 0.545).
  assert.ok(
    Math.abs(d.maxHedgePrice - 0.515) < 1e-9,
    `expected the $1 bound 0.515, got ${d.maxHedgePrice}`,
  );
  assert.ok(d.maxSetCost <= 1 + 1e-9, `set must never exceed $1.00, got ${d.maxSetCost}`);

  // The NO ask (0.545) is ABOVE that ceiling, so completing this set would cost
  // 0.485 + 0.545 = $1.03. Refusing is the point — it must not invent a fill.
  if (d.action === "HEDGE_TAKER" || d.action === "HEDGE_RESTING") {
    assert.ok(
      d.price! <= d.maxHedgePrice + 1e-9,
      `any hedge must respect the ceiling, got ${d.price} > ${d.maxHedgePrice}`,
    );
  }
});

// ── T2: the parity identity ─────────────────────────────────────────────────

test("T2 parity: ceiling = min(parity, the $1 bound), and parity is indifference", () => {
  // Ceiling = min(1 − orphanBestBid, 1 − avg). Which one binds is decided by
  // whether the orphan is in profit: bOrph < avg (a loser, as here) ⇒ the $1
  // rule binds; bOrph > avg (a winner) ⇒ parity binds and is tighter than $1.
  const d = decideHedge(bugScenario());
  assert.ok(
    Math.abs(d.maxHedgePrice - Math.min(1 - 0.455, 1 - 0.485)) < 1e-9,
    `expected min(parity, \$1 bound), got ${d.maxHedgePrice}`,
  );

  const winner = decideHedge(
    bugScenario({ bookOrphan: book([{ price: 0.52, size: 5000 }], [{ price: 0.53, size: 5000 }]) }),
  );
  assert.ok(
    Math.abs(winner.maxHedgePrice - (1 - 0.52)) < 1e-9,
    `orphan in profit ⇒ parity binds, got ${winner.maxHedgePrice}`,
  );

  // At exactly p = 1 - bOrphan the two certain branches are indifferent.
  const q = 100;
  const a = 0.485;
  const bOrph = 0.455;
  const p = 1 - bOrph;
  const evHedgeAtParity = (1 - a - p) * q;
  const evFlattenNow = (bOrph - a) * q;
  assert.ok(
    Math.abs(evHedgeAtParity - evFlattenNow) < 1e-9,
    `parity must equalise: hedge ${evHedgeAtParity} vs flatten ${evFlattenNow}`,
  );
});

// ── T3: dominance — a chosen hedge is never worse than flattening ───────────

test("T3 dominance: any hedge action beats or ties flattening", () => {
  const avgs = [0.3, 0.485, 0.7];
  const bidOffsets = [-0.03, -0.01, 0.01];
  let checked = 0;

  for (const a of avgs) {
    for (const off of bidOffsets) {
      const bOrph = +(a + off).toFixed(4);
      if (bOrph <= 0.01 || bOrph >= 0.99) continue;
      for (let i = 0; i < 20; i++) {
        const missAsk = +(0.3 + i * 0.03).toFixed(4);
        if (missAsk <= 0.01 || missAsk >= 0.99) continue;
        const d = decideHedge(
          bugScenario({
            orphan: { outcome: "YES", tokenId: YES_TOK, qty: 100, avgPrice: a, ageMs: 0 },
            bookOrphan: book(
              [{ price: bOrph, size: 5000 }],
              [{ price: +(bOrph + 0.01).toFixed(4), size: 5000 }],
            ),
            bookMissing: book(
              [{ price: +(missAsk - 0.01).toFixed(4), size: 5000 }],
              [{ price: missAsk, size: 5000 }],
            ),
          }),
        );
        checked++;
        if (d.action === "HEDGE_TAKER" || d.action === "HEDGE_RESTING") {
          assert.ok(
            d.ev.best >= d.ev.flatten - 1e-6,
            `hedge EV ${d.ev.best} must not be worse than flatten ${d.ev.flatten} ` +
              `(a=${a} bOrph=${bOrph} missAsk=${missAsk})`,
          );
        }
      }
    }
  }
  assert.ok(checked > 100, `expected a real grid, only checked ${checked}`);
});

// ── T4: the loss bound is self-enforcing ────────────────────────────────────

test("T4 loss bound: backstop always; 4c budget whenever the stop has not fired", () => {
  const STOP = 0.04;
  for (const a of [0.3, 0.485, 0.7]) {
    for (const off of [-0.05, -0.03, -0.01, 0.01]) {
      const bOrph = +(a + off).toFixed(4);
      if (bOrph <= 0.01 || bOrph >= 0.99) continue;
      const d = decideHedge(
        bugScenario({
          orphan: { outcome: "YES", tokenId: YES_TOK, qty: 100, avgPrice: a, ageMs: 0 },
          bookOrphan: book(
            [{ price: bOrph, size: 5000 }],
            [{ price: +(bOrph + 0.01).toFixed(4), size: 5000 }],
          ),
        }),
      );
      assert.ok(
        d.maxSetCost <= 1 + DEFAULT_HEDGE_CONFIG.hardMaxSetLossPerShare + 1e-9,
        `backstop breached: ${d.maxSetCost}`,
      );
      // While the engine is still holding (stop not hit), parity self-limits to 1.04.
      if (bOrph > a - STOP) {
        assert.ok(
          d.maxSetCost <= 1 + STOP + 1e-9,
          `stop budget breached: setCost ${d.maxSetCost} with bOrph ${bOrph}, a ${a}`,
        );
      }
    }
  }
});

// ── T5: EMERGENCY short-circuits, even when waiting looks great ─────────────

test("T5 EMERGENCY: EV cannot argue the engine out of hedging", () => {
  const d = decideHedge(
    bugScenario({
      // 15% of equity unhedged → EMERGENCY (threshold 10%).
      inventory: { yesValueUsd: 1500, noValueUsd: 0, equityUsd: 10_000 },
      // Make waiting look irresistible: no queue, heavy qualifying flow, fat pool.
      bookMissing: book([{ price: 0.535, size: 0 }], [{ price: 0.545, size: 5000 }]),
      trades: Array.from({ length: 40 }, (_, i) =>
        print(NO_TOK, "SELL", 0.53, 200, i * 0.1),
      ),
      reward: { poolUsdPerDay: 5000, maxSpread: 0.035, minSize: 10, competingQMin: 1 },
    }),
  );
  assert.equal(d.forced, true);
  assert.ok(
    ["HEDGE_TAKER", "REDUCE", "FLATTEN"].includes(d.action),
    `expected an immediate action, got ${d.action}`,
  );
  assert.match(d.reason, /EMERGENCY/);
});

// ── T6: max_inventory_usdc hard breach (the resurrected dead column) ────────

test("T6 hard cap: unhedged notional above max_inventory_usdc forces action", () => {
  const d = decideHedge(
    bugScenario({
      // 2500 unhedged but tiny fraction of a huge equity → state stays NORMAL.
      orphan: { outcome: "YES", tokenId: YES_TOK, qty: 5000, avgPrice: 0.5, ageMs: 0 },
      inventory: { yesValueUsd: 2500, noValueUsd: 0, equityUsd: 10_000_000 },
      cashUsd: 1_000_000,
    }),
    { maxInventoryUsd: 2000 },
  );
  assert.equal(d.inventory.state, "NORMAL", "fraction alone should not trip");
  assert.equal(d.forced, true);
  assert.match(d.reason, /max_inventory_usdc/);
  assert.notEqual(d.action, "WAIT");
});

// ── T7: the wait ceiling ────────────────────────────────────────────────────

test("T7 ceiling: past maxWaitMs the engine must act", () => {
  const d = decideHedge(
    bugScenario({
      orphan: { outcome: "YES", tokenId: YES_TOK, qty: 100, avgPrice: 0.485, ageMs: 31_000 },
      bookMissing: book([{ price: 0.535, size: 0 }], [{ price: 0.545, size: 5000 }]),
      trades: Array.from({ length: 40 }, (_, i) =>
        print(NO_TOK, "SELL", 0.53, 200, i * 0.1),
      ),
    }),
  );
  assert.equal(d.forced, true);
  assert.match(d.reason, /wait ceiling/);
  assert.notEqual(d.action, "WAIT");
  assert.notEqual(d.action, "HEDGE_RESTING");
});

// ── T8: waiting wins when it genuinely should ───────────────────────────────

test("T8 wait: zero queue + heavy flow + cheap rest beats crossing", () => {
  const d = decideHedge(
    bugScenario({
      // Nothing ahead of us at the bid, and a torrent of qualifying SELL flow.
      bookMissing: book([{ price: 0.51, size: 0 }], [{ price: 0.545, size: 5000 }]),
      trades: Array.from({ length: 60 }, (_, i) =>
        print(NO_TOK, "SELL", 0.5, 400, i * 0.05),
      ),
      reward: { poolUsdPerDay: 2000, maxSpread: 0.035, minSize: 10, competingQMin: 10 },
    }),
  );
  assert.equal(d.action, "HEDGE_RESTING");
  assert.equal(d.forced, false);
  assert.ok(d.price! < 0.545, "resting price must undercut the ask");
  assert.ok(
    d.ev.wait > d.ev.taker,
    `wait ${d.ev.wait} should beat taker ${d.ev.taker}`,
  );
});

// ── T9: adverse drift kills the wait; silence does not ─────────────────────

test("T9 drift: adverse tape flips wait→cross, empty tape does not penalise", () => {
  const waitCase = bugScenario({
    bookMissing: book([{ price: 0.51, size: 0 }], [{ price: 0.545, size: 5000 }]),
    trades: Array.from({ length: 60 }, (_, i) => print(NO_TOK, "SELL", 0.5, 400, i * 0.05)),
    reward: { poolUsdPerDay: 2000, maxSpread: 0.035, minSize: 10, competingQMin: 10 },
  });
  const baseline = decideHedge(waitCase);
  assert.equal(baseline.action, "HEDGE_RESTING");
  assert.equal(baseline.ev.adverseDriftPerShare, 0, "empty orphan tape ⇒ no drift charge");

  // Same book, but the ORPHAN leg has been sliding — both prints must sit INSIDE
  // the drift window (now 10 minutes, so that a sharp recent move is not divided
  // down to nothing the way a 1-hour window did).
  const drifting = decideHedge({
    ...waitCase,
    trades: [
      ...waitCase.trades,
      print(YES_TOK, "SELL", 0.49, 10, 9),
      print(YES_TOK, "SELL", 0.46, 10, 1),
    ],
  });
  assert.ok(
    drifting.ev.adverseDriftPerShare < 0,
    `expected an adverse drift charge, got ${drifting.ev.adverseDriftPerShare}`,
  );
  assert.ok(
    drifting.ev.wait <= baseline.ev.wait,
    "adverse drift must not improve the wait branch",
  );
});

// ── T10: depth-aware taker pricing ──────────────────────────────────────────

test("T10 depth: taker uses VWAP, and a thin book is infeasible not phantom", () => {
  assert.ok(Math.abs(vwapToFill([{ price: 0.5, size: 100 }], 100) - 0.5) < 1e-9);
  const vw = vwapToFill(
    [
      { price: 0.545, size: 50 },
      { price: 0.56, size: 100 },
      { price: 0.6, size: 5000 },
    ],
    500,
  );
  // 50@0.545 + 100@0.56 + 350@0.60 = 27.25 + 56 + 210 = 293.25 → 0.5865
  assert.ok(Math.abs(vw - 0.5865) < 1e-6, `expected VWAP 0.5865, got ${vw}`);
  assert.ok(vw > 0.545, "must not price the whole clip at bestAsk");

  // Too thin to complete → Infinity, never a fabricated fill.
  assert.equal(vwapToFill([{ price: 0.5, size: 10 }], 500), Infinity);

  const d = decideHedge(
    bugScenario({
      orphan: { outcome: "YES", tokenId: YES_TOK, qty: 500, avgPrice: 0.485, ageMs: 0 },
      bookMissing: book([{ price: 0.535, size: 5000 }], [{ price: 0.545, size: 10 }]),
    }),
  );
  assert.notEqual(d.action, "HEDGE_TAKER", "cannot cross a book that lacks the depth");
});

// ── T11: cash-short degrades to REDUCE ──────────────────────────────────────

test("T11 cash-short: hedge what we can, flatten the remainder", () => {
  const d = decideHedge(
    bugScenario({
      orphan: { outcome: "YES", tokenId: YES_TOK, qty: 100, avgPrice: 0.485, ageMs: 31_000 },
      // The ask must sit UNDER the $1 ceiling (0.515) or the refusal is a price
      // problem, not a cash one — this test is about the cash path.
      bookMissing: book([{ price: 0.49, size: 5000 }], [{ price: 0.5, size: 5000 }]),
      cashUsd: 20, // 100 sh @ 0.50 needs $50
    }),
  );
  assert.equal(d.action, "REDUCE");
  assert.ok(d.qty! > 0 && d.qty! < 100, `expected a partial remainder, got ${d.qty}`);
  assert.match(d.reason, /cash covers only/);
});

// ── T12: flatten when the missing book is worse than the orphan book ───────

test("T12 flatten: ask above parity ⇒ exit rather than overpay", () => {
  const d = decideHedge(
    bugScenario({
      orphan: { outcome: "YES", tokenId: YES_TOK, qty: 100, avgPrice: 0.485, ageMs: 31_000 },
      // parity = 1 - 0.455 = 0.545, but the NO ask is 0.60.
      bookMissing: book([{ price: 0.59, size: 5000 }], [{ price: 0.6, size: 5000 }]),
    }),
  );
  assert.equal(d.action, "FLATTEN");
  assert.ok(d.ev.flatten >= d.ev.taker, "flatten must be the better certain branch here");
});

// ── T13: fullWithinTtl, not partial ─────────────────────────────────────────

test("T13 partial fills do not justify waiting (a partial hedge is still an orphan)", () => {
  // Deep queue relative to flow: the first share may be reached, the full clip is not.
  const d = decideHedge(
    bugScenario({
      orphan: { outcome: "YES", tokenId: YES_TOK, qty: 400, avgPrice: 0.485, ageMs: 0 },
      bookMissing: book([{ price: 0.535, size: 300 }], [{ price: 0.545, size: 5000 }]),
      trades: [print(NO_TOK, "SELL", 0.53, 305, 0.5)],
    }),
  );
  assert.ok(d.ev.pFill < 0.5, `full-fill probability should be low, got ${d.ev.pFill}`);
});

// ── T14: purity ─────────────────────────────────────────────────────────────

test("T14 purity: identical frozen input ⇒ identical output", () => {
  const input = bugScenario({
    trades: [print(NO_TOK, "SELL", 0.53, 100, 1), print(YES_TOK, "SELL", 0.47, 40, 20)],
    reward: { poolUsdPerDay: 1200, maxSpread: 0.035, minSize: 10, competingQMin: 25 },
  });
  const a = decideHedge(input);
  const b = decideHedge(input);
  assert.deepStrictEqual(a, b);
});

// ── Complete-set exit: the $4.20 regression ─────────────────────────────────

// The rule that caused the loss: flatten whenever buyPerSet >= 0.999.
const OLD_SET_NEVER_LOSE_MAX = 0.999;
const oldWouldFlatten = (buyPerSet: number) => !(buyPerSet < OLD_SET_NEVER_LOSE_MAX);

test("S1 REGRESSION: a set costing exactly $1.000 is NOT sold into the bid", () => {
  // Live case: BUY NO 200 @ 0.830 + BUY YES 200 @ 0.170 = $1.000/set.
  // Book was YES bid 0.160 / NO bid 0.820 -> sellPerSet 0.980.
  const buyPerSet = 0.83 + 0.17;
  const sellPerSet = 0.16 + 0.82;

  assert.equal(oldWouldFlatten(buyPerSet), true, "old rule must flatten (that was the bug)");

  const d = decideSetExit({ buyPerSet, sellPerSet });
  assert.equal(d.action, "MERGE", `expected MERGE, got ${d.action}`);
  assert.notEqual(d.action, "SELL");

  // Merging pays $1.00/set; dumping paid 0.980 minus 20bps. On 200 sets that is
  // the -$4.20 that was actually realized.
  const dumped = (sellPerSet * (1 - 2 * 0.001) - buyPerSet) * 200;
  const merged = (SET_REDEEM_VALUE - buyPerSet) * 200;
  assert.ok(dumped < -4, `bid-dump should lose >$4, computed ${dumped.toFixed(2)}`);
  assert.equal(merged, 0, "merging a $1.000 set is exactly break-even");
});

test("S2 sets in [0.999, 1.000] were all being dumped — now merged", () => {
  for (const buyPerSet of [0.999, 0.9995, 1.0]) {
    assert.equal(oldWouldFlatten(buyPerSet), true, `old rule flattened ${buyPerSet}`);
    const d = decideSetExit({ buyPerSet, sellPerSet: 0.98 });
    assert.equal(d.action, "MERGE", `${buyPerSet} should merge, got ${d.action}`);
  }
});

test("S3 a set bought ABOVE $1.00 still merges — never dumped", () => {
  // The loss was locked in at purchase. Merge recovers the full $1.00, which
  // beats selling into a 0.96 book.
  const d = decideSetExit({ buyPerSet: 1.02, sellPerSet: 0.96 });
  assert.equal(d.action, "MERGE");
  const mergeLoss = (SET_REDEEM_VALUE - 1.02) * 100;
  const sellLoss = (0.96 * (1 - 0.002) - 1.02) * 100;
  assert.ok(mergeLoss > sellLoss, `merge ${mergeLoss} must beat sell ${sellLoss}`);
});

test("S4 take-profit no longer fires on a flat round trip", () => {
  // Old rule sold when sellPerSet >= buyPerSet — a fee-negative round trip that
  // also forfeited the (1.00 - buyPerSet) resolution payout.
  const buyPerSet = 0.98;
  const d = decideSetExit({ buyPerSet, sellPerSet: 0.98 });
  assert.notEqual(d.action, "SELL", "flat round trip must not sell");
  assert.equal(d.action, "MERGE");
  // Holding/merging is worth +$0.02/set; selling flat nets a small loss.
  assert.ok(SET_REDEEM_VALUE - buyPerSet > 0);
  assert.ok(d.netSell < SET_REDEEM_VALUE);
});

test("S5 SELL only when the book genuinely beats the contract", () => {
  // Combined bids above $1.00 net of both fees = real arbitrage.
  const d = decideSetExit({ buyPerSet: 0.98, sellPerSet: 1.01 });
  assert.equal(d.action, "SELL", `expected SELL, got ${d.action} (net ${d.netSell})`);
  assert.ok(d.netSell > SET_REDEEM_VALUE);

  // Just below the fee-adjusted threshold must NOT sell.
  const d2 = decideSetExit({ buyPerSet: 0.98, sellPerSet: 1.001 });
  assert.equal(d2.action, "MERGE", "1.001 gross is under $1.00 net of 20bps");
});

test("S6 young pairs hold to farm rewards; value is fixed regardless", () => {
  const d = decideSetExit({ buyPerSet: 0.97, sellPerSet: 0.98, holdYet: true });
  assert.equal(d.action, "HOLD");
  // But a genuine arb still wins over holding.
  const d2 = decideSetExit({ buyPerSet: 0.97, sellPerSet: 1.05, holdYet: true });
  assert.equal(d2.action, "SELL");
});

test("S7 buyPerSet never changes which exit is best (it is sunk)", () => {
  const sellPerSet = 0.98;
  const actions = [0.5, 0.9, 0.98, 1.0, 1.5].map(
    (buyPerSet) => decideSetExit({ buyPerSet, sellPerSet }).action,
  );
  assert.deepStrictEqual(
    actions,
    ["MERGE", "MERGE", "MERGE", "MERGE", "MERGE"],
    "cost is sunk — it must not affect the exit choice",
  );
});

// ── Orphan exit: limit-sell instead of market-dump ──────────────────────────

test("O1 the Wellington case: a 4c adverse move rests a limit-sell, not a dump", () => {
  // BUY NO 39 @ 0.320; bid fell to 0.280 (the old 4c stop dumped it for -$1.57).
  const d = decideOrphanExit({
    costBasis: 0.32,
    bestBid: 0.28,
    bestAsk: 0.3,
    tick: 0.01,
    hardStopUsd: 0.1,
    restingSellExists: false,
  });
  assert.equal(d.action, "LIMIT_SELL", `expected LIMIT_SELL, got ${d.action}`);
  assert.ok(d.price >= 0.32 - 1e-9, `limit-sell must be at/above cost, got ${d.price}`);
});

test("O2 an already-resting limit-sell is held, never re-dumped", () => {
  const d = decideOrphanExit({
    costBasis: 0.32,
    bestBid: 0.28,
    bestAsk: 0.3,
    tick: 0.01,
    hardStopUsd: 0.1,
    restingSellExists: true,
  });
  assert.equal(d.action, "HOLD_SELL");
});

test("O3 circuit breaker: a runaway past the hard stop is capped", () => {
  // Bid 0.20 is 0.12 below cost 0.32, past the 0.10 hard stop.
  const d = decideOrphanExit({
    costBasis: 0.32,
    bestBid: 0.2,
    bestAsk: 0.22,
    tick: 0.01,
    hardStopUsd: 0.1,
    restingSellExists: false,
  });
  assert.equal(d.action, "MARKET_FLATTEN");
  assert.equal(d.price, 0.2, "flatten at the bid to cap");
});

test("O4 limit-sell never realizes a loss (property over a grid)", () => {
  for (const cost of [0.2, 0.32, 0.5, 0.7]) {
    for (const bidOff of [-0.09, -0.05, -0.01, 0.02]) {
      const bid = +(cost + bidOff).toFixed(4);
      if (bid <= 0.01 || bid >= 0.99) continue;
      const d = decideOrphanExit({
        costBasis: cost,
        bestBid: bid,
        bestAsk: +(bid + 0.02).toFixed(4),
        tick: 0.01,
        hardStopUsd: 0.1,
        restingSellExists: false,
      });
      if (d.action === "LIMIT_SELL" || d.action === "HOLD_SELL") {
        assert.ok(
          d.price >= cost - 1e-9,
          `limit-sell priced BELOW cost (${d.price} < ${cost}) — would lock a loss`,
        );
      }
    }
  }
});

test("O5 bid comfortably above cost is LOCKED as profit into the bid", () => {
  // Market rallied: bid 0.35 sits a clear margin above cost 0.32. Rather than
  // rest passively at the ask (0.36) and risk the move reverting, take the sure
  // win into the bid now and go flat. (Superseded the old "rest at the ask".)
  const d = decideOrphanExit({
    costBasis: 0.32,
    bestBid: 0.35,
    bestAsk: 0.36,
    tick: 0.01,
    hardStopUsd: 0.1,
    restingSellExists: false,
  });
  assert.equal(d.action, "PROFIT_TAKE");
  assert.equal(d.price, 0.35, "sells into the bid to lock the profit");
});

// ── HARD RULE: never complete a set above $1.00 (user requirement) ──────────

test("hardMaxSetLossPerShare 0 ⇒ set NEVER completes above $1.00", () => {
  // Adverse move: YES filled at 0.485, the NO ask has run to 0.545. With the
  // default gap backstop the hedge would complete at 0.485 + 0.545 = $1.03. The
  // user's hard rule zeroes the backstop, so the ceiling collapses to 1 − avg
  // and the set can never exceed par.
  // The DEFAULT is now the safe one — nobody inherits an over-$1 completion.
  const dflt = decideHedge(bugScenario());
  assert.ok(
    dflt.maxSetCost <= 1.0 + 1e-9,
    `the default must itself be safe, got ${dflt.maxSetCost}`,
  );
  // An explicit opt-in is still required to overpay (and is what the old default did).
  const legacyOptIn = decideHedge(bugScenario(), { hardMaxSetLossPerShare: 0.1 });
  assert.ok(legacyOptIn.maxSetCost > 1.0, "overpaying must now be an explicit choice");

  const d = decideHedge(bugScenario(), { hardMaxSetLossPerShare: 0 });
  assert.ok(d.maxSetCost <= 1.0 + 1e-9, `set cost must stay ≤ $1.00, got ${d.maxSetCost}`);
  assert.ok(d.maxHedgePrice <= 1 - 0.485 + 1e-9, "hedge ceiling capped at 1 − avg");
  // Any completion it DOES choose must keep the set ≤ $1 — otherwise it refuses
  // and the orphan falls to its own exit (never a purchase above par).
  if (d.action === "HEDGE_TAKER" || d.action === "HEDGE_RESTING") {
    assert.ok(d.price! <= 1 - 0.485 + 1e-9, `completion must keep set ≤ $1, got ${d.price}`);
  }
});

// ── PROFIT_TAKE: lock an orphan's gain into the bid (user requirement) ──────

test("PROFIT_TAKE: bid clearly above cost ⇒ sell INTO the bid to lock the win", () => {
  const d = decideOrphanExit({
    costBasis: 0.5, bestBid: 0.53, bestAsk: 0.54, tick: 0.01,
    hardStopUsd: 0.1, restingSellExists: false,
  });
  assert.equal(d.action, "PROFIT_TAKE");
  assert.equal(d.price, 0.53, "sells into the bid, not the ask");
});

test("PROFIT_TAKE overrides an already-resting passive sell (grab it, don't wait)", () => {
  const d = decideOrphanExit({
    costBasis: 0.5, bestBid: 0.53, bestAsk: 0.54, tick: 0.01,
    hardStopUsd: 0.1, restingSellExists: true,
  });
  assert.equal(d.action, "PROFIT_TAKE");
});

test("a profit smaller than the buffer stays a passive LIMIT_SELL (no churn)", () => {
  const d = decideOrphanExit({
    costBasis: 0.5, bestBid: 0.502, bestAsk: 0.54, tick: 0.01,
    hardStopUsd: 0.1, restingSellExists: false, profitTakeBufferUsd: 0.005,
  });
  assert.equal(d.action, "LIMIT_SELL");
});

test("below cost NEVER profit-takes (rest at cost, or flatten on a runaway)", () => {
  const rest = decideOrphanExit({
    costBasis: 0.5, bestBid: 0.48, bestAsk: 0.49, tick: 0.01,
    hardStopUsd: 0.1, restingSellExists: false,
  });
  assert.notEqual(rest.action, "PROFIT_TAKE");
  const runaway = decideOrphanExit({
    costBasis: 0.5, bestBid: 0.38, bestAsk: 0.39, tick: 0.01,
    hardStopUsd: 0.1, restingSellExists: false,
  });
  assert.equal(runaway.action, "MARKET_FLATTEN");
});

// ── Orphan bounded-risk controls (requirement #5) ───────────────────────────

const baseOrphan = {
  costBasis: 0.5, bestBid: 0.49, bestAsk: 0.51, tick: 0.01,
  hardStopUsd: 0.1, restingSellExists: false,
};

test("RISK: without controls a small drawdown just rests at cost (unchanged)", () => {
  const d = decideOrphanExit(baseOrphan);
  assert.equal(d.action, "LIMIT_SELL");
});

test("RISK max-hold: past the age budget it stops waiting and exits", () => {
  const d = decideOrphanExit({
    ...baseOrphan,
    risk: { ageMs: 61 * 60_000, maxHoldMs: 60 * 60_000 },
  });
  assert.equal(d.action, "MARKET_FLATTEN");
  assert.match(d.reason, /max/i);
  // Inside the budget it keeps waiting.
  const still = decideOrphanExit({
    ...baseOrphan,
    risk: { ageMs: 10 * 60_000, maxHoldMs: 60 * 60_000 },
  });
  assert.equal(still.action, "LIMIT_SELL");
});

test("RISK dollar cap: size-blind per-share stop is backstopped by $ budget", () => {
  // 1c/share under water — nowhere near the 10c per-share stop — but on 1200
  // shares that is $12, past a $10 per-event budget.
  const d = decideOrphanExit({
    ...baseOrphan,
    risk: { qty: 1200, maxUnrealizedLossUsd: 10 },
  });
  assert.equal(d.action, "MARKET_FLATTEN");
  assert.match(d.reason, /budget/i);
  // Same drawdown, small position ⇒ still just waits.
  const small = decideOrphanExit({
    ...baseOrphan,
    risk: { qty: 100, maxUnrealizedLossUsd: 10 },
  });
  assert.equal(small.action, "LIMIT_SELL");
});

test("RISK resolution proximity: a lone leg never rides into settlement", () => {
  const d = decideOrphanExit({
    ...baseOrphan,
    risk: { msToResolution: 4 * 60_000, resolutionExitMs: 10 * 60_000 },
  });
  assert.equal(d.action, "MARKET_FLATTEN");
  assert.match(d.reason, /resolution/i);
});

test("RISK volatility tightens the stop (exits sooner in a fast book)", () => {
  // Bid 0.44 = 6c under cost: inside the 10c stop normally, but at/above the
  // reference sigma the stop halves to 5c and the exit trips.
  const calm = decideOrphanExit({ ...baseOrphan, bestBid: 0.44, bestAsk: 0.46 });
  assert.equal(calm.action, "LIMIT_SELL", "calm book keeps the wide stop");

  const fast = decideOrphanExit({
    ...baseOrphan, bestBid: 0.44, bestAsk: 0.46,
    risk: { sigma: 0.02, volRefSigma: 0.01, volTightenMax: 0.5 },
  });
  assert.equal(fast.action, "MARKET_FLATTEN");
  assert.match(fast.reason, /vol/i);
});

test("RISK: a WIN still profit-takes even when a forced-exit rule also fires", () => {
  const d = decideOrphanExit({
    ...baseOrphan,
    bestBid: 0.53, // clearly above cost
    risk: { ageMs: 99 * 60_000, maxHoldMs: 60 * 60_000, qty: 1200, maxUnrealizedLossUsd: 10 },
  });
  assert.equal(d.action, "PROFIT_TAKE", "profit is booked as a win, not a flatten");
});

// ── EV-based hold duration (replaces the fixed 30-minute timer) ─────────────

test("HOLD-EV: a completed set earns nothing ⇒ merge, free the capital", () => {
  const d = shouldHoldSet({
    rewardUsdPerDay: 0, // marginal reward of holding a completed set
    capitalUsd: 200,
    capitalCostPerDay: 0.05 / 365,
  });
  assert.equal(d.hold, false);
  assert.match(d.reason, /free the capital/i);
  assert.ok(d.carryUsdPerDay > 0, "locked capital must carry a positive cost");
});

test("HOLD-EV: holds only when earnings genuinely beat the carry", () => {
  const carry = 200 * (0.05 / 365); // ≈ $0.027/day
  const beats = shouldHoldSet({
    rewardUsdPerDay: carry * 10,
    capitalUsd: 200,
    capitalCostPerDay: 0.05 / 365,
  });
  assert.equal(beats.hold, true);

  const ties = shouldHoldSet({
    rewardUsdPerDay: carry, // exactly equal is NOT enough
    capitalUsd: 200,
    capitalCostPerDay: 0.05 / 365,
  });
  assert.equal(ties.hold, false);
});

test("HOLD-EV: the margin knob raises the bar", () => {
  const d = shouldHoldSet({
    rewardUsdPerDay: 1,
    capitalUsd: 200,
    capitalCostPerDay: 0.05 / 365,
    marginUsdPerDay: 5, // demand a big edge
  });
  assert.equal(d.hold, false);
});

test("HOLD-EV: zero locked capital cannot justify merging on carry alone", () => {
  const d = shouldHoldSet({
    rewardUsdPerDay: 0.01,
    capitalUsd: 0,
    capitalCostPerDay: 0.05 / 365,
  });
  assert.equal(d.hold, true, "no carry to beat ⇒ any positive earning holds");
});

// ── minSetProfitPerShare: completions must still make money ─────────────────

test("minSetProfitPerShare 0.02 ⇒ set may only complete at ≤ $0.98", () => {
  // Same adverse scenario as T1 (YES filled 0.485, NO ask run to 0.545).
  const breakEven = decideHedge(bugScenario(), { hardMaxSetLossPerShare: 0 });
  assert.ok(
    Math.abs(breakEven.maxSetCost - 1.0) < 1e-9,
    `break-even config caps at $1.00, got ${breakEven.maxSetCost}`,
  );

  const profitable = decideHedge(bugScenario(), {
    hardMaxSetLossPerShare: 0,
    minSetProfitPerShare: 0.02,
  });
  assert.ok(
    profitable.maxSetCost <= 0.98 + 1e-9,
    `must require 2c of profit, got maxSetCost ${profitable.maxSetCost}`,
  );
  // Any completion it takes must respect the tighter ceiling.
  if (profitable.action === "HEDGE_TAKER" || profitable.action === "HEDGE_RESTING") {
    assert.ok(profitable.price! <= profitable.maxHedgePrice + 1e-9);
  }
});

// ── minProfitPerShare: the resting maker exit floors ABOVE cost ─────────────

test("maker exit rests at cost + margin when minProfitPerShare is set", () => {
  // Ask (0.51) sits below cost+margin (0.50+0.02=0.52) ⇒ the floor wins: the
  // exit must not rest where a fill would be a break-even round trip.
  const d = decideOrphanExit({
    costBasis: 0.5, bestBid: 0.49, bestAsk: 0.51, tick: 0.01,
    hardStopUsd: 0.1, restingSellExists: false, minProfitPerShare: 0.02,
  });
  assert.equal(d.action, "LIMIT_SELL");
  assert.ok(d.price >= 0.52 - 1e-9, `exit must rest at ≥ cost+margin, got ${d.price}`);
});

test("minProfitPerShare defaults to 0 — historical rest-at-cost behaviour intact", () => {
  const d = decideOrphanExit({
    costBasis: 0.5, bestBid: 0.48, bestAsk: 0.49, tick: 0.01,
    hardStopUsd: 0.1, restingSellExists: false,
  });
  assert.equal(d.action, "LIMIT_SELL");
  assert.ok(Math.abs(d.price - 0.5) < 1e-9, `default floor is cost, got ${d.price}`);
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
