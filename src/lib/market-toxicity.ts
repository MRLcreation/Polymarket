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
  // Fracs pushed DEEPER (green 0.4→0.6, yellow 0.6→0.75, red 0.75→0.85) under the
  // "never lose" mandate: rest near the FAR edge of the reward band so a fill
  // needs a large move, not a small one. Still reward-eligible (inside the band),
  // just a lower per-minute score — the accepted trade for near-zero fills.
  // Fracs pulled CLOSER to mid (green 0.6→0.3, yellow 0.75→0.4) to earn MORE
  // reward: the score S = ((v−s)/v)² collapses quadratically with distance, so
  // resting near the band edge earned only ~6-16% of the max score. Closer
  // quoting ~3× the score. Safe under this bot's design: a fill still completes
  // ≤ $0.98 (hedge-sizing) or is synthetically completed past the grace window.
  green: { bandTargetFrac: 0.3, sizeMult: 1.0 },
  yellow: { bandTargetFrac: 0.4, sizeMult: 0.5 },
  red: { bandTargetFrac: 0.85, sizeMult: 0.15 },
};

// Ordered rules — FIRST match wins. ORDERING IS LOAD-BEARING: the LIVE-EVENT red
// rules run BEFORE the politics/macro green override, because a market name can
// contain a political word yet BE a live event. "Will Leavitt say 'President' 50+
// times during the Press Briefing" contains "President" and used to short-circuit
// to GREEN full-size — it then bled −$12.6. The word "President" there is the
// thing being counted in real time, not a long-horizon political question, so the
// live-event tests must win first. Only genuinely slow political markets ("Trump
// vs Biden election") reach the green override below.
type Rule = { tier: ToxicityTier; test: RegExp; reason: string };
const RULES: Rule[] = [
  // ── LIVE-EVENT reds (checked FIRST, before the politics green override) ─────
  // Word-count / speech / broadcast markets resolve in REAL TIME as a person
  // talks — price jumps every sentence — so a resting quote is pure adverse
  // selection. Three shapes: an explicit count ("N times/posts"), an action tied
  // to a live event ("say/mention/wear ... during"), and "during ... speech".
  { tier: "red", test: /\b(say|says|said|mention|mentions|tweet|tweets|post|posts|wear|wears)\b[^?]*\b\d+\+?\s*(times|posts|tweets|words)\b/i, reason: "live word-count market" },
  { tier: "red", test: /\b(say|says|said|mention|mentions|wear|wears)\b[^?]*\bduring\b/i, reason: "live in-event outcome" },
  { tier: "red", test: /\bduring (the )?[^?]*\b(speech|debate|address|rally|remarks|briefing|press conference|presser|hearing|interview|state of the union|inauguration|broadcast|episode|livestream|stream|halftime|oscars?|grammys?|emmys?|ceremony|cabinet meeting|tribute)\b/i, reason: "live speech / broadcast" },

  // Red: hourly / very-short "up or down" style markets (also before politics —
  // "S&P up or down" is not macro just because it names an index).
  { tier: "red", test: /\bup or down\b|\bnext hour\b|\bhourly\b|\bin the next \d+ ?(min|hour)|\bopens? (up|down)\b/i, reason: "hourly up/down (event-driven, fast)" },

  // Red: turnout / vote-count THRESHOLD markets. These contain "election" but are
  // NOT long-horizon — they resolve on the day on a headline turnout number, so
  // they must beat the politics green override. "Clacton by-election votes
  // 40000-50000" bled −$2.5 at GREEN size.
  { tier: "red", test: /\bby-?election\b|\bvotes? cast\b|\bturnout\b|\bvote (count|share|margin)\b/i, reason: "turnout / vote-count threshold" },

  // ── Green override: slow, long-horizon politics/macro (only AFTER the live
  //    rules above, so a live event that merely names a politician stays red). ──
  { tier: "green", test: /\b(election|president|senate|governor|nominee|nomination|congress|parliament|prime minister|referendum|recession|gdp|inflation|fed|rate cut|approval rating)\b/i, reason: "politics / macro / long-horizon" },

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

  // Red: WEATHER markets — a resting quote is picked off the instant a forecast
  // or observation updates. "Highest temperature in Shanghai be 34°C" bled −$16
  // on a 188-share GREEN clip — the single biggest loss in this batch.
  { tier: "red", test: /\btemperature\b|\bdegrees?\b|\b\d{1,3}\s*°\s*[cf]\b|\brainfall\b|\bsnowfall\b|\bhottest\b|\bcoldest\b|\bweather\b|\bprecipitation\b/i, reason: "weather (forecast-driven, fast)" },

  // Red: live sports events / outcomes + fight/bout announcements (fast
  // resolution, informed flow). "Ankalaev fight Ulberg next" bled at GREEN size.
  { tier: "red", test: /\btour de france\b|\bgrand prix\b|\bmargin of victory\b|\bworld cup\b|\bsuper bowl\b|\bplayoff|\b(nba|nfl|ufc|nhl|mlb|epl)\b|\bmatch\b|\bgrand slam\b|\bfight\b|\bbout\b|\bboxing\b|\bknockout\b|\bsoloq\b|\belo\b/i, reason: "live sports / fight" },

  // Yellow: player news / props — react to lineups & in-game events.
  { tier: "yellow", test: /\bwill .+\b(play|start|score|win|reach|hit|record)\b/i, reason: "player news / prop" },

  // Yellow: daily (not hourly) crypto/commodity direction & thresholds.
  { tier: "yellow", test: /\b(bitcoin|btc|ethereum|eth|solana|sol|crypto|crude oil|wti|gold|oil)\b.*\b(up|down|above|below|reach|hit)\b/i, reason: "daily crypto/commodity direction" },
];

/**
 * Classify a market's toxicity from its name/slug.
 *
 * Unknown → YELLOW (was green). SAFETY-FIRST DEFAULT — this is the structural fix
 * for the recurring bleed. Every loss batch had the same shape: a market TYPE the
 * regex did not yet know (weather, by-election turnout, AI-lab leaderboards, price
 * "hit $X" targets, …) fell through to GREEN and was quoted at the full 300-share
 * clip, then got picked off. Whack-a-mole on patterns never ends. Flipping the
 * default means an UNRECOGNISED market is treated as cautious (half size, quoted
 * deeper) instead of maximally exposed. Only markets we can POSITIVELY identify as
 * calm/long-horizon (the politics/macro green override above) still earn the full
 * green clip. Known-toxic patterns still escalate to red as before.
 */
export function classifyMarketToxicity(name?: string | null, slug?: string | null): ToxicityProfile {
  const hay = `${name ?? ""} ${slug ?? ""}`;
  for (const r of RULES) {
    if (r.test.test(hay)) {
      return { tier: r.tier, ...TOXICITY_TIERS[r.tier], reason: r.reason };
    }
  }
  return { tier: "yellow", ...TOXICITY_TIERS.yellow, reason: "unrecognised market — cautious default" };
}
