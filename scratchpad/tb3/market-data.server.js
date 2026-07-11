"use strict";
// Server-only helpers that fetch live Polymarket CLOB data and cache it
// briefly in-memory. Used by both the paper-trading matcher and the
// live-trading code paths so they share one source of truth for prices.
//
// All helpers return { ok, data?, error? } so a temporary Polymarket
// outage never crashes a strategy tick.
Object.defineProperty(exports, "__esModule", { value: true });
exports.getVolatility = getVolatility;
exports.getLiveMidpoint = getLiveMidpoint;
exports.getLiveBook = getLiveBook;
exports.synthBookFromMid = synthBookFromMid;
exports.getTickSize = getTickSize;
exports.snapToTick = snapToTick;
exports.floorToTick = floorToTick;
exports.ceilToTick = ceilToTick;
const CLOB = "https://clob.polymarket.com";
const midCache = new Map();
const bookCache = new Map();
const tickCache = new Map();
// ── M6b Volatility Monitor ────────────────────────────────────────────────
// Rolling window of raw midpoints per token (recorded on every fresh fetch).
// σ = std-dev of log-returns over the window, used as the adverse-selection
// proxy in the loss function  L = σ · q · |m − p|.
const SIGMA_WINDOW = 24; // ~2 min of data at one fetch per 5 s
const midHistory = new Map();
/** σ (annualised-style) for a token based on recent midpoint samples. */
function getVolatility(tokenId) {
    const hist = midHistory.get(tokenId);
    if (!hist || hist.length < 3)
        return 0;
    const returns = [];
    for (let i = 1; i < hist.length; i++) {
        if (hist[i - 1] > 0)
            returns.push((hist[i] - hist[i - 1]) / hist[i - 1]);
    }
    if (returns.length < 2)
        return 0;
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance = returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1);
    return +Math.sqrt(variance).toFixed(6);
}
// ── CLOB circuit breaker ────────────────────────────────────────────────────
// When the Polymarket CLOB is unreachable (e.g. a geo-blocked machine), every
// fetch would otherwise burn the full timeout — ~11s of dead wait per paper tick
// across book+mid+tick for many tokens. After a few consecutive failures we trip
// the breaker and fail-fast (no network) for a cooldown so the paper engine drops
// straight to its synthetic-book fallback; one probe request per cooldown lets it
// auto-recover the moment the venue is reachable again.
const CB_FAIL_THRESHOLD = 3;
const CB_COOLDOWN_MS = 60000;
let cbConsecutiveFails = 0;
let cbOpenUntil = 0;
class CircuitOpenError extends Error {
    constructor() {
        super("clob circuit open");
    }
}
async function fetchJson(url, timeoutMs = 2000) {
    const now = Date.now();
    // Breaker open → fail fast, but let a single probe through after the cooldown.
    if (cbOpenUntil > now)
        throw new CircuitOpenError();
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const r = await fetch(url, { headers: { accept: "application/json" }, signal: ctrl.signal });
        if (!r.ok)
            throw new Error(`CLOB ${r.status}`);
        const json = await r.json();
        cbConsecutiveFails = 0; // success → reset
        cbOpenUntil = 0;
        return json;
    }
    catch (e) {
        if (!(e instanceof CircuitOpenError)) {
            cbConsecutiveFails += 1;
            if (cbConsecutiveFails >= CB_FAIL_THRESHOLD)
                cbOpenUntil = Date.now() + CB_COOLDOWN_MS;
        }
        throw e;
    }
    finally {
        clearTimeout(t);
    }
}
async function getLiveMidpoint(tokenId) {
    const now = Date.now();
    const hit = midCache.get(tokenId);
    if (hit && hit.exp > now)
        return { ok: true, data: hit.v };
    try {
        const j = await fetchJson(`${CLOB}/midpoint?token_id=${encodeURIComponent(tokenId)}`);
        const mid = Number(j?.mid ?? j?.midpoint);
        if (!Number.isFinite(mid) || mid <= 0 || mid >= 1) {
            return { ok: false, error: `bad midpoint ${j?.mid}` };
        }
        midCache.set(tokenId, { v: mid, exp: now + 2000 });
        // Record to rolling history for σ computation (M6b)
        const hist = midHistory.get(tokenId) ?? [];
        hist.push(mid);
        if (hist.length > SIGMA_WINDOW)
            hist.shift();
        midHistory.set(tokenId, hist);
        return { ok: true, data: mid };
    }
    catch (e) {
        return { ok: false, error: e.message };
    }
}
async function getLiveBook(tokenId) {
    const now = Date.now();
    const hit = bookCache.get(tokenId);
    if (hit && hit.exp > now)
        return { ok: true, data: hit.v };
    try {
        const j = await fetchJson(`${CLOB}/book?token_id=${encodeURIComponent(tokenId)}`);
        const bids = (Array.isArray(j?.bids) ? j.bids : [])
            .map((b) => ({ price: Number(b.price), size: Number(b.size) }))
            .filter((r) => Number.isFinite(r.price) && Number.isFinite(r.size) && r.size > 0)
            .sort((a, b) => b.price - a.price);
        const asks = (Array.isArray(j?.asks) ? j.asks : [])
            .map((a) => ({ price: Number(a.price), size: Number(a.size) }))
            .filter((r) => Number.isFinite(r.price) && Number.isFinite(r.size) && r.size > 0)
            .sort((a, b) => a.price - b.price);
        const bestBid = bids[0]?.price ?? 0;
        const bestAsk = asks[0]?.price ?? 0;
        if (bestBid <= 0 || bestAsk <= 0)
            return { ok: false, error: "empty book" };
        // M1 staleness guard: refuse to trade against a book whose server-side
        // timestamp is far in the past. Polymarket returns `timestamp` in ms.
        // Widened to 120 s and only trips on OLD books (a future-dated ts means the
        // LOCAL clock is behind — harmless — so we never reject on `now - ts < 0`),
        // so ordinary clock skew doesn't nuke every fresh book.
        const ts = Number(j?.timestamp) || now;
        if (now - ts > 120000)
            return { ok: false, error: `stale book (${Math.round((now - ts) / 1000)}s old)` };
        const midpoint = (bestBid + bestAsk) / 2;
        const book = {
            bids,
            asks,
            bestBid,
            bestAsk,
            midpoint: +midpoint.toFixed(4),
            spread: +(bestAsk - bestBid).toFixed(4),
            ts,
        };
        bookCache.set(tokenId, { v: book, exp: now + 1000 });
        return { ok: true, data: book };
    }
    catch (e) {
        return { ok: false, error: e.message };
    }
}
/** Build a plausible 2-level order book around a midpoint.
 *  PAPER-ONLY fallback: used by the paper engine when the live Polymarket book
 *  can't be fetched (network / geo-block / stale) so the simulation keeps
 *  running and generating volume. NEVER used by live trading — real on-chain
 *  orders must only ever match against the real book. */
