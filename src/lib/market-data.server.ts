// Server-only helpers that fetch live Polymarket CLOB data and cache it
// briefly in-memory. Used by both the paper-trading matcher and the
// live-trading code paths so they share one source of truth for prices.
//
// All helpers return { ok, data?, error? } so a temporary Polymarket
// outage never crashes a strategy tick.

const CLOB = "https://clob.polymarket.com";

type CacheRow<T> = { v: T; exp: number };
const midCache = new Map<string, CacheRow<number>>();
const bookCache = new Map<string, CacheRow<LiveBook>>();
const tickCache = new Map<string, CacheRow<number>>();

// ── M6b Volatility Monitor ────────────────────────────────────────────────
// Rolling window of raw midpoints per token (recorded on every fresh fetch).
// σ = std-dev of log-returns over the window, used as the adverse-selection
// proxy in the loss function  L = σ · q · |m − p|.
const SIGMA_WINDOW = 24; // ~2 min of data at one fetch per 5 s
const midHistory = new Map<string, number[]>();

/** How many midpoint samples we have recorded for a token. Lets callers tell
 *  "proven calm" (σ≈0 from a full window) apart from "never observed" (σ=0
 *  because there is no history yet) — the ultra-safe entry gate must not treat
 *  an unwatched market as calm. */
export function getVolatilitySampleCount(tokenId: string): number {
  return midHistory.get(tokenId)?.length ?? 0;
}

/** σ (annualised-style) for a token based on recent midpoint samples. */
export function getVolatility(tokenId: string): number {
  const hist = midHistory.get(tokenId);
  if (!hist || hist.length < 3) return 0;
  const returns: number[] = [];
  for (let i = 1; i < hist.length; i++) {
    if (hist[i - 1] > 0) returns.push((hist[i] - hist[i - 1]) / hist[i - 1]);
  }
  if (returns.length < 2) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1);
  return +Math.sqrt(variance).toFixed(6);
}

export type LiveBookRow = { price: number; size: number };
export type LiveBook = {
  bids: LiveBookRow[]; // sorted high → low
  asks: LiveBookRow[]; // sorted low → high
  bestBid: number;
  bestAsk: number;
  midpoint: number;
  spread: number;
  ts: number;
};

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

// ── CLOB circuit breaker ────────────────────────────────────────────────────
// When the Polymarket CLOB is unreachable (e.g. a geo-blocked machine), every
// fetch would otherwise burn the full timeout — ~11s of dead wait per paper tick
// across book+mid+tick for many tokens. After a few consecutive failures we trip
// the breaker and fail-fast (no network) for a cooldown so the paper engine drops
// straight to its synthetic-book fallback; one probe request per cooldown lets it
// auto-recover the moment the venue is reachable again.
// MEASURED (2026-07-26): probing 30 random fresh reward markets directly gave
// 83% ok / 13% timeout / 3% no-bids. So an individual /book call fails ~1 in 7
// times under normal conditions — the venue is NOT down, it is just occasionally
// slow. A tick fetches 100+ books, so at a 3-consecutive threshold the breaker
// trips almost every tick, and each trip blinds the engine for the FULL cooldown:
// with 60s that is 12 whole ticks with zero books → zero reward accrual. That is
// exactly the observed pathology (35 accrual samples in 12h, all inside one
// 2-minute window when the breaker happened to stay closed).
//
// The breaker must therefore distinguish "venue unreachable" from "one slow
// request". Consecutive-failure counting already does that — it resets on ANY
// success — the threshold was simply far too tight: at a 13% independent failure
// rate, 10 in a row is ~1e-9, so it can only happen when the CLOB is genuinely
// down, which is the case the breaker exists for. The cooldown is also cut so a
// false trip costs 3 ticks instead of 12.
const CB_FAIL_THRESHOLD = 10;
const CB_COOLDOWN_MS = 15_000;
let cbConsecutiveFails = 0;
let cbOpenUntil = 0;

class CircuitOpenError extends Error {
  constructor() {
    super("clob circuit open");
  }
}

