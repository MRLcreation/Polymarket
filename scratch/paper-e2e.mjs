/**
 * Paper trading E2E harness (no Supabase service role required).
 * Exercises the same economic path as runSimplePaperTick against LIVE
 * Polymarket Gamma + CLOB data:
 *   markets → books → buildDnQuotes → strictCross simulateFill → pair cost
 *   → never-lose exit check → multi-tick volume/PnL summary
 */
import { strict as assert } from "node:assert";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GAMMA = "https://gamma-api.polymarket.com/markets";
const CLOB = "https://clob.polymarket.com";
const LOCAL_GAMMA = join(__dirname, "gamma-markets.json");

// ── Pure copies of production rules (keep in sync with paper-tick-simple) ─
const PAIR_MAKER_MAX = 1.01;
const MIN_QTY = 5;
const MAKER_MAX_SPREAD = 0.06;
const PAIR_NOTIONAL = 50; // $ per pair for sim

function floorToTick(price, tick) {
  if (!(tick > 0)) return price;
  const d = Math.round(1 / tick);
  return Math.floor(price * d + 1e-9) / d;
}

function nearTouchDepth(book, levels = 3) {
  let depth = 0;
  for (let i = 0; i < Math.min(levels, book.asks.length); i++) depth += book.asks[i].size;
  return depth;
}

function parseBook(raw) {
  const bids = (raw.bids ?? [])
    .map((r) => ({ price: Number(r.price), size: Number(r.size) }))
    .filter((r) => r.price > 0 && r.size > 0)
    .sort((a, b) => b.price - a.price);
  const asks = (raw.asks ?? [])
    .map((r) => ({ price: Number(r.price), size: Number(r.size) }))
    .filter((r) => r.price > 0 && r.size > 0)
    .sort((a, b) => a.price - b.price);
  const bestBid = bids[0]?.price ?? 0;
  const bestAsk = asks[0]?.price ?? 0;
  const midpoint = bestBid > 0 && bestAsk > 0 ? +((bestBid + bestAsk) / 2).toFixed(6) : 0;
  const spread = bestBid > 0 && bestAsk > 0 ? +(bestAsk - bestBid).toFixed(6) : 0;
  return { bids, asks, bestBid, bestAsk, midpoint, spread, ts: Date.now() };
}

function computeDnLegPrice(book, tick, maxSpread) {
  if (!book || book.bestBid <= 0 || book.bestAsk <= 0 || tick <= 0) return null;
  const bookSpread = book.bestAsk - book.bestBid;
  if (bookSpread < tick - 1e-9) return null;
  const offset = Math.min(maxSpread, bookSpread) / 2;
  if (offset <= 0) return null;
  let buyPrice = floorToTick(book.midpoint - offset, tick);
  if (buyPrice < book.bestBid) buyPrice = floorToTick(book.bestBid, tick);
  if (buyPrice > book.bestBid) buyPrice = floorToTick(book.bestBid, tick);
  if (buyPrice <= 0 || buyPrice >= book.bestAsk) return null;
  return buyPrice;
}

function buildDnQuotes({ yesId, noId, bookYes, bookNo, tickYes, tickNo, maxSpread, notional, maxPairPrice }) {
  if (!yesId || !noId || yesId === noId) return [];
  const pYes = computeDnLegPrice(bookYes, tickYes, maxSpread);
  const pNo = computeDnLegPrice(bookNo, tickNo, maxSpread);
  if (pYes == null || pNo == null) return [];
  if (pYes + pNo >= maxPairPrice) return [];
  const budgetQty = Math.round(notional / Math.max(pYes + pNo, 0.001));
  const depthCap = Math.floor(Math.min(nearTouchDepth(bookYes), nearTouchDepth(bookNo)));
  const qty = +Math.min(budgetQty, depthCap).toFixed(2);
  if (qty < MIN_QTY) return [];
  return [
    { side: "BUY", outcome: "YES", token_id: yesId, price: pYes, size: qty },
    { side: "BUY", outcome: "NO", token_id: noId, price: pNo, size: qty },
  ];
}

/** strictCross: BUY fills only when ask < limit (trades THROUGH the bid). */
function simulateFillStrictCross({ limitPrice, size, book }) {
  let remaining = size;
  let cost = 0;
  let filled = 0;
  const slices = [];
  for (const lvl of book.asks) {
    if (remaining <= 1e-9) break;
    if (!(lvl.price < limitPrice - 1e-12)) continue; // strict
    const take = Math.min(remaining, lvl.size);
    slices.push({ price: lvl.price, size: take });
    cost += take * lvl.price;
    filled += take;
    remaining -= take;
  }
  return {
    filledSize: +filled.toFixed(4),
    vwap: filled > 0 ? +(cost / filled).toFixed(6) : 0,
    slices,
  };
}

