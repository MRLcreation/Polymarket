// Reward-market ingestion — pulls the CLOB `sampling-markets` feed (the set of
// markets currently paying liquidity rewards) and upserts them into
// public.markets with their daily reward rate + eligibility flag. This is the
// data the delta-neutral paper engine selects on: quote the highest
// `rewards_daily_rate` markets (the same `rate_per_day` the Polymarket rewards
// page sorts by) instead of the highest-volume ones.
//
// Gamma's /markets feed (used by syncTopMarketsFromGamma) does NOT expose the
// daily reward rate — only rewardsMinSize/rewardsMaxSpread — so this CLOB feed
// is the authoritative source for reward targeting.

const SAMPLING_MARKETS_URL = "https://clob.polymarket.com/sampling-markets";
// The feed pages 1000 markets each and is NOT sorted by rate, so the top payers
// are spread across all pages — we must scan the whole set (~9k markets, ~10
// pages) to rank correctly. MAX_PAGES caps that; pagination also self-terminates.
const MAX_PAGES = 12;
// PERSISTENCE BUDGET — deliberately unchanged at 300 rows per sync.
//
// The old rule persisted the SAME top 300 every 5 minutes. But the engine only
// needs a market to be re-synced once per FRESHNESS WINDOW (6h, see freshCutoff
// in paper-tick), and 6h / 5min = 72 syncs — so those 300 rows were being
// rewritten 72× each while the other ~6,600 reward markets were never written at
// all and so stayed permanently stale, invisible to entry. Measured live: 6,937
// reward markets, only 302 fresh.
//
// Same budget, spread instead of repeated: a CORE slice (the best payers, which
// must never go stale) plus a ROTATING window over the tail. Identical write
// volume and identical network cost — the feed is already fully scanned below —
// but within one freshness window the rotation covers 72 × ROTATE_N ≈ 10.8k
// slots, i.e. the whole reward universe rather than 4% of it.
const TOP_N_CORE = 150;
const ROTATE_N = 150;
const TOP_N = TOP_N_CORE + ROTATE_N; // rows written per sync — the DB budget
/** Where the rotating window starts in the tail; advances each sync. */
let rotateOffset = 0;
const FETCH_TIMEOUT_MS = 6000;

// Debounced like syncTopMarketsFromGamma: at most one real fetch / 5 min, so the
// paper tick can call it every cycle cheaply.
const REWARD_SYNC_INTERVAL_MS = 5 * 60_000;
let lastRewardSyncAt = 0;

type ClobToken = { token_id?: string; outcome?: string; price?: number | string };
type ClobRewardRate = { asset_address?: string; rewards_daily_rate?: number | string };
type ClobMarket = {
  condition_id?: string;
  question?: string;
  market_slug?: string;
  neg_risk?: boolean;
  enable_order_book?: boolean;
  accepting_orders?: boolean;
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  tokens?: ClobToken[];
  rewards?: {
    rates?: ClobRewardRate[] | null;
    min_size?: number | string;
    max_spread?: number | string;
  } | null;
};
type SamplingResponse = { data?: ClobMarket[]; next_cursor?: string };

