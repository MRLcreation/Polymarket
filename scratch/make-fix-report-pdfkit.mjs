import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import PDFDocument from "pdfkit";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outPath = path.join(root, "PolyBoot-Fixes-Report.pdf");

const doc = new PDFDocument({
  size: "LETTER",
  margins: { top: 48, bottom: 48, left: 52, right: 52 },
  info: {
    Title: "PolyBoot Fix Report",
    Author: "PolyBoot / Grok",
    Subject: "Paper + Live trading fixes summary",
  },
});

const stream = fs.createWriteStream(outPath);
doc.pipe(stream);

const ink = "#0f172a";
const muted = "#475569";
const accent = "#2563eb";
const ok = "#15803d";
const warn = "#b45309";

function hr() {
  doc
    .moveTo(doc.page.margins.left, doc.y + 4)
    .lineTo(doc.page.width - doc.page.margins.right, doc.y + 4)
    .strokeColor("#e2e8f0")
    .lineWidth(1)
    .stroke();
  doc.moveDown(0.8);
}

function ensureSpace(h = 80) {
  if (doc.y + h > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
  }
}

function h1(t) {
  doc.fillColor(ink).font("Helvetica-Bold").fontSize(20).text(t);
  doc.moveDown(0.3);
}

function h2(t) {
  ensureSpace(60);
  doc.moveDown(0.4);
  doc.fillColor(accent).font("Helvetica-Bold").fontSize(13).text(t);
  doc.moveDown(0.25);
}

function h3(t) {
  ensureSpace(40);
  doc.fillColor(ink).font("Helvetica-Bold").fontSize(11).text(t);
  doc.moveDown(0.15);
}

function p(t) {
  doc.fillColor(muted).font("Helvetica").fontSize(10).text(t, { align: "left", lineGap: 2 });
  doc.moveDown(0.2);
}

function bullet(t) {
  ensureSpace(28);
  const x = doc.page.margins.left;
  const w = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  doc.fillColor(accent).font("Helvetica").fontSize(10).text("•", x, doc.y, { continued: false, width: 12 });
  const y = doc.y - 12;
  doc.fillColor(muted).font("Helvetica").fontSize(10).text(t, x + 14, y, { width: w - 14, lineGap: 2 });
  doc.moveDown(0.15);
}

function badge(label, color) {
  const w = doc.widthOfString(label) + 14;
  const h = 16;
  const x = doc.x;
  const y = doc.y;
  doc.roundedRect(x, y, w, h, 4).fill(color);
  doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(8).text(label, x + 7, y + 4);
  doc.fillColor(ink);
  doc.y = y;
  doc.x = x + w + 8;
}

// ── Cover header ──
doc.rect(0, 0, doc.page.width, 92).fill("#0f172a");
doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(22).text("PolyBoot — Fix Report", 52, 28);
doc.fillColor("#94a3b8").font("Helvetica").fontSize(10)
  .text("Paper + Live trading · End-to-end backend & UI fixes", 52, 56);
doc.fillColor("#64748b").fontSize(9)
  .text(`Generated ${new Date().toISOString().slice(0, 19).replace("T", " ")} UTC  ·  Project: poly (Last work)`, 52, 72);

doc.y = 110;
doc.fillColor(muted).font("Helvetica").fontSize(9)
  .text("Supabase project: cvkhceslxlcmufpucmpg  ·  Local app: http://localhost:8080");
doc.moveDown(0.6);
hr();

// ── Sections ──
h2("1. Paper trading showed $0");
h3("Root cause");
p("Client SELECT on wallets included rewards_usdc. That column was never GRANTed to authenticated after column-level lockdown. Postgres returned permission denied → portfolio query failed → UI $0 even though DB cash was funded (paper ~$10k/$5k; learner equity ~$30k).");
h3("Fixed");
bullet("Server fetchMyPortfolio + listMyWallets (service role, user-scoped)");
bullet("usePortfolio / dashboard use server path instead of broken client SELECT");
bullet("Removed ungranted rewards_usdc from fragile browser queries");
bullet("Backfilled paper seed when cash > 0 but starting balance was 0");
bullet("scripts/repair-wallets-grants.sql + migration for permanent GRANT");