// Timeout leaves room for the net-compat RetryAgent's up-to-2 reconnect retries.
async function fetchJson(url: string, timeoutMs = 6000): Promise<any> {
  const now = Date.now();
  // Breaker open → fail fast, but let a single probe through after the cooldown.
  if (cbOpenUntil > now) throw new CircuitOpenError();

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { accept: "application/json" }, signal: ctrl.signal });
    if (!r.ok) {
      const err = new Error(`CLOB ${r.status}`);
      (err as Error & { status?: number }).status = r.status;
      throw err;
    }
    const json = await r.json();
    cbConsecutiveFails = 0; // success → reset
    cbOpenUntil = 0;
    return json;
  } catch (e) {
    // A 4xx (esp. 404 = unknown/stale token_id) is a PER-REQUEST problem, not a
    // venue outage — it must NOT trip the breaker, otherwise a few stale tokens
    // in the DB would fail-fast every GOOD token for the whole cooldown. Only
    // real connectivity failures (timeouts, network errors, 5xx) count.
    const status = (e as Error & { status?: number })?.status;
    const isClient4xx = typeof status === "number" && status >= 400 && status < 500;
    if (!(e instanceof CircuitOpenError) && !isClient4xx) {
      cbConsecutiveFails += 1;
      if (cbConsecutiveFails >= CB_FAIL_THRESHOLD) cbOpenUntil = Date.now() + CB_COOLDOWN_MS;
    }
    throw e;
  } finally {
    clearTimeout(t);
  }
}

// ── Trade prints ────────────────────────────────────────────────────────────
// A resting order is filled by a TAKER crossing the spread. A taker REMOVES
// liquidity, so they never appear in the order book — which means a book snapshot
// contains ZERO information about what actually fills you. The only honest source
// is the trade tape.
//
// Polymarket publishes it, unauthenticated:
//     GET https://data-api.polymarket.com/trades?market=<conditionId>
//     -> [{ asset, side: "BUY"|"SELL", price, size, timestamp }, ...]
//
// Measured on live markets, this is where the fills are: one FIFA market showed
// 133,562 shares of SELL flow at or below the best bid in under 3 hours. None of
// that is visible in the book.
export type TradePrint = {
  /** ERC-1155 token id the trade executed on. */
  asset: string;
  /** Taker's side. A SELL hits resting BIDS; a BUY lifts resting ASKS. */
  side: "BUY" | "SELL";
  price: number;
  size: number;
  timestampMs: number;
};

const DATA_API = "https://data-api.polymarket.com";
const tradesCache = new Map<string, { v: TradePrint[]; exp: number }>();
const TRADES_TTL_MS = 10_000;

/** Recent public trade prints for a market (both outcome tokens). Cached briefly —
 *  the paper tick asks for the same market once per wallet. */
export async function getRecentTrades(conditionId: string, limit = 500): Promise<TradePrint[]> {
  if (!conditionId) return [];
  const now = Date.now();
  const hit = tradesCache.get(conditionId);
  if (hit && hit.exp > now) return hit.v;

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let raw: unknown;
    try {
      const r = await fetch(
        `${DATA_API}/trades?market=${encodeURIComponent(conditionId)}&limit=${limit}`,
        { headers: { accept: "application/json" }, signal: ctrl.signal },
      );
      if (!r.ok) return hit?.v ?? [];
      raw = await r.json();
    } finally {
      clearTimeout(timer);
    }
    if (!Array.isArray(raw)) return hit?.v ?? [];

    const out: TradePrint[] = [];
    for (const t of raw as Record<string, unknown>[]) {
      const price = Number(t.price);
      const size = Number(t.size);
      const ts = Number(t.timestamp);
      const side = String(t.side ?? "").toUpperCase();
      if (!Number.isFinite(price) || !(size > 0) || !Number.isFinite(ts)) continue;
      if (side !== "BUY" && side !== "SELL") continue;
      out.push({
        asset: String(t.asset ?? ""),
        side: side as "BUY" | "SELL",
        price,
        size,
        // The API reports seconds since epoch.
        timestampMs: ts * 1000,
      });
    }
    tradesCache.set(conditionId, { v: out, exp: now + TRADES_TTL_MS });
    return out;
  } catch {
    return hit?.v ?? [];
  }
}