type MarketUpsertRow = {
  slug: string;
  name: string;
  condition_id: string;
  clob_token_id_yes: string;
  clob_token_id_no: string;
  neg_risk: boolean;
  midpoint: number;
  spread: number;
  status: "Active";
  strategy: "Delta Neutral";
  rewards_daily_rate: number;
  rewards_enabled: true;
  rewards_min_size: number;
  rewards_max_spread: number;
  last_synced_at: string;
};

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Map one CLOB reward market → a markets upsert row, or null if unusable. */
function toRow(m: ClobMarket): MarketUpsertRow | null {
  if (!m.enable_order_book || m.accepting_orders === false) return null;
  if (m.closed || m.archived) return null;
  const rates = m.rewards?.rates;
  if (!rates || rates.length === 0) return null;

  const tokens = m.tokens ?? [];
  if (tokens.length < 2) return null;

  // Match YES/NO by outcome label; fall back to positional [0]=YES, [1]=NO.
  const yesTok = tokens.find((t) => (t.outcome ?? "").toUpperCase() === "YES") ?? tokens[0];
  const noTok =
    tokens.find((t) => (t.outcome ?? "").toUpperCase() === "NO") ??
    tokens.find((t) => t !== yesTok) ??
    tokens[1];
  const yesId = String(yesTok?.token_id ?? "");
  const noId = String(noTok?.token_id ?? "");
  if (!yesId || !noId || yesId === noId) return null;

  const slug = String(m.market_slug ?? "").trim();
  const conditionId = String(m.condition_id ?? "").trim();
  if (!slug || !conditionId) return null;

  const yesPrice = Number(yesTok?.price);
  const midpoint =
    Number.isFinite(yesPrice) && yesPrice > 0 ? clamp(+yesPrice.toFixed(4), 0, 1) : 0.5;

  const dailyRate = Math.max(0, ...rates.map((r) => Number(r.rewards_daily_rate) || 0));
  const minSizeRaw = Number(m.rewards?.min_size);
  const maxSpreadCents = Number(m.rewards?.max_spread);

  return {
    slug,
    name: String(m.question ?? slug)
      .slice(0, 200)
      .trim(),
    condition_id: conditionId,
    clob_token_id_yes: yesId,
    clob_token_id_no: noId,
    neg_risk: !!m.neg_risk,
    midpoint,
    spread: 0.01,
    status: "Active",
    strategy: "Delta Neutral",
    rewards_daily_rate: dailyRate,
    rewards_enabled: true,
    // min_size in shares; max_spread might come in cents (e.g. 4.5) or dollars (e.g. 0.045).
    rewards_min_size: Number.isFinite(minSizeRaw) ? minSizeRaw : 0,
    rewards_max_spread: Number.isFinite(maxSpreadCents) && maxSpreadCents > 0
      ? (maxSpreadCents > 1 ? maxSpreadCents / 100 : maxSpreadCents)
      : 0.03,
    last_synced_at: new Date().toISOString(),
  };
}

