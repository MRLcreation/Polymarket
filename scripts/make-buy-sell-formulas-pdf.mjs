/**
 * Client PDF: Buy/Sell formulas + full process
 * node scripts/make-buy-sell-formulas-pdf.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import PDFDocument from "pdfkit";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outPath = path.join(root, "PolyBoot-Buy-Sell-Formulas-Full-Process.pdf");

const doc = new PDFDocument({
  size: "LETTER",
  margins: { top: 46, bottom: 48, left: 48, right: 48 },
  info: {
    Title: "PolyBoot Buy/Sell — Formulas & Full Process",
    Author: "Polymarket Liquidity Suite / PolyBoot",
    Subject: "Mathematical formulas and end-to-end working process for client delivery",
  },
});
const stream = fs.createWriteStream(outPath);
doc.pipe(stream);

const ink = "#0f172a";
const muted = "#475569";
const accent = "#5b21b6";
const ok = "#15803d";
const boxBg = "#f8fafc";
const line = "#e2e8f0";

function ensure(h = 64) {
  if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
}
function hr() {
  doc
    .moveTo(doc.page.margins.left, doc.y + 2)
    .lineTo(doc.page.width - doc.page.margins.right, doc.y + 2)
    .strokeColor(line)
    .lineWidth(1)
    .stroke();
  doc.moveDown(0.55);
}
function h2(t) {
  ensure(48);
  doc.moveDown(0.25);
  doc.fillColor(accent).font("Helvetica-Bold").fontSize(12).text(t);
  doc.moveDown(0.15);
}
function h3(t) {
  ensure(32);
  doc.fillColor(ink).font("Helvetica-Bold").fontSize(10.2).text(t);
  doc.moveDown(0.08);
}
function p(t) {
  doc.fillColor(muted).font("Helvetica").fontSize(9.2).text(t, { lineGap: 2 });
  doc.moveDown(0.15);
}
function bullet(t) {
  ensure(22);
  const x = doc.page.margins.left;
  const w = doc.page.width - x - doc.page.margins.right;
  const y = doc.y;
  doc.fillColor(accent).font("Helvetica-Bold").fontSize(9.2).text("•", x, y, { width: 10 });
  doc.fillColor(muted).font("Helvetica").fontSize(9.2).text(t, x + 10, y, { width: w - 10, lineGap: 1.6 });
  doc.moveDown(0.08);
}
function formulaBox(lines) {
  ensure(18 + lines.length * 13);
  const x = doc.page.margins.left;
  const w = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const h = 10 + lines.length * 12;
  const y = doc.y;
  doc.roundedRect(x, y, w, h, 4).fill(boxBg);
  doc.roundedRect(x, y, w, h, 4).strokeColor("#c4b5fd").lineWidth(0.8).stroke();
  let yy = y + 6;
  for (const L of lines) {
    doc.fillColor(ink).font("Courier-Bold").fontSize(8.5).text(L, x + 8, yy, { width: w - 16 });
    yy += 12;
  }
  doc.y = y + h + 6;
}
function mono(t) {
  ensure(18);
  doc.fillColor(ink).font("Courier").fontSize(8).text(t, { lineGap: 1.1 });
  doc.moveDown(0.1);
}
function footer() {
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc
      .font("Helvetica")
      .fontSize(7.2)
      .fillColor("#94a3b8")
      .text(
        `PolyBoot · Buy/Sell Formulas & Full Process  ·  p.${i + 1}/${range.count}  ·  Client confidential`,
        doc.page.margins.left,
        doc.page.height - 26,
        {
          width: doc.page.width - doc.page.margins.left - doc.page.margins.right,
          align: "center",
        },
      );
  }
}

// Cover
doc.rect(0, 0, doc.page.width, 108).fill("#0f172a");
doc.fillColor("#fff").font("Helvetica-Bold").fontSize(18).text("PolyBoot", 48, 28);
doc.fillColor("#c4b5fd").font("Helvetica").fontSize(10).text("Polymarket Liquidity Suite", 48, 50);
doc
  .fillColor("#f1f5f9")
  .font("Helvetica-Bold")
  .fontSize(13)
  .text("Buy / Sell Algorithm — Formulas & Full Working Process", 48, 74);

doc.y = 126;
doc.fillColor(muted).font("Helvetica").fontSize(8.5).text(`Client delivery document · ${new Date().toISOString().slice(0, 10)}`);
doc.moveDown(0.45);
hr();

p(
  "This document is the complete client reference for how PolyBoot decides BUY and SELL: every major formula used in production code, and the full working process from Start Bot to fill, exit, and rewards. Covers Paper (practice) and Live (real CLOB).",
);

// §1
h2("1. Economic foundation");
bullet("Binary market: YES and NO tokens. Winner pays $1.00 per share; loser pays $0.");
bullet("A complete set (1 YES + 1 NO) is always worth $1.00 at resolution.");
formulaBox([
  "If Cost(YES + NO) < $1.00",
  "then ResolutionProfit = $1.00 - Cost   (either outcome wins)",
]);
bullet("Market-buying both asks usually costs > $1.00 (you pay the spread) and earns no LP rewards.");
bullet("PolyBoot is primarily a MAKER: passive BUY at the bid, fill when market trades into the quote.");

// §2
h2("2. Full working process (end to end)");
h3("2.1 Operator controls");
bullet("1) Sign in  2) Toggle Paper / Live  3) START BOT → engine_running = true");
bullet("4) Optional: close browser — server ticks continue on 24×7 host");
bullet("5) PAUSE / KILL → engine_running = false (+ cancel path as designed)");

h3("2.2 Backend tick loop");
mono("Every ~30s (live) / ~45s (paper):");
mono("  embedded bg-worker  OR  npm run worker  →  paper-tick / live-tick");

h3("2.3 Paper process (three phases per tick)");
formulaBox([
  "PHASE 0  RECONCILE  →  fill resting BUY if market crosses price",
  "PHASE 1  EXIT       →  SELL complete set if never-lose condition true",
  "PHASE 2  ENTRY      →  post new paired BUY YES + BUY NO maker quotes",
]);

h3("2.4 Live process (per tick)");
bullet("Select live key wallets with engine ON → read CLOB pUSD → pick markets");
bullet("Build DN or Directional post-only quotes → cancel stale → post CLOB");
bullet("Risk halt if exposure / daily loss breached → accrue farming credit row");

// §3 BUY formulas
h2("3. BUY algorithm — formulas");
h3("3.1 Book symbols");
formulaBox([
  "b = best bid     a = best ask     m = (a + b) / 2     s = a - b",
  "tick = min price step     s_max = rewards max spread     q_min = min size",
]);

h3("3.2 Passive BUY price (each leg YES / NO)");
formulaBox([
  "offset = min(s_max, s) / 2",
  "p_raw  = m - offset",
  "p_buy  = floorToTick(p_raw, tick)",
  "if p_buy < b:  p_buy = floorToTick(b, tick)     // join top of queue",
  "if p_buy > b:  p_buy = floorToTick(b, tick)     // never above best bid",
  "REJECT leg if: b<=0 or a<=0 or s < tick or p_buy<=0 or p_buy >= a",
]);
bullet("Both legs must succeed. If one fails → no pair quote (no naked DN).");

h3("3.3 Never-lose pair entry");
formulaBox([
  "p_Y = BUY price YES     p_N = BUY price NO",
  "ALLOW entry only if:   p_Y + p_N  <  P_max",
  "  P_max default ≈ 0.995   (paper may allow slightly tighter books)",
  "",
  "If equal qty q fills both legs:",
  "  Cost   = q * (p_Y + p_N)",
  "  Payout = q * 1.00   (YES wins OR NO wins)",
  "  Profit = q * (1 - p_Y - p_N)  >  0",
]);

h3("3.4 Position size");
formulaBox([
  "N = min(0.10 * cash,  500,  available_cash)     // pair notional $",
  "q_budget = round( N / (p_Y + p_N) )",
  "q_depth  = min( nearTouchDepth(YES), nearTouchDepth(NO) )",
  "q = min(q_budget, q_depth)",
  "require q >= q_min   else skip market",
  "",
  "Orders:  BUY YES @ p_Y size q     +     BUY NO @ p_N size q",
]);

h3("3.5 Live DN price form (helper)");
formulaBox([
  "YES_bid = p - h",
  "NO_bid  = (1 - p) - h",
  "h = half-spread (clamped by tick and rewards max spread)",
  "Size fitted to CLOB pUSD; postOnly GTC on Polymarket CLOB V2",
]);

// §4 FILL
h2("4. FILL algorithm (Paper reconcile) — when BUY becomes inventory");
formulaBox([
  "strictCross BUY fill:  ask_price  <  limit_price",
  "  (at-touch ask == limit does NOT fill — unknown queue ahead)",
  "",
  "Walk ask levels; take size; VWAP = sum(price*size) / sum(size)",
  "Settle only if:  filledSize * VWAP  <=  wallet_cash",
  "TTL: cancel unfilled remainder after ~90 seconds → re-quote next tick",
]);

// §5 SELL
h2("5. SELL algorithm — formulas");
h3("5.1 Complete set exit (never-lose)");
formulaBox([
  "q = min(qty_YES, qty_NO)",
  "Hold time >= 5 minutes before eligible",
  "C_pair = avgPrice_YES + avgPrice_NO     // cost of one set",
  "V_sell = bestBid_YES + bestBid_NO       // cash if sold now",
  "",
  "SELL both legs  IFF   V_sell  >=  C_pair",
  "else HOLD",
  "",
  "Profit = q * (V_sell - C_pair)  >=  0",
]);

h3("5.2 Orphan leg");
formulaBox([
  "SELL orphan leg  IFF   bestBid_leg  >=  avgPrice_leg",
  "else HOLD",
]);

h3("5.3 Live");
bullet("Default automation: maker BUY + cancel/replace + risk kill.");
bullet("Does not intentionally dump inventory below cost as a strategy.");
bullet("Manual Engine / market ticket can BUY or SELL anytime.");

// §6 Rewards
h2("6. Reward / farming formulas");
formulaBox([
  "s = a - b",
  "d = |m - p_true|",
  "S = max(0,  1 - (s / s_max)^2 )     // spread score",
  "Q = min(1,  min(q_b, q_a) / q_min ) // size score",
  "M = max(0,  1 - (d / s_max)^2 )     // mid score",
  "R_base = S * Q * M",
  "",
  "Delta-neutral inventory:  I = 1 - |w - 0.5| * 2     (peak at w=0.5)",
  "lambda = 1 (DN)  or  lambda_dir (directional)",
  "Extreme odds p<0.1 or p>0.9 → force DN, I=1, lambda=1",
  "",
  "R = R_base * I * lambda     (0 if not eligible)",
  "Eligible only if s <= s_max and sizes >= q_min (compliance)",
  "",
  "USD_tick = rate_per_day * (dt_seconds / 86400) * clamp(R, 0, 1.5)",
  "→ write rewards row + wallets.rewards_usdc   (Paper and Live same shape)",
]);

// §7 Risk
h2("7. Risk formulas (Live)");
formulaBox([
  "notional_i = size_i * price_i",
  "require sum(open notional) <= exposure_limit",
  "require day_pnl  >  -daily_loss_limit",
  "require open_orders_count <= order_cap",
  "require spendable_pUSD >= notional (after dust reserve ~$0.02)",
  "On critical breach: cancel open + engine_running = false",
]);

// §8 Example
h2("8. Numerical example");
p("YES: bid 0.42 / ask 0.44 · NO: bid 0.55 / ask 0.57 · Cash $1,000");
formulaBox([
  "Suppose p_Y=0.42, p_N=0.55  →  sum=0.97 < 0.995  → ENTRY OK",
  "N = min(100, 500, 1000) = 100",
  "q ≈ 100 / 0.97 ≈ 103 shares (then depth-capped)",
  "Cost if both fill = 103 * 0.97 ≈ $99.91",
  "Resolution value = 103 * 1.00 = $103.00   edge ≈ $3.09",
  "SELL later only if bid_Y + bid_N >= 0.97",
]);

// §9 Diagram
h2("9. Process diagram");
mono("START BOT → engine_running=true");
mono("     │");
mono("     ▼  (browser may close)");
mono("BACKEND TICK");
mono("     ├─ Paper: fill makers → never-lose SELL → new paired BUY quotes + rewards");
mono("     └─ Live:  risk → book → DN/Dir postOnly → CLOB → rewards row");
mono("     │");
mono("     ▼");
mono("DB: orders · trades · positions · rewards · cash");
mono("     │");
mono("     ▼");
mono("OPERATOR returns → dashboard / wallets / rewards audit");
mono("     │");
mono("     ▼");
mono("PAUSE / KILL → engines off");

// §10 Files
h2("10. Production code map");
mono("src/lib/dn-strategy.ts               BUY price + size formulas");
mono("src/lib/paper-tick-simple.server.ts  Paper phases 0 / 1 / 2");
mono("src/lib/paper-matcher.server.ts      strictCross fill model");
mono("src/lib/reward-engine.ts             R = S*Q*M*I*lambda");
mono("src/lib/reward-accrual.server.ts     USD farming credit");
mono("src/lib/live-trading.functions.ts    Live CLOB autopilot");
mono("src/lib/services.ts                 DN / Directional / Risk");
mono("src/lib/background-worker.server.ts Always-on without browser");

// §11 One-liner
h2("11. Client one-liners");
bullet("BUY = paired maker bids on YES+NO only when p_Y + p_N < 1.");
bullet("FILL = market must trade through the bid (paper strict-cross).");
bullet("SELL = complete set only when bid sum ≥ average cost (never-lose).");
bullet("REWARD = rate/day × time × quality score R.");
bullet("RUN = Start once; server ticks 24×7 if host stays online.");

hr();
doc.fillColor(ink).font("Helvetica-Bold").fontSize(9.5).text("End of document");
doc.moveDown(0.2);
p("Also available: docs/BUY-SELL-ALGORITHM-FORMULAS.md · PolyBoot-Offline-24x7-Trading-Guide.pdf · SETUP.md");

doc.flushPages();
footer();
doc.end();

await new Promise((res, rej) => {
  stream.on("finish", res);
  stream.on("error", rej);
});
console.log("Wrote", outPath);