function synthBookFromMid(mid, tick = 0.01) {
    const t = tick > 0 ? tick : 0.01;
    const half = Math.max(t, 0.01);
    const m = Math.min(0.99, Math.max(0.01, Number.isFinite(mid) && mid > 0 ? mid : 0.5));
    const bestBid = +Math.max(t, m - half).toFixed(4);
    const bestAsk = +Math.min(1 - t, Math.max(bestBid + t, m + half)).toFixed(4);
    const size = 100000; // deep so paper simulateFill always completes
    const bids = [
        { price: bestBid, size },
        { price: +Math.max(t, bestBid - t).toFixed(4), size },
    ];
    const asks = [
        { price: bestAsk, size },
        { price: +Math.min(1 - t, bestAsk + t).toFixed(4), size },
    ];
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
async function getTickSize(tokenId) {
    const now = Date.now();
    const hit = tickCache.get(tokenId);
    if (hit && hit.exp > now)
        return hit.v;
    try {
        const j = await fetchJson(`${CLOB}/tick-size?token_id=${encodeURIComponent(tokenId)}`, 3000);
        const t = Number(j?.minimum_tick_size ?? j?.tick_size ?? 0.01);
        const v = Number.isFinite(t) && t > 0 ? t : 0.01;
        tickCache.set(tokenId, { v, exp: now + 60000 });
        return v;
    }
    catch {
        return 0.01;
    }
}
function snapToTick(price, tick) {
    if (tick <= 0)
        return +price.toFixed(4);
    const snapped = Math.round(price / tick) * tick;
    // Polymarket prices live in (0,1); keep at least one tick from extremes
    const min = tick;
    const max = 1 - tick;
    return +Math.min(Math.max(snapped, min), max).toFixed(6);
}
/** Round DOWN to the nearest discrete tick (used for passive BUY pricing
 *  so we never inadvertently round into the ask). Clamped to (tick, 1-tick). */
function floorToTick(price, tick) {
    if (tick <= 0)
        return +price.toFixed(4);
    // +1e-9 before flooring so a price already ON a tick boundary snaps to itself
    // instead of dropping a tick (IEEE-754: 0.025/0.001 = 24.9999996 → floor 24).
    const snapped = Math.floor(price / tick + 1e-9) * tick;
    const min = tick;
    const max = 1 - tick;
    return +Math.min(Math.max(snapped, min), max).toFixed(6);
}
/** Round UP to the nearest discrete tick (used for SELL floors so a
 *  profitable exit target can never be rounded down into a losing fill). */
function ceilToTick(price, tick) {
    if (tick <= 0)
        return +price.toFixed(4);
    const snapped = Math.ceil(price / tick) * tick;
    const min = tick;
    const max = 1 - tick;
    return +Math.min(Math.max(snapped, min), max).toFixed(6);
}