h2("2. Imported wallet missing on /wallets");
h3("Root cause");
p("Imported live wallet was owned by another login (e.g. learner@polyboot.test). Other Gmail accounts only saw paper. Re-import blocked: address already linked.");
h3("Fixed");
bullet("Import reclaim with private key → attaches wallet to current login");
bullet("Idempotent import if you already own the address");
bullet("LIVE / IMPORTED / WATCH / PAPER badges; live wallets sorted first");
bullet("Banner when account has only paper wallets");
bullet("Server wallet list so column grants cannot hide rows");

h2("3. Live Trading Readiness failures");
h3("Root causes (real CLOB — no mocks)");
bullet("App ledger $0 while CLOB had ~$0.98 pUSD on imported EOA");
bullet("Min threshold $1.00 failed your ~$0.98 balance");
bullet("Probed demo EOAs first (fake $100 ledger / CLOB $0)");
bullet("Bot started / Eligible require engine_running = true");
bullet("CLOB API creds more reliable via SDK createOrDeriveApiKey");
h3("Fixed");
bullet("Probe all live key wallets; prefer imported over generated demos");
bullet("Sync balance_usdc from real CLOB; clear fake demo ledger when CLOB is $0");
bullet("MIN live collateral $0.50 for readiness/eligibility");
bullet("startLiveTradingEngines / stopLiveTradingEngines server functions");
bullet("Start Live Bot on readiness card; Live Start uses server path");
bullet("Eligible detail shows real blockers (not only “See blockers”)");
bullet(".env.example: POLYMARKET_FUNDER_ADDRESS + SIGNATURE_TYPE");

h2("4. Vite parse error (bot-preflight-card.tsx)");
p("Missing comma in steps array + nested ternaries broke oxc. Rewrote with plain variables and a valid array.");

h2("5. Paper ↔ Live top bar not switching fast");
h3("Root cause");
p("Nested TradingModeProvider on dashboard desynced ModeToggle from the top WalletBalancePill.");
h3("Fixed");
bullet("Single TradingModeProvider in authenticated layout");
bullet("ModeToggle in top bar next to balance");
bullet("Prefetch paper + live portfolios for instant cache switch");
bullet("Top pill colors switch with mode (Paper vs Live)");

ensureSpace(120);
h2("6. Still manual (not pure code)");
bullet("Press Start Live Bot if engine_running is false");
bullet("Fund real CLOB pUSD — demo Live Demo Wallet $100 is NOT venue cash");
bullet("Optional: POLYMARKET_FUNDER_ADDRESS + POLYMARKET_SIGNATURE_TYPE=3 in .env (restart dev)");
bullet("Optional: scripts/ensure-live-wallet-columns.sql in Supabase SQL Editor");
bullet("Optional: scripts/repair-wallets-grants.sql for permanent rewards_usdc GRANT");

h2("7. Test accounts");
p("learner@polyboot.test  /  LearnPoly123!   — app test account (live “my wallet” + paper)");
p("Gmail accounts use your Google password. Wallets page only shows wallets for the signed-in email.");

h2("8. Key files");
const files = [
  "src/lib/portfolio.functions.ts",
  "src/hooks/use-portfolio.ts",
  "src/lib/wallet.functions.ts",
  "src/lib/live-trading.functions.ts",
  "src/lib/polymarket-live.server.ts",
  "src/components/live-readiness-card.tsx",
  "src/components/bot-preflight-card.tsx",
  "src/components/app-shell.tsx",
  "src/hooks/use-trading-mode.tsx",
  "src/routes/_authenticated/index.tsx",
  "scripts/repair-wallets-grants.sql",
];
for (const f of files) bullet(f);

h2("9. One-line summary");
doc.fillColor(ink).font("Helvetica-Bold").fontSize(10)
  .text(
    "Fixed paper $0 (grants), missing imported wallet, live readiness/CLOB/start, build error, and Paper/Live top-bar sync. Funding + Start bot + optional deposit-wallet env still require your account.",
    { lineGap: 3 },
  );

doc.moveDown(1.2);
hr();
doc.fillColor("#94a3b8").font("Helvetica").fontSize(8)
  .text("PolyBoot Fix Report · For learning / E2E verification · Do not commit secrets");

doc.end();

await new Promise((res, rej) => {
  stream.on("finish", res);
  stream.on("error", rej);
});

const st = fs.statSync(outPath);
console.log("Wrote", outPath);
console.log("Bytes", st.size);
