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
  // Green (calm, low-toxicity). REVERTED 0.25 → 0.40 after the 48h review: the
  // loop completed only 5 sets and 11 flat/win exits against 64 CUT-LOSSES
  // (−$251). For a reward farmer a fill is the failure mode — rewards come from
  // RESTING, not trading — and quoting at 0.25 (close to mid) simply invited the
  // toxic fills that were then cut at a loss. 0.40 rests deeper: fewer fills, a
  // wider cushion before an orphan can no longer complete under $1, at the cost
  // of a modestly lower per-minute reward score (still eligible, still inside the
  // band). Yellow/Red stay DEEPER — toxicity is concentrated there.
  green: { bandTargetFrac: 0.4, sizeMult: 1.0 },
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

  // Red: LIVE word-count / speech / broadcast markets — the SINGLE biggest miss
  // in the 48h loss review. "Will Trump say 'USMCA' during [speech]" (−$60 on a
  // 243-share clip) and "say 'Trump' 5+ times during [speech]" (−$24) were
  // classified GREEN and quoted full-size close to mid. They resolve in REAL
  // TIME as a person talks — price jumps every sentence — so a resting quote is
  // pure adverse selection. Three shapes: an explicit count ("N times/posts"),
  // an action tied to a live event ("say/mention/wear ... during"), and any
  // "during (the) ... speech/debate/broadcast/ceremony".
  { tier: "red", test: /\b(say|says|said|mention|mentions|tweet|tweets|post|posts|wear|wears)\b[^?]*\b\d+\+?\s*(times|posts|tweets|words)\b/i, reason: "live word-count market" },
  { tier: "red", test: /\b(say|says|said|mention|mentions|wear|wears)\b[^?]*\bduring\b/i, reason: "live in-event outcome" },
  { tier: "red", test: /\bduring (the )?[^?]*\b(speech|debate|address|rally|remarks|briefing|press conference|presser|hearing|interview|state of the union|inauguration|broadcast|episode|livestream|stream|halftime|oscars?|grammys?|emmys?|ceremony)\b/i, reason: "live speech / broadcast" },

  // Red: hourly / very-short "up or down" style markets.
  { tier: "red", test: /\bup or down\b|\bnext hour\b|\bhourly\b|\bin the next \d+ ?(min|hour)|\bopens? (up|down)\b/i, reason: "hourly up/down (event-driven, fast)" },

  // Red: named esports titles — live, fast, informed flow.
  { tier: "red", test: /\b(dota|lol|league of legends|counter-?strike|cs ?2|cs:?go|valorant|overwatch|rocket league|starcraft|mobile legends)\b/i, reason: "live esports" },

  // Red: head-to-head markets — "X vs Y", "X x Y" (Polymarket matchup naming,
  // e.g. "Israel x Iran"), "- Game/Map/Set/Round N".
  { tier: "red", test: /\bvs\.?\b|\b[A-Za-z]{2,} x [A-Za-z]{2,}\b|\bgame \d+\b|\b(map|set|round) \d+\b/i, reason: "head-to-head / live match" },

  // Red: fast-moving geopolitical / conflict news — headlines move price faster
  // than a maker can react (this is what bled on "Israel x Iran ceasefire").
  // Expanded after the 48h review: "Israel closes airspace" (−$9, 150 clip) and
  // "US-Iran negotiation extended" (−$9, 300 clip) fell through to GREEN because
  // the old regex only knew the war-verbs. Country/leader names and the softer
  // conflict vocabulary (airspace, blockade, negotiation, drone, escalation) are
  // headline-driven all the same, so they belong here.
  { tier: "red", test: /\bceasefire\b|\bwar\b|\bstrike\b|airstrike|\battack\b|\binvasion\b|\binvade\b|\bmissile\b|\bnuclear\b|\bsanction|\bconflict\b|\bhostage|\btroops\b|\bmilitary\b|\btariff|\bairspace\b|\bblockade\b|\bnegotiation|\bdrone\b|\bretaliat|\bescalat|\bkhamenei\b|\bnetanyahu\b|\bputin\b|\bzelensky\b|\bhamas\b|\bhezbollah\b|\bidf\b|\biran\b|\bisrael\b|\bgaza\b|\bukraine\b|\brussia\b/i, reason: "geopolitical / conflict news" },

  // Yellow: entertainment / scheduled-event outcomes — box office, streaming
  // view counts, medal tables. They resolve on a known date but lurch on a
  // trailer, an early estimate or a result leak, so a resting quote gets picked
  // off. "MrBeast video < 40M views" (−$9) and "Minions box office" (−$8) both
  // bled at GREEN size here.
  { tier: "yellow", test: /\bbox office\b|\bopening weekend\b|\bweekend (gross|box)\b|\bviews\b|\bmedal\b/i, reason: "entertainment / scheduled-event outcome" },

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
