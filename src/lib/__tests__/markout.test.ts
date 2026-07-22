// Standalone runner — `bun run src/lib/__tests__/markout.test.ts`.
// Pins the PURE markout arithmetic: the sign convention (negative = picked off),
// horizon due-ness, and the toxicity summary. The I/O layer (markout.server.ts)
// is a thin, error-swallowing wrapper and is not exercised here.
import { strict as assert } from "node:assert";
import {
  signedMarkout,
  dueHorizons,
  allSampled,
  summarizeMarkouts,
  MARKOUT_HORIZONS_SEC,
} from "../markout";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

// ── signedMarkout: the sign convention is the whole point ───────────────────

test("BUY that drops after the fill is ADVERSE (negative)", () => {
  const m = signedMarkout({ side: "BUY", midAtFill: 0.5, midNow: 0.47 });
  assert.ok(m < 0, `picked-off buy must be negative, got ${m}`);
  assert.equal(+m.toFixed(4), -0.03);
});

test("BUY that rises after the fill is FAVOURABLE (positive)", () => {
  const m = signedMarkout({ side: "BUY", midAtFill: 0.5, midNow: 0.54 });
  assert.equal(+m.toFixed(4), 0.04);
});

test("SELL sign is flipped: a rising mid after we sell is ADVERSE", () => {
  const m = signedMarkout({ side: "SELL", midAtFill: 0.5, midNow: 0.55 });
  assert.ok(m < 0, `selling too low must be negative, got ${m}`);
  assert.equal(+m.toFixed(4), -0.05);
});

test("SELL into a falling mid is FAVOURABLE", () => {
  const m = signedMarkout({ side: "SELL", midAtFill: 0.5, midNow: 0.44 });
  assert.equal(+m.toFixed(4), 0.06);
});

test("no move ⇒ zero markout for both sides", () => {
  assert.equal(signedMarkout({ side: "BUY", midAtFill: 0.5, midNow: 0.5 }), 0);
  assert.equal(signedMarkout({ side: "SELL", midAtFill: 0.5, midNow: 0.5 }), -0);
});

// ── dueHorizons / allSampled ────────────────────────────────────────────────

test("nothing is due before the first horizon elapses", () => {
  assert.deepEqual(dueHorizons(MARKOUT_HORIZONS_SEC[0] - 1, [false, false, false]), []);
});

test("only elapsed, unsampled horizons are due", () => {
  // Past h2 but not h3, with h1 already sampled ⇒ only index 1 is due.
  const age = MARKOUT_HORIZONS_SEC[1] + 1;
  assert.deepEqual(dueHorizons(age, [true, false, false]), [1]);
});

test("past the last horizon, every unsampled index is due", () => {
  const age = MARKOUT_HORIZONS_SEC[MARKOUT_HORIZONS_SEC.length - 1] + 1;
  assert.deepEqual(dueHorizons(age, [false, false, false]), [0, 1, 2]);
});

test("a sampled horizon is never due again", () => {
  const age = MARKOUT_HORIZONS_SEC[MARKOUT_HORIZONS_SEC.length - 1] + 1;
  assert.deepEqual(dueHorizons(age, [true, true, false]), [2]);
});

test("allSampled true only when every horizon is recorded", () => {
  assert.equal(allSampled([true, true, true]), true);
  assert.equal(allSampled([true, false, true]), false);
  assert.equal(allSampled([true, true]), false); // too short
});

// ── summarizeMarkouts: the toxicity readout ─────────────────────────────────

test("empty input is a clean zero, not a divide-by-zero", () => {
  assert.deepEqual(summarizeMarkouts([]), {
    n: 0, meanMarkout: 0, toxicRate: 0, meanAdverse: 0,
  });
});

test("mean, toxic rate and mean-adverse are computed correctly", () => {
  // Two adverse (−0.03, −0.02), one neutral (0.001, inside threshold), one good (+0.04).
  const s = summarizeMarkouts([
    { markout: -0.03 },
    { markout: -0.02 },
    { markout: 0.001 },
    { markout: 0.04 },
  ]);
  assert.equal(s.n, 4);
  assert.equal(s.meanMarkout, +((-0.03 - 0.02 + 0.001 + 0.04) / 4).toFixed(6));
  assert.equal(s.toxicRate, 0.5); // 2 of 4 below −0.005
  assert.equal(s.meanAdverse, +((-0.03 - 0.02) / 2).toFixed(6));
});

test("a fully non-toxic set reports zero toxic rate and zero mean-adverse", () => {
  const s = summarizeMarkouts([{ markout: 0.01 }, { markout: 0.02 }]);
  assert.equal(s.toxicRate, 0);
  assert.equal(s.meanAdverse, 0);
  assert.ok(s.meanMarkout > 0);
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
