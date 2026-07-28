// Standalone runner — `npx tsx src/lib/__tests__/market-toxicity.test.ts`
// (bun is not installed here). Pins the toxicity classifier against the REAL
// market names that produced the 7-day losses, plus the dial values per tier.
import { strict as assert } from "node:assert";
import {
  classifyMarketToxicity,
  TOXICITY_TIERS,
  type ToxicityTier,
} from "../market-toxicity";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

const tierOf = (name: string): ToxicityTier => classifyMarketToxicity(name).tier;

// ── Red: the markets that actually bled (from the live loss review) ─────────

test("hourly WTI Up/Down → red", () => {
  assert.equal(tierOf("WTI Crude Oil (WTI) Up or Down on July 22?"), "red");
});

test("esports Dota head-to-head → red", () => {
  assert.equal(tierOf("Dota 2: BetBoom Team vs Vici Gaming - Game 1"), "red");
});

test("LoL game-winner → red", () => {
  assert.equal(tierOf("LoL: Gen.G vs Dplus KIA - Game 1 Winner"), "red");
});

test("Counter-Strike map → red", () => {
  assert.equal(tierOf("Counter-Strike: NIP vs Heroic (BO3) - Stakes Map 2"), "red");
});

test("bare 'X vs Y' head-to-head → red", () => {
  assert.equal(tierOf("Lakers vs Celtics"), "red");
});

// ── Red: the blind spots that bled at GREEN size (now caught) ───────────────

test("Israel x Iran ceasefire → red (was green, bled −$32)", () => {
  // Caught two ways: the "X x Y" head-to-head naming AND the geopolitical rule.
  assert.equal(tierOf("Israel x Iran ceasefire continues through July 31?"), "red");
});

test("Tour de France margin of victory → red (was green, bled −$8.4)", () => {
  assert.equal(tierOf("Will the margin of victory at the end of the 2026 Tour De France be >7 minutes?"), "red");
});

test("SPX Opens Up or Down → red", () => {
  assert.equal(tierOf("S&P 500 (SPX) Opens Up or Down on July 22?"), "red");
});

test("generic war/conflict news → red", () => {
  assert.equal(tierOf("Will there be a ceasefire in Gaza by August?"), "red");
});

// ── Red: the 48h-review blind spots (live events + broader geopolitical) ─────

test("live speech word-count → red (was green, bled −$60 on a 243 clip)", () => {
  assert.equal(tierOf('Will Trump say "USMCA" or "NAFTA" during Michigan speech?'), "red");
});

test("'say X 5+ times during speech' → red (was green, bled −$24)", () => {
  assert.equal(tierOf('Will Trump say "Trump" 5+ times during Michigan speech?'), "red");
});

test("'say X during [show]' live outcome → red (was green, bled −$11)", () => {
  assert.equal(tierOf('Will anyone say "Marriage" during House of the Dragon S3E1?'), "red");
});

test("Khamenei post-count → red (was green)", () => {
  assert.equal(tierOf("Will Khamenei post 0-4 posts from July 24 to August 4, 2026?"), "red");
});

test("Israel airspace → red (was green, bled −$9 on a 150 clip)", () => {
  assert.equal(tierOf("Will Israel close its airspace by August 15?"), "red");
});

test("US-Iran negotiation → red (was green, bled −$9 on a 300 clip)", () => {
  assert.equal(tierOf("US-Iran 60 day negotiation period extended?"), "red");
});

// ── Yellow: entertainment / scheduled-event outcomes ────────────────────────

test("box office → yellow (was green, bled −$8)", () => {
  assert.equal(tierOf('Will "Minions & Monsters" win the 4th weekend box office?'), "yellow");
});

test("streaming view-count → yellow (was green, bled −$9)", () => {
  assert.equal(tierOf("Will MrBeast's next video get less than 40 million views?"), "yellow");
});

// ── The batch that bled DESPITE containing political words / new types ──────

test("'say President 50+ times during briefing' → red, NOT green (bled −$12.6)", () => {
  // Contains "President" but is a live word-count market: the live-event rules
  // must beat the politics green override.
  assert.equal(tierOf('Will Leavitt say "President" 50+ times during the next White House Press Briefing?'), "red");
});

test("weather / temperature → red (bled −$16 on a 188 clip)", () => {
  assert.equal(tierOf("Will the highest temperature in Shanghai be 34°C on July 28?"), "red");
});

test("by-election turnout threshold → red, NOT green (bled −$2.5)", () => {
  assert.equal(tierOf("Will the number of votes cast in the 2026 Clacton by-election be between 40,000-50,000?"), "red");
});

test("fight / bout announcement → red", () => {
  assert.equal(tierOf("Will Magomed Ankalaev fight Carlos Ulberg next?"), "red");
});

test("'say X during cabinet meeting' → red", () => {
  assert.equal(tierOf('Will Trump say "Putin" during cabinet meeting?'), "red");
});

// ── Yellow: player news / props, daily crypto ──────────────────────────────

test("player-news 'Will LeBron play' → yellow", () => {
  // No "vs"/esports/hourly token, so the player-news rule owns it.
  assert.equal(tierOf("Will LeBron James play for the Golden State Warriors?"), "yellow");
});

test("daily crypto direction → yellow", () => {
  assert.equal(tierOf("Will Bitcoin reach $100k this week?"), "yellow");
});

// ── Green: calm / long-horizon, and the politics override ───────────────────

test("politics is green even with 'vs'", () => {
  assert.equal(tierOf("Trump vs Biden 2024 presidential election"), "green");
});

test("'Will X win' award question → yellow (it bled in the real data)", () => {
  // Rodri Golden Ball was a −$70×3 loser, so cautious (yellow) is correct.
  assert.equal(tierOf("Will Rodri win the Golden Ball at the 2026 awards?"), "yellow");
});

test("a truly calm dated question → green", () => {
  assert.equal(tierOf("US recession before 2027?"), "green");
});

test("unknown market defaults to YELLOW (safety-first, was green)", () => {
  // Structural fix: an unrecognised market type is cautious (half size, deeper),
  // not maximally exposed at the full green clip.
  assert.equal(tierOf("Some brand-new market with no known pattern"), "yellow");
});

// ── Dial values ────────────────────────────────────────────────────────────

test("deeper tiers rest deeper and size smaller", () => {
  assert.ok(TOXICITY_TIERS.red.bandTargetFrac > TOXICITY_TIERS.yellow.bandTargetFrac);
  assert.ok(TOXICITY_TIERS.yellow.bandTargetFrac > TOXICITY_TIERS.green.bandTargetFrac);
  assert.ok(TOXICITY_TIERS.red.sizeMult < TOXICITY_TIERS.yellow.sizeMult);
  assert.ok(TOXICITY_TIERS.yellow.sizeMult < TOXICITY_TIERS.green.sizeMult);
  assert.equal(TOXICITY_TIERS.green.sizeMult, 1.0);
});

test("profile carries matching frac + size + a reason", () => {
  const p = classifyMarketToxicity("Dota 2: Team A vs Team B");
  assert.equal(p.tier, "red");
  assert.equal(p.bandTargetFrac, TOXICITY_TIERS.red.bandTargetFrac);
  assert.equal(p.sizeMult, TOXICITY_TIERS.red.sizeMult);
  assert.ok(p.reason.length > 0);
});

test("slug is also considered when name misses", () => {
  assert.equal(classifyMarketToxicity("Match 5", "dota-2-betboom-vs-vici").tier, "red");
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
