import { createServerFn } from "@tanstack/react-start";
import { getLiveBook, synthBookFromMid } from "@/lib/market-data.server";

export type PolymarketMarket = {
  id: string;
  question: string;
  slug: string;
  endDate: string | null;
  image: string | null;
  outcomes: string[];
  outcomePrices: number[];
  clobTokenIds: string[];
  conditionId: string | null;
  negRisk: boolean;
  volume: number;
  liquidity: number;
  active: boolean;
  closed: boolean;
};

// Short in-memory cache for markets list (shared across requests on this process)
type MarketsCache = { exp: number; markets: PolymarketMarket[] };
const marketsListCache = new Map<string, MarketsCache>();
const MARKETS_TTL_MS = 45_000;

export const getPolymarketMarkets = createServerFn({ method: "GET" })
  .inputValidator((d: { limit?: number; q?: string } | undefined) => d ?? {})
  .handler(async ({ data }) => {
    const limit = Math.min(Math.max(data.limit ?? 40, 1), 80);
    const cacheKey = `markets:${limit}`;
    const now = Date.now();
    const hit = marketsListCache.get(cacheKey);
    if (hit && hit.exp > now && !data.q) {
      return { markets: hit.markets, error: null as string | null, cached: true as const };
    }

    const url = new URL("https://gamma-api.polymarket.com/markets");
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("active", "true");
    url.searchParams.set("closed", "false");
    url.searchParams.set("order", "volume24hr");
    url.searchParams.set("ascending", "false");

    try {
      const res = await fetch(url.toString(), {
        headers: { accept: "application/json", "user-agent": "polyboot-markets/1.0" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        if (hit?.markets?.length) {
          return {
            markets: hit.markets,
            error: null as string | null,
            cached: true as const,
            stale: true as const,
          };
        }
        return { markets: [] as PolymarketMarket[], error: `Polymarket ${res.status}` };
      }
      const raw = await res.json();
      if (!Array.isArray(raw)) {
        return {
          markets: [] as PolymarketMarket[],
          error: "Polymarket returned an unexpected response",
        };
      }
      const markets: PolymarketMarket[] = raw
        .map((m) => {
          let outcomes: string[] = [];
          let prices: number[] = [];
          let tokenIds: string[] = [];
          try {
            outcomes =
              typeof m.outcomes === "string" ? JSON.parse(m.outcomes ?? "[]") : (m.outcomes ?? []);
          } catch {
            /* */
          }
          try {
            prices = (
              typeof m.outcomePrices === "string"
                ? JSON.parse(m.outcomePrices ?? "[]")
                : (m.outcomePrices ?? [])
            ).map((p: string | number) => Number(p));
          } catch {
            /* */
          }
          try {
            tokenIds = (
              typeof m.clobTokenIds === "string"
                ? JSON.parse(m.clobTokenIds ?? "[]")
                : (m.clobTokenIds ?? [])
            ).map(String);
          } catch {
            /* */
          }
          if (!q_search(data.q, m.question)) return null;
          return {
            id: String(m.id),
            question: m.question,
            slug: m.slug,
            endDate: m.endDate ?? null,
            image: m.image ?? m.icon ?? null,
            outcomes,
            outcomePrices: prices,
            clobTokenIds: tokenIds,
            conditionId: m.conditionId ?? null,
            negRisk: !!m.negRisk,
            volume: Number(m.volume ?? 0),
            liquidity: Number(m.liquidity ?? 0),
            active: !!m.active,
            closed: !!m.closed,
          };
        })
        .filter(Boolean) as PolymarketMarket[];
      if (!data.q) marketsListCache.set(cacheKey, { exp: now + MARKETS_TTL_MS, markets });
      return { markets, error: null as string | null, cached: false as const };
    } catch (e) {
      if (hit?.markets?.length) {
        return {
          markets: hit.markets,
          error: null as string | null,
          cached: true as const,
          stale: true as const,
        };
      }
      return {
        markets: [] as PolymarketMarket[],
        error: (e as Error)?.message ?? "Failed to reach Polymarket",
      };
    }
  });

function q_search(q: string | undefined, question: string) {
  if (!q) return true;
  return question.toLowerCase().includes(q.toLowerCase());
}

// ── Events (grouped markets) ─────────────────────────────────────────────────
// Polymarket groups related markets under an Event (e.g. "World Cup Winner" or
// "Spain vs Saudi Arabia"). The /events endpoint returns each event with its
// nested markets[] + tags. This is what powers category/event-based browsing.

export type PolymarketTag = { label: string; slug: string };

export type PolymarketEventMarket = {
  id: string;
  question: string;
  slug: string;
  groupItemTitle: string | null;
  conditionId: string | null;
  image: string | null;
  icon: string | null;
  outcomes: string[];
  outcomePrices: number[];
  clobTokenIds: string[];
  volume: number;
  active: boolean;
  closed: boolean;
};

export type PolymarketEvent = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  image: string | null;
  icon: string | null;
  endDate: string | null;
  volume: number;
  liquidity: number;
  negRisk: boolean;
  tags: PolymarketTag[];
  markets: PolymarketEventMarket[];
};

function parseStrArray(s: unknown): string[] {
  if (Array.isArray(s)) return s.map(String);
  if (typeof s === "string") {
    try {
      const a = JSON.parse(s);
      return Array.isArray(a) ? a.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}
function parseNumArray(s: unknown): number[] {
  return parseStrArray(s)
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

function parseEventMarket(m: any): PolymarketEventMarket {
  return {
    id: String(m.id),
    question: String(m.question ?? m.groupItemTitle ?? "Market"),
    slug: String(m.slug ?? ""),
    groupItemTitle: m.groupItemTitle ?? null,
    conditionId: m.conditionId ?? null,
    image: m.image ?? m.icon ?? null,
    icon: m.icon ?? null,
    outcomes: parseStrArray(m.outcomes),
    outcomePrices: parseNumArray(m.outcomePrices),
    clobTokenIds: parseStrArray(m.clobTokenIds),
    volume: Number(m.volume ?? 0),
    active: !!m.active,
    closed: !!m.closed,
  };
}

/** List-card parser: drop long descriptions + cap nested markets (big win on payload). */
function parseEventSlim(e: any, maxMarkets = 8): PolymarketEvent {
  const tags: PolymarketTag[] = Array.isArray(e.tags)
    ? e.tags
        .map((t: any) => ({ label: String(t.label ?? t.name ?? ""), slug: String(t.slug ?? "") }))
        .filter((t: PolymarketTag) => t.label && t.slug)
        .slice(0, 8)
    : [];
  const rawMkts = Array.isArray(e.markets) ? e.markets : [];
  // Prefer higher volume markets when capping
  const sorted = [...rawMkts].sort((a, b) => Number(b.volume ?? 0) - Number(a.volume ?? 0));
  const markets: PolymarketEventMarket[] = sorted.slice(0, maxMarkets).map(parseEventMarket);
  return {
    id: String(e.id),
    slug: String(e.slug ?? ""),
    title: String(e.title ?? e.question ?? "Event"),
    description: null, // list UI never shows full rules text
    image: e.image ?? e.icon ?? null,
    icon: e.icon ?? null,
    endDate: e.endDate ?? null,
    volume: Number(e.volume ?? 0),
    liquidity: Number(e.liquidity ?? 0),
    negRisk: !!e.negRisk,
    tags,
    markets,
  };
}

function parseEventFull(e: any): PolymarketEvent {
  const tags: PolymarketTag[] = Array.isArray(e.tags)
    ? e.tags
        .map((t: any) => ({ label: String(t.label ?? t.name ?? ""), slug: String(t.slug ?? "") }))
        .filter((t: PolymarketTag) => t.label && t.slug)
    : [];
  const markets: PolymarketEventMarket[] = Array.isArray(e.markets)
    ? e.markets.map(parseEventMarket)
    : [];
  return {
    id: String(e.id),
    slug: String(e.slug ?? ""),
    title: String(e.title ?? e.question ?? "Event"),
    description: e.description ?? null,
    image: e.image ?? e.icon ?? null,
    icon: e.icon ?? null,
    endDate: e.endDate ?? null,
    volume: Number(e.volume ?? 0),
    liquidity: Number(e.liquidity ?? 0),
    negRisk: !!e.negRisk,
    tags,
    markets,
  };
}

// ── In-memory cache (server process) ──────────────────────────────────────
// Gamma /events is large and slow; cache keeps /markets snappy for all users.
type EventsCacheRow = {
  exp: number;
  events: PolymarketEvent[];
};
const eventsCache = new Map<string, EventsCacheRow>();
const EVENTS_TTL_MS = 45_000;
const FETCH_TIMEOUT_MS = 12_000;

async function fetchGammaJson(url: string, tries = 2): Promise<unknown> {
  let last: Error | null = null;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: {
          accept: "application/json",
          "user-agent": "polyboot-markets/1.0",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Polymarket ${res.status}`);
      return await res.json();
    } catch (e) {
      last = e as Error;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, 250 * (i + 1)));
    }
  }
  throw last ?? new Error("Gamma fetch failed");
}

export const getPolymarketEvents = createServerFn({ method: "GET" })
  .inputValidator((d: { limit?: number; q?: string } | undefined) => d ?? {})
  .handler(async ({ data }) => {
    // Cap at 40 — cards grid doesn't need 60 heavy event blobs
    const limit = Math.min(Math.max(data.limit ?? 36, 1), 60);
    const cacheKey = `events:v2:${limit}`;
    const now = Date.now();
    const hit = eventsCache.get(cacheKey);
    if (hit && hit.exp > now) {
      let events = hit.events;
      if (data.q) {
        const q = data.q.toLowerCase();
        events = events.filter((e) => e.title.toLowerCase().includes(q));
      }
      return { events, error: null as string | null, cached: true as const };
    }

    const url = new URL("https://gamma-api.polymarket.com/events");
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("active", "true");
    url.searchParams.set("closed", "false");
    url.searchParams.set("order", "volume24hr");
    url.searchParams.set("ascending", "false");

    try {
      const raw = await fetchGammaJson(url.toString());
      if (!Array.isArray(raw)) {
        return {
          events: hit?.events ?? ([] as PolymarketEvent[]),
          error: "Polymarket returned an unexpected response",
          cached: !!hit,
        };
      }

      let events = raw
        .map((e) => parseEventSlim(e, 8))
        .filter((e) => e.markets.length > 0 && e.slug);
      eventsCache.set(cacheKey, { exp: now + EVENTS_TTL_MS, events });

      if (data.q) {
        const q = data.q.toLowerCase();
        events = events.filter((e) => e.title.toLowerCase().includes(q));
      }
      return { events, error: null as string | null, cached: false as const };
    } catch (e) {
      // Serve stale cache rather than a blank page on Gamma blips
      if (hit?.events?.length) {
        return {
          events: hit.events,
          error: null as string | null,
          cached: true as const,
          stale: true as const,
        };
      }
      return {
        events: [] as PolymarketEvent[],
        error: (e as Error)?.message ?? "Failed to reach Polymarket",
        cached: false as const,
      };
    }
  });

type OneEventCache = { exp: number; event: PolymarketEvent };
const eventBySlugCache = new Map<string, OneEventCache>();

export const getPolymarketEventBySlug = createServerFn({ method: "GET" })
  .inputValidator((d: { slug: string }) => {
    if (!d || typeof d.slug !== "string" || !d.slug) throw new Error("slug required");
    return { slug: d.slug };
  })
  .handler(async ({ data }) => {
    const cacheKey = data.slug;
    const now = Date.now();
    const oneHit = eventBySlugCache.get(cacheKey);
    if (oneHit && oneHit.exp > now) {
      return { event: oneHit.event, error: null as string | null, cached: true as const };
    }

    const url = new URL("https://gamma-api.polymarket.com/events");
    url.searchParams.set("slug", data.slug);
    url.searchParams.set("limit", "1");
    try {
      const raw = await fetchGammaJson(url.toString());
      const arr = Array.isArray(raw) ? raw : [];
      if (arr.length === 0) {
        return { event: null as PolymarketEvent | null, error: null as string | null };
      }
      const event = parseEventFull(arr[0]);
      eventBySlugCache.set(cacheKey, { exp: now + EVENTS_TTL_MS, event });
      return { event, error: null as string | null, cached: false as const };
    } catch (e) {
      if (oneHit) {
        return {
          event: oneHit.event,
          error: null as string | null,
          cached: true as const,
          stale: true as const,
        };
      }
      return {
        event: null as PolymarketEvent | null,
        error: (e as Error)?.message ?? `Polymarket fetch failed`,
      };
    }
  });

// ── Live order book (Polymarket CLOB) ────────────────────────────────────────
export type OrderBookRow = { price: number; size: number };
export type OrderBookResult = {
  bids: OrderBookRow[];
  asks: OrderBookRow[];
  midpoint: number;
  spread: number;
  ts: number;
  error: string | null;
  /** "live" = real CLOB book · "synthetic" = built from market midpoint (display/paper only) */
  source: "live" | "synthetic" | "none";
};

export const getOrderBook = createServerFn({ method: "GET" })
  .inputValidator((d: { token_id: string; fallback_mid?: number }) => {
    if (!d || typeof d.token_id !== "string" || !d.token_id) throw new Error("token_id required");
    const mid = Number(d.fallback_mid);
    return {
      token_id: d.token_id,
      fallback_mid: Number.isFinite(mid) && mid > 0 && mid < 1 ? mid : undefined,
    };
  })
  .handler(async ({ data }): Promise<OrderBookResult> => {
    // Shared fetcher: in-memory cache + circuit breaker (fails fast when the
    // CLOB is unreachable instead of burning the timeout on every poll).
    const r = await getLiveBook(data.token_id);
    if (r.ok) {
      const b = r.data;
      // Top 10 levels per side for Live Engine bids/asks tables
      return {
        bids: b.bids.slice(0, 10),
        asks: b.asks.slice(0, 10),
        midpoint: b.midpoint,
        spread: b.spread,
        ts: b.ts,
        error: null,
        source: "live",
      };
    }
    // CLOB unreachable / empty — synthesize a display book around the last
    // known midpoint so the page keeps working (paper matching uses the same
    // synthetic book server-side; live order placement still requires the
    // real venue and is guarded elsewhere).
    if (data.fallback_mid !== undefined) {
      const s = synthBookFromMid(data.fallback_mid);
      return {
        bids: s.bids,
        asks: s.asks,
        midpoint: s.midpoint,
        spread: s.spread,
        ts: s.ts,
        error: null,
        source: "synthetic",
      };
    }
    return {
      bids: [],
      asks: [],
      midpoint: 0,
      spread: 0,
      ts: Date.now(),
      error: r.error,
      source: "none",
    };
  });
