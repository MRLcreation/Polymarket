/**
 * Client PDF: Buy / Sell algorithm end-to-end
 * Usage: node scripts/make-buy-sell-algorithm-pdf.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import PDFDocument from "pdfkit";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outPath = path.join(root, "PolyBoot-Buy-Sell-Algorithm-E2E-Guide.pdf");

const doc = new PDFDocument({
  size: "LETTER",
  margins: { top: 48, bottom: 50, left: 50, right: 50 },
  info: {
    Title: "PolyBoot Buy/Sell Algorithm — End to End",
    Author: "Polymarket Liquidity Suite / PolyBoot",
    Subject: "Client explanation of paper + live trading algorithms",
  },
});
const stream = fs.createWriteStream(outPath);
doc.pipe(stream);

const ink = "#0f172a";
const muted = "#475569";
const accent = "#5b21b6";
const ok = "#15803d";
const warn = "#b45309";
const line = "#e2e8f0";

function ensure(h = 70) {
  if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
}
function hr() {
  doc
    .moveTo(doc.page.margins.left, doc.y + 3)
    .lineTo(doc.page.width - doc.page.margins.right, doc.y + 3)
    .strokeColor(line)
    .lineWidth(1)
    .stroke();
  doc.moveDown(0.65);
}
function h2(t) {
  ensure(52);
  doc.moveDown(0.3);
  doc.fillColor(accent).font("Helvetica-Bold").fontSize(12).text(t);
  doc.moveDown(0.18);
}
function h3(t) {
  ensure(34);
  doc.fillColor(ink).font("Helvetica-Bold").fontSize(10.5).text(t);
  doc.moveDown(0.1);
}
function p(t) {
  doc.fillColor(muted).font("Helvetica").fontSize(9.4).text(t, { lineGap: 2.1 });
  doc.moveDown(0.18);
}
function bullet(t) {
  ensure(24);
  const x = doc.page.margins.left;
  const w = doc.page.width - x - doc.page.margins.right;
  const y = doc.y;
  doc.fillColor(accent).font("Helvetica-Bold").fontSize(9.4).text("•", x, y, { width: 11 });
  doc.fillColor(muted).font("Helvetica").fontSize(9.4).text(t, x + 11, y, { width: w - 11, lineGap: 1.8 });
  doc.moveDown(0.1);
}
function code(t) {
  ensure(22);
  doc.fillColor(ink).font("Courier").fontSize(8).text(t, { lineGap: 1.2 });
  doc.moveDown(0.12);
}
function step(n, title, body) {
  ensure(48);
  doc.fillColor(accent).font("Helvetica-Bold").fontSize(10).text(`Step ${n} — ${title}`);
  doc.moveDown(0.08);
  p(body);
}
function footer() {
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc
      .font("Helvetica")
      .fontSize(7.5)
      .fillColor("#94a3b8")
      .text(
        `PolyBoot · Buy/Sell Algorithm E2E  ·  Page ${i + 1} of ${range.count}  ·  Client confidential`,
        doc.page.margins.left,
        doc.page.height - 28,
        {
          width: doc.page.width - doc.page.margins.left - doc.page.margins.right,
          align: "center",
        },
      );
  }
}

// Cover
doc.rect(0, 0, doc.page.width, 112).fill("#0f172a");
doc.fillColor("#fff").font("Helvetica-Bold").fontSize(20).text("PolyBoot", 50, 32);
doc.fillColor("#c4b5fd").font("Helvetica").fontSize(10.5).text("Polymarket Liquidity Suite", 50, 56);
doc
  .fillColor("#e2e8f0")
  .font("Helvetica-Bold")
  .fontSize(13)
  .text("Buy / Sell Algorithm — End to End Client Guide", 50, 78);

doc.y = 132;
doc.fillColor(muted).font("Helvetica").fontSize(9).text(`Generated: ${new Date().toISOString().slice(0, 10)}`);
doc.moveDown(0.5);
hr();

p(
  "This guide explains, in plain language, how PolyBoot decides when to BUY and when to SELL — from the moment the operator presses Start until an order is filled, rewards are counted, and the position is exited. It covers both Paper mode (practice ledger + real Polymarket prices) and Live mode (real CLOB money).",
);

// 1
h2("1. Big picture — what the bot is trying to do");
bullet(
  "Polymarket markets are binary: YES and NO tokens. At resolution, a complete YES+NO set is worth $1.00.",
);
bullet(
  "If you buy YES and NO for less than $1.00 total, you can profit at resolution or when you sell the set back.",
);
bullet(
  "Buying both sides at the market ASK usually costs more than $1.00 (you pay the spread) and does not earn liquidity rewards.",
);
bullet(
  "PolyBoot’s main algorithm is a MAKER: it posts passive BUY limits at/near the BID so the market trades into it — earning spread + farming rewards instead of paying the spread.",
);
bullet(
  "Default strategy is Delta-Neutral (DN): buy equal size of YES and NO so direction risk is balanced.",
);

// 2
h2("2. Modes: Paper vs Live (same logic, different fill venue)");
h3("Paper");
bullet("Real Polymarket order books for prices.");
bullet("Orders, fills, and cash live in the app ledger (not on-chain).");
bullet("Used to practice and farm reward scores safely.");
h3("Live");
bullet("Same Start/Stop flag (engine_running) and similar quote ideas.");
bullet("Orders go to the real Polymarket CLOB when wallet has key + funder + pUSD.");
bullet("If CLOB cash is $0, the bot still runs offline but reports a clear funding error — it does not invent money.");

// 3
h2("3. Who starts the algorithm");
step(
  1,
  "Operator signs in",
  "Dashboard / Engine / Strategy screens. Header chooses Paper or Live (scopes wallets).",
);
step(
  2,
  "Operator presses Start bot",
  "Database flag strategy_settings.engine_running = true for that wallet. No code change needed mid-flight.",
);
step(
  3,
  "Backend ticks forever (browser optional)",
  "Embedded background worker (~30–45s) and/or npm run worker call paper-tick / live-tick. Closing the browser does not stop engines while the server host is up.",
);
step(
  4,
  "Operator presses Pause / Kill",
  "engine_running = false; open orders cancelled per kill/pause design. Offline window does not require the browser to stay open.",
);

// 4 Paper algorithm E2E
h2("4. Paper algorithm — end to end (each tick)");
p(
  "Source of truth: src/lib/paper-tick-simple.server.ts + src/lib/dn-strategy.ts. One tick runs three phases in order.",
);

h3("Phase 0 — RECONCILE (fill resting BUY orders)");
bullet("Load all open paper BUY orders for the user’s paper wallets.");
bullet("For each order, load the live book for that token.");
bullet(
  "Conservative fill rule (strictCross): a resting BUY fills only when the market’s ASK trades strictly through the limit price (honest maker fill).",
);
bullet("If filled: debit paper cash, credit position, write trade via settle RPC, count maker fill.");
bullet("If not fully filled after ~90 seconds (QUOTE_TTL): cancel and allow re-quote next tick at the new bid.");

h3("Phase 1 — EXIT / SELL (never-lose take-profit)");
bullet("Look at open positions. Prefer complete sets (both YES and NO quantity).");
bullet("Hold at least ~5 minutes (MIN_HOLD_MS) before a set becomes sell-eligible.");
bullet(
  "SELL only when realizable value (YES best bid + NO best bid) ≥ average buy cost of the pair. Never sell the set below cost.",
);
bullet("Exit sells both legs together (same qty) as taker at the bid when the never-lose condition holds.");
bullet("Orphan leg (only YES or only NO): sell only if bid ≥ that leg’s avg cost; otherwise hold.");

h3("Phase 2 — ENTRY / BUY (delta-neutral maker quotes)");
bullet("Pick markets ranked by rewards_daily_rate (farming first), with real CLOB books.");
bullet("Skip markets where the wallet already has a position or resting order.");
bullet(
  "Build two paired BUY quotes with buildDnQuotes: equal size YES + NO, prices at/near each side’s best bid, never crossing the ask.",
);
bullet(
  "Safety: only when bidYES + bidNO is under the pair ceiling (never-lose entry). Size ~10% of cash per pair (capped).",
);
bullet("Post resting Open BUY limits (not instant market buys). Fills happen later in Phase 0.");
bullet(
  "After a successful pair quote: accrue estimated farming reward to rewards table + wallets.rewards_usdc (visibility).",
);

h3("Paper BUY/SELL summary table");
code("BUY  = passive maker BUY YES + BUY NO (paired, equal size)");
code("FILL = only when market trades through your bid (strictCross)");
code("SELL = never-lose exit when YES_bid + NO_bid ≥ pair cost");
code("HOLD = if exit would lose money or hold timer not met");

// 5 DN math
h2("5. Delta-neutral quote builder (how BUY prices are chosen)");
p("Source: src/lib/dn-strategy.ts — pure math, unit-tested.");
bullet("For each outcome (YES, NO), read live book: bestBid, bestAsk, midpoint, depth.");
bullet("Refuse bad books: missing bids/asks, crossed or sub-tick spreads.");
bullet("Passive BUY price ≈ midpoint − half(min(rewardMaxSpread, bookSpread)), snapped to tick.");
bullet("Improve to join best bid if we would sit behind the queue forever.");
bullet("Never price at or above best ask (would cross / take).");
bullet("Both legs must succeed; if one fails, cancel the other — never leave a naked one-sided DN quote.");
bullet("Equal share size on both legs so inventory is balanced if both fill.");

// 6 Live algorithm
h2("6. Live algorithm — end to end");
p("Source: src/lib/live-trading.functions.ts + strategy helpers in src/lib/services.ts.");

h3("Layers (as implemented)");
bullet("L2 Market data: live sorted book + reward min size / max spread per market.");
bullet("L3 Strategy: Delta-Neutral (50/50 YES+NO BUY) or Directional (100% one side), with extreme-odds override.");
bullet("L4 Order manager: post-only GTC maker orders on CLOB; cancel-and-replace when mid drifts.");
bullet("L5 Risk: exposure / daily loss / order caps → cancel all + halt engine on critical breach.");

h3("Live tick sequence");
step(1, "Select eligible wallets", "Live, active, has encrypted key, engine_running=true. Decrypt key server-side only.");
step(2, "Read CLOB balance", "Authoritative pUSD on funder. If $0, report clear error and skip place (no fake cash).");
step(3, "Pick markets", "Prefer reward-eligible markets whose min notional fits spendable cash.");
step(4, "Build quotes", "DN: two BUY legs (YES + NO) at bid-side prices; Directional: one side. Size from cash, venue min, strategy targets.");
step(5, "Cancel stale", "Existing live orders that drifted past threshold are cancelled on CLOB + DB.");
step(6, "Post orders", "createOrder + postOrder(postOnly=true) on Polymarket CLOB V2. Persist external_id and status.");
step(7, "Rewards visibility", "On successful quote, same farming accrual path as paper (estimated credit + tick row).");
step(8, "Risk halt", "If limits breached: cancel open, set engine_running false.");

h3("Live BUY vs SELL in practice");
bullet("Primary live automation places maker BUY (post-only) to earn rewards / build inventory.");
bullet("SELL / flatten appears via cancel-replace, risk kill, and strategy rebalance paths — not reckless market dumps.");
bullet("Manual SELL/BUY also available on Engine ticket / market pages for operator overrides.");

// 7 Manual ticket
h2("7. Manual buy/sell (operator ticket)");
bullet("Engine page / market detail: choose market, wallet, YES/NO, BUY/SELL, price, size.");
bullet("Paper header → paper place path (ledger). Live header → real CLOB placeTrade.");
bullet("Manual path does not require engine_running; bot path does.");

// 8 Flow diagram
h2("8. End-to-end flow diagram");
code("START BOT (UI) → engine_running = true");
code("        │");
code("        ▼");
code("  BACKEND TICK (browser can be closed)");
code("        │");
code("        ├─► Paper: Phase0 fill makers → Phase1 SELL if profit → Phase2 BUY quotes");
code("        │");
code("        └─► Live: risk check → book → DN/Dir quotes → CLOB postOnly → rewards row");
code("        │");
code("        ▼");
code("  DB: orders · trades · positions · rewards · wallets.cash / rewards_usdc");
code("        │");
code("        ▼");
code("  OPERATOR RETURNS → Dashboard / Rewards / Wallets show results");
code("        │");
code("        ▼");
code("  PAUSE / KILL → engine_running = false (+ cancel open as designed)");

// 9 Controls
h2("9. Knobs the client can change");
bullet("Header Paper / Live — which wallets and engines are in scope.");
bullet("Start / Pause bot — master on/off per wallet.");
bullet("Strategy page — mode (delta_neutral / directional), size targets, exposure & loss limits.");
bullet("Risk page — kill switch, posture, limits.");
bullet("Reward markets — ranking by rewards_daily_rate; quote inside rewardsMaxSpread / min size.");
bullet("Always-on backend — embedded worker or npm run worker for 24×7 without browser.");

// 10 Safety rules
h2("10. Built-in safety rules (why it is not “random buy/sell”)");
bullet("Never-lose entry: do not pay more than ~$1 for a YES+NO set as maker.");
bullet("Never-lose exit: do not sell a complete set below its average cost.");
bullet("No naked DN: both legs or neither.");
bullet("Post-only / passive intent on live makers (avoid accidental taker fees when configured).");
bullet("Cash and exposure caps every tick.");
bullet("TTL cancel of stale quotes so prices follow the market.");
bullet("Live places nothing if CLOB pUSD is zero — fails loud, not silent.");

// 11 Mapping to files
h2("11. Code map (for technical review)");
code("src/lib/paper-tick-simple.server.ts   Paper tick phases 0/1/2");
code("src/lib/dn-strategy.ts               Paired BUY quote math");
code("src/lib/paper-matcher.server.ts      strictCross fill simulation");
code("src/lib/live-trading.functions.ts    Live CLOB autopilot");
code("src/lib/services.ts                 DN / Directional / Risk classes");
code("src/lib/reward-accrual.server.ts     Farming credit paper+live");
code("src/lib/background-worker.server.ts Always-on ticks without browser");
code("src/routes/api/public/paper-tick.ts  Cron paper entry");
code("src/routes/api/public/live-tick.ts   Cron live entry");

// 12 Client FAQ
h2("12. Client FAQ");
h3("Does the bot market-buy randomly?");
p("No. Default path is maker BUY quotes at the bid on reward markets, with hard never-lose pair rules.");
h3("When does it sell?");
p("Paper: when a complete set can be sold for at least what it cost, after a short hold. Live: risk/rebalance/cancel-replace and operator ticket; not forced under-cost dumps.");
h3("Paper vs live numbers?");
p("Paper is a ledger simulation with real books. Live is real money on Polymarket when funded. Reward UI shape is the same; venue payout still depends on Polymarket.");
h3("Browser closed?");
p("Yes — after Start, backend ticks keep the algorithm running on a 24×7 host. See PolyBoot-Offline-24x7-Trading-Guide.pdf.");

hr();
doc.fillColor(ink).font("Helvetica-Bold").fontSize(10).text("End of Buy/Sell Algorithm Guide");
doc.moveDown(0.25);
p(
  "Companion docs: PolyBoot-Offline-24x7-Trading-Guide.pdf · SETUP.md · README.md · Rewards farming guide.",
);

doc.flushPages();
footer();
doc.end();

await new Promise((res, rej) => {
  stream.on("finish", res);
  stream.on("error", rej);
});
console.log("Wrote", outPath);