/** Fetch one page of the sampling-markets feed. Returns rows + the next cursor. */
async function fetchPage(cursor: string): Promise<{ rows: ClobMarket[]; next: string } | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const url = cursor
      ? `${SAMPLING_MARKETS_URL}?next_cursor=${encodeURIComponent(cursor)}`
      : SAMPLING_MARKETS_URL;
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: ctrl.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as SamplingResponse;
    return { rows: Array.isArray(body.data) ? body.data : [], next: body.next_cursor ?? "" };
  } catch {
    return null; // network error / abort / geo-block — caller falls back to volume selection
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sync reward-eligible markets from the CLOB sampling feed into public.markets.
 * Debounced to one real fetch / 5 min. Silently no-ops on network/geo failures
 * (the paper engine keeps working off previously-synced rows / volume fallback).
 */
export async function syncRewardMarketsFromClob(): Promise<void> {
  const now = Date.now();
  if (now - lastRewardSyncAt < REWARD_SYNC_INTERVAL_MS) return;
  lastRewardSyncAt = now; // claim the window before awaiting — prevents concurrent fetches

  try {
    const rows: MarketUpsertRow[] = [];
    const seen = new Set<string>();
    let cursor = "";
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await fetchPage(cursor);
      if (!res) break;
      for (const m of res.rows) {
        const row = toRow(m);
        if (row && !seen.has(row.slug)) {
          seen.add(row.slug);
          rows.push(row);
        }
      }
      // "LTE=" is the CLOB end-of-list sentinel; empty / repeated cursor also stops.
      if (!res.next || res.next === "LTE=" || res.next === cursor) break;
      cursor = res.next;
    }

    // Rank by pay, then spend the write budget as CORE + ROTATING (see TOP_N_CORE).
    rows.sort((a, b) => b.rewards_daily_rate - a.rewards_daily_rate);
    const core = rows.slice(0, TOP_N_CORE);
    const tail = rows.slice(TOP_N_CORE);
    let rotating: typeof rows = [];
    if (tail.length > 0) {
      const start = rotateOffset % tail.length;
      rotating = tail.slice(start, start + ROTATE_N);
      // Wrap around the end of the tail so the window is always full.
      if (rotating.length < ROTATE_N) {
        rotating = rotating.concat(tail.slice(0, ROTATE_N - rotating.length));
      }
      rotateOffset = (start + ROTATE_N) % tail.length;
    }
    const top = core.concat(rotating);

    if (top.length > 0) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      // `markets` carries TWO unique indexes: markets_slug_uidx AND
      // markets_condition_id_uidx. Upserting with onConflict:"slug" meant that a
      // market whose slug was new but whose condition_id already existed took the
      // INSERT path and then violated the condition_id index — which aborted the
      // WHOLE batch and returned early. Result: the CLOB reward sync wrote
      // nothing, every run, so the only fresh markets were the ~40 the Gamma
      // sync covers and the engine's candidate pool collapsed to single digits.
      //
      // condition_id is Polymarket's stable market identity (slugs can change),
      // so it is the correct conflict target. Dedupe on it first so one payload
      // can't self-collide, then fall back to row-by-row on failure: one bad row
      // must never cost us the other 299.
      // Only `slug` has a FULL unique index; markets_condition_id_uidx is
      // PARTIAL (WHERE condition_id IS NOT NULL) and therefore cannot be an
      // ON CONFLICT target. So the batch must upsert on slug — but any row
      // whose condition_id already belongs to a DIFFERENT slug would take the
      // INSERT path and violate the condition_id index, aborting the entire
      // batch. That is what happened on every run: 0 reward markets written,
      // leaving only the ~40 markets the Gamma sync covers.
      //
      // Split the payload: slug-renamed markets are UPDATEd by condition_id,
      // everything else goes through the fast batch upsert on slug.
      // Dedupe on BOTH unique keys. The CLOB feed legitimately returns several
      // slugs sharing one condition_id (re-listed markets), and two rows with
      // the same condition_id in a single INSERT violate the index inside the
      // statement itself — before any existing row is even consulted.
      const bySlug = new Map<string, MarketUpsertRow>();
      for (const r of top) {
        const prev = bySlug.get(r.slug);
        if (!prev || r.rewards_daily_rate > prev.rewards_daily_rate) bySlug.set(r.slug, r);
      }
      const byCondition = new Map<string, MarketUpsertRow>();
      for (const r of bySlug.values()) {
        const prev = byCondition.get(r.condition_id);
        if (!prev || r.rewards_daily_rate > prev.rewards_daily_rate) {
          byCondition.set(r.condition_id, r);
        }
      }
      const deduped = [...byCondition.values()];
      const intraDupes = bySlug.size - deduped.length;

      // condition_id is a 66-char hex string; 300 of them in one .in() blows the
      // request URL limit and the query fails silently. Chunk it.
      const slugByCondition = new Map<string, string>();
      const CHUNK = 40;
      for (let i = 0; i < deduped.length; i += CHUNK) {
        const ids = deduped.slice(i, i + CHUNK).map((r) => r.condition_id);
        const { data: existing, error: exErr } = await supabaseAdmin
          .from("markets")
          .select("slug,condition_id")
          .in("condition_id", ids);
        if (exErr) {
          console.warn("[reward-sync] existing-market lookup failed:", exErr.message);
          continue;
        }
        for (const e of (existing ?? []) as { slug: string; condition_id: string }[]) {
          if (e.condition_id) slugByCondition.set(e.condition_id, e.slug);
        }
      }

      const renamed = deduped.filter((r) => {
        const known = slugByCondition.get(r.condition_id);
        return known != null && known !== r.slug;
      });
      const upsertable = deduped.filter((r) => {
        const known = slugByCondition.get(r.condition_id);
        return known == null || known === r.slug;
      });

      let written = 0;
      if (upsertable.length > 0) {
        const { error } = await supabaseAdmin
          .from("markets")
          .upsert(upsertable, { onConflict: "slug" });
        if (error) console.warn("[reward-sync] batch upsert error", error.message);
        else written += upsertable.length;
      }

      // Slug renames: address the row by its stable identity instead.
      let renamedOk = 0;
      for (const r of renamed) {
        const { slug: _slug, ...rest } = r;
        const { error: updErr } = await supabaseAdmin
          .from("markets")
          .update(rest)
          .eq("condition_id", r.condition_id);
        if (!updErr) renamedOk++;
      }
      written += renamedOk;

      console.log(
        `[reward-sync] synced ${written}/${deduped.length} reward markets from CLOB ` +
          `(${rows.length} fetched, ${intraDupes} intra-batch condition dupes dropped, ` +
          `${renamed.length} slug-renamed, max rate $${top[0].rewards_daily_rate}/day)`,
      );
    }
  } catch (e) {
    console.warn("[reward-sync] syncRewardMarketsFromClob error", (e as Error).message);
    lastRewardSyncAt = 0; // allow retry on next tick
  }
}