async function fetchJson(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { accept: "application/json" }, signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

async function getBook(tokenId) {
  const raw = await fetchJson(`${CLOB}/book?token_id=${encodeURIComponent(tokenId)}`);
  return parseBook(raw);
}

async function getTick(tokenId) {
  try {
    const j = await fetchJson(`${CLOB}/tick-size?token_id=${encodeURIComponent(tokenId)}`);
    const ts = Number(j?.minimum_tick_size ?? j?.tick_size ?? 0.01);
    return ts > 0 ? ts : 0.01;
  } catch {
    return 0.01;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Report ───────────────────────────────────────────────────────────────
const report = {
  steps: [],
  ok: true,
  stats: {
    marketsFetched: 0,
    marketsWithTokens: 0,
    booksOk: 0,
    booksFail: 0,
    quoteAttempts: 0,
    pairsQuoted: 0,
    pairsRejectedPairPrice: 0,
    pairsRejectedDepth: 0,
    makerFills: 0,
    completeSets: 0,
    exitEligible: 0,
    exitHeldBelowCost: 0,
    totalVolume: 0,
    theoreticalEdge: 0,
  },
};

function step(name, pass, detail) {
  report.steps.push({ name, pass, detail });
  if (!pass) report.ok = false;
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  console.log("=== PAPER TRADING E2E (live Polymarket books) ===\n");

  // 1) Gamma markets (prefer local snapshot if Node TLS/geo blocks Gamma)
  let gamma;
  try {
    if (existsSync(LOCAL_GAMMA)) {
      gamma = JSON.parse(readFileSync(LOCAL_GAMMA, "utf8"));
      assert.ok(Array.isArray(gamma) && gamma.length > 0, "empty local gamma file");
      report.stats.marketsFetched = gamma.length;
      step("Load Gamma markets", true, `${gamma.length} markets from local snapshot`);
    } else {
      gamma = await fetchJson(
        `${GAMMA}?limit=40&offset=0&active=true&closed=false&order=volume24hr&ascending=false`,
      );
      assert.ok(Array.isArray(gamma) && gamma.length > 0, "no markets");
      report.stats.marketsFetched = gamma.length;
      step("Fetch Gamma markets", true, `${gamma.length} active markets`);
    }
  } catch (e) {
    step("Load/Fetch Gamma markets", false, String(e.message ?? e));
    return finish();
  }

  // 2) Parse binary markets with clob tokens
  const markets = [];
  for (const m of gamma) {
    let tokens = [];
    try {
      tokens = JSON.parse(m.clobTokenIds || "[]");
    } catch {
      tokens = [];
    }
    if (!Array.isArray(tokens) || tokens.length < 2) continue;
    if (m.acceptingOrders === false) continue;
    markets.push({
      name: m.question || m.slug || m.id,
      yesId: String(tokens[0]),
      noId: String(tokens[1]),
      volume: Number(m.volume24hr ?? 0),
      rewardsMinSize: Number(m.rewardsMinSize ?? MIN_QTY) || MIN_QTY,
      rewardsMaxSpread: Number(m.rewardsMaxSpread ?? MAKER_MAX_SPREAD) || MAKER_MAX_SPREAD,
    });
  }
  report.stats.marketsWithTokens = markets.length;
  step("Parse CLOB token pairs", markets.length > 0, `${markets.length} binary markets with tokens`);

  // 3) CLOB time
  try {
    const t = await fetchJson(`${CLOB}/time`);
    step("CLOB reachable", true, `server time ${t}`);
  } catch (e) {
    step("CLOB reachable", false, String(e.message ?? e));
    return finish();
  }

  // 4) Paper wallet sim state
  let cash = 10_000;
  const startingCash = cash;
  /** @type {Array<{name:string, qty:number, costYes:number, costNo:number, pYes:number, pNo:number}>} */
  const positions = [];
  const tradeLog = [];

  // 5) Multi-tick: scan markets, quote, fill, exit check
  const TICKS = 3;
  const SCAN = Math.min(12, markets.length);

  for (let tick = 1; tick <= TICKS; tick++) {
    console.log(`\n--- Paper tick ${tick}/${TICKS} (cash=$${cash.toFixed(2)}) ---`);
    let tickQuoted = 0;
    let tickFills = 0;

    for (let i = 0; i < SCAN; i++) {
      const m = markets[(i + (tick - 1) * 3) % markets.length];
      report.stats.quoteAttempts++;

      let bookYes, bookNo, tickYes, tickNo;
      try {
        [bookYes, bookNo, tickYes, tickNo] = await Promise.all([
          getBook(m.yesId),
          getBook(m.noId),
          getTick(m.yesId),
          getTick(m.noId),
        ]);
        report.stats.booksOk += 2;
      } catch (e) {
        report.stats.booksFail++;
        continue;
      }

      if (bookYes.bestBid <= 0 || bookNo.bestBid <= 0) continue;

      const maxSpread = Math.max(0.01, Math.min(MAKER_MAX_SPREAD, m.rewardsMaxSpread || MAKER_MAX_SPREAD));
      const quotes = buildDnQuotes({
        yesId: m.yesId,
        noId: m.noId,
        bookYes,
        bookNo,
        tickYes,
        tickNo,
        maxSpread,
        notional: Math.min(PAIR_NOTIONAL, cash * 0.1),
        maxPairPrice: 0.999, // paper relaxed never-lose ceiling
      });

      if (quotes.length === 0) {
        // diagnose
        const pY = computeDnLegPrice(bookYes, tickYes, maxSpread);
        const pN = computeDnLegPrice(bookNo, tickNo, maxSpread);
        if (pY != null && pN != null && pY + pN >= 0.999) report.stats.pairsRejectedPairPrice++;
        else report.stats.pairsRejectedDepth++;
        continue;
      }

      report.stats.pairsQuoted++;
      tickQuoted++;
      const [qYes, qNo] = quotes;
      const pairCost = qYes.price + qNo.price;
      assert.ok(pairCost < 0.999, "pair cost must be never-lose");
      assert.equal(qYes.size, qNo.size, "equal leg qty");

      // Maker fill simulation (strictCross). Most ticks: no immediate fill
      // (healthy — true maker). For E2E we also test forced "book walks through".
      const fillYes = simulateFillStrictCross({
        limitPrice: qYes.price,
        size: qYes.size,
        book: bookYes,
      });
      const fillNo = simulateFillStrictCross({
        limitPrice: qNo.price,
        size: qNo.size,
        book: bookNo,
      });

      // Synthetic "market walks into us" stress: construct a book that trades through
      // only for E2E path coverage on first quoted market of tick 1.
      if (tick === 1 && tickQuoted === 1) {
        const stressYes = {
          ...bookYes,
          asks: [{ price: +(qYes.price - tickYes).toFixed(6), size: qYes.size }, ...bookYes.asks],
        };
        const stressNo = {
          ...bookNo,
          asks: [{ price: +(qNo.price - tickNo).toFixed(6), size: qNo.size }, ...bookNo.asks],
        };
        const fY = simulateFillStrictCross({ limitPrice: qYes.price, size: qYes.size, book: stressYes });
        const fN = simulateFillStrictCross({ limitPrice: qNo.price, size: qNo.size, book: stressNo });
        if (fY.filledSize >= MIN_QTY && fN.filledSize >= MIN_QTY) {
          const qty = Math.min(fY.filledSize, fN.filledSize);
          const costYes = fY.vwap * qty;
          const costNo = fN.vwap * qty;
          const total = costYes + costNo;
          cash -= total;
          report.stats.makerFills += 2;
          report.stats.completeSets++;
          report.stats.totalVolume += total;
          report.stats.theoreticalEdge += qty * (1 - fY.vwap - fN.vwap);
          positions.push({
            name: m.name.slice(0, 60),
            qty,
            costYes: fY.vwap,
            costNo: fN.vwap,
            pYes: fY.vwap,
            pNo: fN.vwap,
          });
          tradeLog.push({
            type: "ENTRY",
            name: m.name.slice(0, 50),
            qty,
            pairCost: +(fY.vwap + fN.vwap).toFixed(4),
            edge: +((1 - fY.vwap - fN.vwap) * qty).toFixed(4),
          });
          tickFills += 2;
        }
      }

      // Natural strictCross fills (usually zero for passive quotes — expected)
      if (fillYes.filledSize > 0 || fillNo.filledSize > 0) {
        report.stats.makerFills += (fillYes.filledSize > 0 ? 1 : 0) + (fillNo.filledSize > 0 ? 1 : 0);
      }

      // EXIT check: complete set sellable if bidYes+bidNo >= cost
      if (positions.length > 0) {
        const pos = positions[0];
        const bidSum = bookYes.bestBid + bookNo.bestBid;
        const cost = pos.costYes + pos.costNo;
        if (bidSum + 1e-9 >= cost) {
          report.stats.exitEligible++;
          // Take profit (paper never-lose exit)
          if (tick === TICKS && positions.length) {
            const proceeds = bidSum * pos.qty;
            const entryCost = cost * pos.qty;
            cash += proceeds;
            report.stats.totalVolume += proceeds;
            tradeLog.push({
              type: "EXIT",
              name: pos.name,
              qty: pos.qty,
              entryCost: +entryCost.toFixed(4),
              proceeds: +proceeds.toFixed(4),
              pnl: +(proceeds - entryCost).toFixed(4),
            });
            positions.shift();
          }
        } else {
          report.stats.exitHeldBelowCost++;
        }
      }

      await sleep(80); // be polite to public APIs
    }

    console.log(`  tick summary: quoted=${tickQuoted} stressFills=${tickFills} cash=$${cash.toFixed(2)}`);
  }

  // 6) Assertions on engine safety
  try {
    assert.ok(report.stats.pairsQuoted > 0 || report.stats.pairsRejectedPairPrice > 0, "scanned markets");
    step(
      "DN quote engine ran on live books",
      true,
      `quoted=${report.stats.pairsQuoted} rejectedPair=${report.stats.pairsRejectedPairPrice} rejectedDepth=${report.stats.pairsRejectedDepth}`,
    );
  } catch (e) {
    step("DN quote engine ran on live books", false, String(e.message ?? e));
  }

  try {
    // Unit: strictCross never fills at-touch
    const book = {
      bids: [{ price: 0.48, size: 100 }],
      asks: [{ price: 0.5, size: 100 }],
      bestBid: 0.48,
      bestAsk: 0.5,
      midpoint: 0.49,
      spread: 0.02,
      ts: 0,
    };
    const atTouch = simulateFillStrictCross({ limitPrice: 0.5, size: 10, book });
    assert.equal(atTouch.filledSize, 0, "at-touch must not fill");
    const through = simulateFillStrictCross({
      limitPrice: 0.5,
      size: 10,
      book: { ...book, asks: [{ price: 0.49, size: 10 }] },
    });
    assert.ok(through.filledSize > 0, "through must fill");
    step("strictCross fill model", true, "at-touch=0, through>0");
  } catch (e) {
    step("strictCross fill model", false, String(e.message ?? e));
  }

  try {
    assert.ok(report.stats.completeSets >= 1, "need at least one stress complete set");
    step(
      "Complete-set entry (stress walk-through)",
      true,
      `${report.stats.completeSets} sets, edge≈$${report.stats.theoreticalEdge.toFixed(4)}`,
    );
  } catch (e) {
    step("Complete-set entry (stress walk-through)", false, String(e.message ?? e));
  }

  const pnl = cash - startingCash + positions.reduce((s, p) => s + p.qty * (p.costYes + p.costNo), 0);
  // mark inventory at cost for MTM-neutral check of accounting
  step(
    "Wallet accounting consistent",
    cash > 0 && cash <= startingCash + 1,
    `start=$${startingCash.toFixed(2)} cash=$${cash.toFixed(2)} openPos=${positions.length} volume=$${report.stats.totalVolume.toFixed(2)}`,
  );

  // never-lose: every entry pair cost < 1
  const bad = tradeLog.filter((t) => t.type === "ENTRY" && t.pairCost >= 1);
  step("Never-lose entry costs", bad.length === 0, bad.length === 0 ? "all entries pairCost < 1.00" : `${bad.length} bad`);

  console.log("\n── Trade log ──");
  for (const t of tradeLog) console.log(JSON.stringify(t));

  console.log("\n── Stats ──");
  console.log(JSON.stringify(report.stats, null, 2));

  finish();
}

function finish() {
  console.log("\n=== SUMMARY ===");
  const passed = report.steps.filter((s) => s.pass).length;
  const failed = report.steps.filter((s) => !s.pass).length;
  console.log(`steps: ${passed} passed, ${failed} failed`);
  console.log(report.ok ? "PAPER E2E: PASS" : "PAPER E2E: FAIL");
  process.exit(report.ok ? 0 : 1);
}

main().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
