// Market toxicity tiers — quote DEEPER and SMALLER where fills are dangerous.
//
// WHY
// ---
// The 7-day loss review showed the bleeding is concentrated in a few market
// KINDS: live esports/sports head-to-heads (Dota/LoL/CS, "X vs Y"), fast player
// news ("will LeBron play"), and hourly "Up or Down" crypto. These are
// event-driven: informed traders react to news/score before a maker can, so a
// resting quote is picked off. Calm, long-horizon markets (politics, dated
// questions) bleed far less.
//
// THE LEVER (not a new mechanism)
// -------------------------------
// dn-strategy already rests each leg `bandTargetFrac × maxSpread` below its mid.
// Resting DEEPER (higher frac) means: (1) more cushion before a one-sided fill
// can no longer complete under $1, and (2) fewer fills at all — but LESS reward
// (score decays ~ (1−frac)²). So depth is a per-market safety/greed dial, and it
// should not be one number for every market. Here we pick that dial, plus a size
// multiplier, from a market's toxicity.
//
// HONEST SCOPE
// ------------
// Depth cushions SMALL adverse moves and thins fill frequency; it does NOT save
// you from a hard TREND (a filled leg that craters). Size and simply-not-quoting
// do that — hence the size multiplier and the fact that a red tier's near-zero
// reward usually trips the survival/EV gate into skipping entirely.
//
// Phase 1 (this file) classifies by NAME/SLUG pattern — a starting guess. Phase 2
// replaces it with MEASURED toxicity from fill_markouts (see markout.ts): the
// same tier output, but earned from data instead of regex.
//
// Pure: no I/O. Fully unit-tested.

export type ToxicityTier = "green" | "yellow" | "red";

export type ToxicityProfile = {
  tier: ToxicityTier;
  /** Fraction of the reward band to rest below mid. Higher = deeper = safer. */
  bandTargetFrac: number;
  /** Multiplier on the pair notional. Lower = smaller = one bad fill hurts less. */
  sizeMult: number;
  /** Human-readable why, for the log line. */
  reason: string;
};

/** The dial values per tier. Tunable in one place; later these can come from
 *  measured markout rather than being fixed. */
export const TOXICITY_TIERS: Record<ToxicityTier, { bandTargetFrac: number; sizeMult: number }> = {
  // Green (calm, low-toxicity) quotes closer to mid (0.40 → 0.25) to invite MORE
  // fills and earn MORE reward (score rises ~0.36 → 0.56) — deliberately, on the
  // safest tier only. This does NOT raise the loss ceiling: entry sum ≤0.995 still
  // means a completed set profits, an orphan still rests at ≥cost (PROFIT_TAKE on
  // a favourable move), per-fill loss is still capped ($15) and daily at $500.
  // Yellow/Red stay DEEP — toxicity is concentrated there, so they must not fill.
  green: { bandTargetFrac: 0.25, sizeMult: 1.0 },
  yellow: { bandTargetFrac: 0.6, sizeMult: 0.5 },
  red: { bandTargetFrac: 0.75, sizeMult: 0.15 },
};

// Ordered rules — FIRST match wins. Politics is checked before the head-to-head
// "vs" rule so a long-horizon "Trump vs Biden" is not mistaken for a live match.
type Rule = { tier: ToxicityTier; test: RegExp; reason: string };
const RULES: Rule[] = [
  // Green override: slow, long-horizon questions even if they contain "vs"/"x"
  // (a "Trump vs Biden" election is not a live match). Checked FIRST.
  { tier: "green", test: /\b(election|president|senate|governor|nominee|nomination|congress|parliament|prime minister|referendum|recession|gdp|inflation|fed|rate cut|approval rating)\b/i, reason: "politics / macro / long-horizon" },

  // Red: hourly / very-short "up or down" style markets.
  { tier: "red", test: /\bup or down\b|\bnext hour\b|\bhourly\b|\bin the next \d+ ?(min|hour)|\bopens? (up|down)\b/i, reason: "hourly up/down (event-driven, fast)" },

  // Red: named esports titles — live, fast, informed flow.
  { tier: "red", test: /\b(dota|lol|league of legends|counter-?strike|cs ?2|cs:?go|valorant|overwatch|rocket league|starcraft|mobile legends)\b/i, reason: "live esports" },

  // Red: head-to-head markets — "X vs Y", "X x Y" (Polymarket matchup naming,
  // e.g. "Israel x Iran"), "- Game/Map/Set/Round N".
  { tier: "red", test: /\bvs\.?\b|\b[A-Za-z]{2,} x [A-Za-z]{2,}\b|\bgame \d+\b|\b(map|set|round) \d+\b/i, reason: "head-to-head / live match" },

  // Red: fast-moving geopolitical / conflict news — headlines move price faster
  // than a maker can react (this is what bled on "Israel x Iran ceasefire").
  { tier: "red", test: /\bceasefire\b|\bwar\b|\bstrike\b|airstrike|\battack\b|\binvasion\b|\binvade\b|\bmissile\b|\bnuclear\b|\bsanction|\bconflict\b|\bhostage|\btroops\b|\bmilitary\b|\btariff/i, reason: "geopolitical / conflict news" },

  // Red: live sports events / outcomes (fast resolution, informed flow).
  { tier: "red", test: /\btour de france\b|\bgrand prix\b|\bmargin of victory\b|\bworld cup\b|\bsuper bowl\b|\bplayoff|\b(nba|nfl|ufc|nhl|mlb|epl)\b|\bmatch\b|\bgrand slam\b/i, reason: "live sports event / outcome" },

  // Yellow: player news / props — react to lineups & in-game events.
  { tier: "yellow", test: /\bwill .+\b(play|start|score|win|reach|hit|record)\b/i, reason: "player news / prop" },

  // Yellow: daily (not hourly) crypto/commodity direction & thresholds.
  { tier: "yellow", test: /\b(bitcoin|btc|ethereum|eth|solana|sol|crypto|crude oil|wti|gold|oil)\b.*\b(up|down|above|below|reach|hit)\b/i, reason: "daily crypto/commodity direction" },
];

/**
 * Classify a market's toxicity from its name/slug. Unknown → green (calm)
 * DELIBERATELY: an unrecognised market is treated as safe-but-normal, not
 * force-skipped — coverage first, and the reward/survival gates still protect us.
 */
export function classifyMarketToxicity(name?: string | null, slug?: string | null): ToxicityProfile {
  const hay = `${name ?? ""} ${slug ?? ""}`;
  for (const r of RULES) {
    if (r.test.test(hay)) {
      return { tier: r.tier, ...TOXICITY_TIERS[r.tier], reason: r.reason };
    }
  }
  return { tier: "green", ...TOXICITY_TIERS.green, reason: "no toxic pattern matched" };
}