export async function getLiveMidpoint(tokenId: string): Promise<Result<number>> {
  const now = Date.now();
  const hit = midCache.get(tokenId);
  if (hit && hit.exp > now) return { ok: true, data: hit.v };
  try {
    const j = await fetchJson(`${CLOB}/midpoint?token_id=${encodeURIComponent(tokenId)}`);
    const mid = Number(j?.mid ?? j?.midpoint);
    if (!Number.isFinite(mid) || mid <= 0 || mid >= 1) {
      return { ok: false, error: `bad midpoint ${j?.mid}` };
    }
    // 2s → 4s for the same reason as bookCache: one fetch per token per tick.
    midCache.set(tokenId, { v: mid, exp: now + 4000 });
    // Record to rolling history for σ computation (M6b)
    const hist = midHistory.get(tokenId) ?? [];
    hist.push(mid);
    if (hist.length > SIGMA_WINDOW) hist.shift();
    midHistory.set(tokenId, hist);
    return { ok: true, data: mid };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function getLiveBook(tokenId: string): Promise<Result<LiveBook>> {
  const now = Date.now();
  const hit = bookCache.get(tokenId);
  if (hit && hit.exp > now) return { ok: true, data: hit.v };
  try {
    const j = await fetchJson(`${CLOB}/book?token_id=${encodeURIComponent(tokenId)}`);
    const bids: LiveBookRow[] = (Array.isArray(j?.bids) ? j.bids : [])
      .map((b: any) => ({ price: Number(b.price), size: Number(b.size) }))
      .filter((r: LiveBookRow) => Number.isFinite(r.price) && Number.isFinite(r.size) && r.size > 0)
      .sort((a: LiveBookRow, b: LiveBookRow) => b.price - a.price);
    const asks: LiveBookRow[] = (Array.isArray(j?.asks) ? j.asks : [])
      .map((a: any) => ({ price: Number(a.price), size: Number(a.size) }))
      .filter((r: LiveBookRow) => Number.isFinite(r.price) && Number.isFinite(r.size) && r.size > 0)
      .sort((a: LiveBookRow, b: LiveBookRow) => a.price - b.price);
    const bestBid = bids[0]?.price ?? 0;
    const bestAsk = asks[0]?.price ?? 0;
    if (bestBid <= 0 || bestAsk <= 0) return { ok: false, error: "empty book" };
    // M1 staleness guard: refuse to trade against a book whose server-side
    // timestamp is far in the past. Polymarket returns `timestamp` in ms.
    // Widened to 120 s and only trips on OLD books (a future-dated ts means the
    // LOCAL clock is behind — harmless — so we never reject on `now - ts < 0`),
    // so ordinary clock skew doesn't nuke every fresh book.
    const ts = Number(j?.timestamp) || now;
    if (now - ts > 120_000)
      return { ok: false, error: `stale book (${Math.round((now - ts) / 1000)}s old)` };
    const midpoint = (bestBid + bestAsk) / 2;
    const book: LiveBook = {
      bids,
      asks,
      bestBid,
      bestAsk,
      midpoint: +midpoint.toFixed(4),
      spread: +(bestAsk - bestBid).toFixed(4),
      ts,
    };
    // TTL raised 1s → 4s (just under the 5s tick cadence). The SAME token's book
    // is requested by several phases in one pass — reconcile, orphan/hedge, entry
    // and the reward-eligibility scan — so a 1s TTL made the engine re-fetch each
    // token 3–4× per tick for no new information, multiplying the request count
    // that trips the circuit breaker above. At 4s each token is fetched about once
    // per tick and every later phase in that pass is free. This is not staler in
    // practice: a tick already acts on data fetched seconds earlier by the time it
    // reaches the hundredth market.
    bookCache.set(tokenId, { v: book, exp: now + 4000 });
    return { ok: true, data: book };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Build a plausible 10-level order book around a midpoint.
 *  PAPER-ONLY fallback: used by the paper engine when the live Polymarket book
 *  can't be fetched (network / geo-block / stale) so the simulation keeps
 *  running and generating volume. NEVER used by live trading — real on-chain
 *  orders must only ever match against the real book.
 *
 *  Depth model:
 *   • Spread narrows near 50¢ (liquid markets) and widens near the extremes.
 *   • 10 price levels per side with exponentially tapering sizes.
 *   • Tiny per-call noise keeps the chart from looking perfectly static. */
export function synthBookFromMid(mid: number, tick = 0.01): LiveBook {
  const t = Math.max(tick > 0 ? tick : 0.01, 0.01);
  const m = Math.min(0.99, Math.max(0.01, Number.isFinite(mid) && mid > 0 ? mid : 0.5));

  // Spread widens away from 0.5 (illiquid extremes), min = 1 tick.
  const distFromMid = Math.abs(m - 0.5);
  const halfSpread = Math.max(t, +(0.01 + distFromMid * 0.04).toFixed(4));

  const bestBid = +Math.max(t, m - halfSpread).toFixed(4);
  const bestAsk = +Math.min(1 - t, Math.max(bestBid + t, m + halfSpread)).toFixed(4);

  // Tapering sizes: top-of-book is deep (always fills paper orders),
  // outer levels look realistic — 10 levels for UI depth tables.
  const sizes = [100_000, 72_000, 55_000, 42_000, 32_000, 24_000, 18_000, 14_000, 10_000, 7_500];
  // Tiny jitter (< 1%) so the UI chart moves between polls.
  const jitter = () => 1 + (Math.random() - 0.5) * 0.008;

  const bids: LiveBookRow[] = sizes.map((sz, i) => ({
    price: +Math.max(t, bestBid - t * i).toFixed(4),
    size: Math.round(sz * jitter()),
  }));
  const asks: LiveBookRow[] = sizes.map((sz, i) => ({
    price: +Math.min(1 - t, bestAsk + t * i).toFixed(4),
    size: Math.round(sz * jitter()),
  }));

  return {
    bids,
    asks,
    bestBid,
    bestAsk,
    midpoint: +m.toFixed(4),
    spread: +(bestAsk - bestBid).toFixed(4),
    ts: Date.now(),
  };
}

export async function getTickSize(tokenId: string): Promise<number> {
  const now = Date.now();
  const hit = tickCache.get(tokenId);
  if (hit && hit.exp > now) return hit.v;
  try {
    const j = await fetchJson(`${CLOB}/tick-size?token_id=${encodeURIComponent(tokenId)}`, 3000);
    const t = Number(j?.minimum_tick_size ?? j?.tick_size ?? 0.01);
    const v = Number.isFinite(t) && t > 0 ? t : 0.01;
    tickCache.set(tokenId, { v, exp: now + 60_000 });
    return v;
  } catch {
    return 0.01;
  }
}

export function snapToTick(price: number, tick: number): number {
  if (tick <= 0) return +price.toFixed(4);
  const snapped = Math.round(price / tick) * tick;
  // Polymarket prices live in (0,1); keep at least one tick from extremes
  const min = tick;
  const max = 1 - tick;
  return +Math.min(Math.max(snapped, min), max).toFixed(6);
}

/** Round DOWN to the nearest discrete tick (used for passive BUY pricing
 *  so we never inadvertently round into the ask). Clamped to (tick, 1-tick). */
export function floorToTick(price: number, tick: number): number {
  if (tick <= 0) return +price.toFixed(4);
  // +1e-9 before flooring so a price already ON a tick boundary snaps to itself
  // instead of dropping a tick (IEEE-754: 0.025/0.001 = 24.9999996 → floor 24).
  const snapped = Math.floor(price / tick + 1e-9) * tick;
  const min = tick;
  const max = 1 - tick;
  return +Math.min(Math.max(snapped, min), max).toFixed(6);
}

/** Round UP to the nearest discrete tick (used for SELL floors so a
 *  profitable exit target can never be rounded down into a losing fill). */
export function ceilToTick(price: number, tick: number): number {
  if (tick <= 0) return +price.toFixed(4);
  const snapped = Math.ceil(price / tick) * tick;
  const min = tick;
  const max = 1 - tick;
  return +Math.min(Math.max(snapped, min), max).toFixed(6);
}
