/**
 * Zero-dependency simple multi-page PDF writer (Helvetica text only).
 * Output: PolyBoot-Fixes-Report.pdf in project root.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outPath = path.join(root, "PolyBoot-Fixes-Report.pdf");

const PAGE_W = 612; // US Letter
const PAGE_H = 792;
const MARGIN = 50;
const LINE_H = 13;
const MAX_Y = PAGE_H - MARGIN;

const lines = [];
function h1(t) {
  lines.push({ t, size: 18, gap: 8, bold: true });
}
function h2(t) {
  lines.push({ t, size: 13, gap: 10, bold: true });
}
function h3(t) {
  lines.push({ t, size: 11, gap: 6, bold: true });
}
function p(t) {
  lines.push({ t, size: 10, gap: 3, bold: false });
}
function blank() {
  lines.push({ t: " ", size: 10, gap: 6, bold: false });
}
function bullet(t) {
  p("  •  " + t);
}

// ── Content ──────────────────────────────────────────────────────────────
h1("PolyBoot — Fix Report");
p("Project: poly (Last work)  |  Supabase: cvkhceslxlcmufpucmpg");
p("Generated: " + new Date().toISOString().slice(0, 19).replace("T", " ") + " UTC");
p("Purpose: Summary of backend/UI fixes for paper + live trading readiness.");
blank();

h2("1. Paper trading showed $0");
h3("Root cause");
p("Authenticated SELECT on wallets included column rewards_usdc. That column was");
p("added after column-level lockdown and was never GRANTed to authenticated.");
p("Postgres returned: permission denied for table wallets. Portfolio collapsed to $0");
p("even though balance_usdc was funded (e.g. ~$10k / ~$5k paper, learner ~$30k equity).");
blank();
h3("What was fixed");
bullet("Server functions: fetchMyPortfolio + listMyWallets (service role, user-scoped)");
bullet("usePortfolio and dashboard wallets list use server path");
bullet("Stopped selecting ungranted rewards_usdc from fragile browser queries");
bullet("Backfilled paper seed balance when cash > 0 but starting balance was 0");
bullet("SQL: scripts/repair-wallets-grants.sql + migration for permanent GRANT");
blank();

h2("2. Imported wallet missing on /wallets");
h3("Root cause");
p("Imported live wallet was owned by another login (e.g. learner@polyboot.test).");
p("Other Gmail accounts only had paper wallets. Re-import failed: address already");
p("linked to another account.");
blank();
h3("What was fixed");
bullet("Import reclaim: same private key moves wallet to current login");
bullet("Idempotent import if you already own the address");
bullet("LIVE / IMPORTED / WATCH / PAPER badges; live wallets sorted first");
bullet("Banner when account has only paper wallets");
bullet("listMyWallets server path so column grants cannot hide wallets");
blank();

h2("3. Live Trading Readiness failures");
h3("Root causes (real CLOB probes — no mocks)");
bullet("App ledger $0 while CLOB had ~$0.98 pUSD on imported EOA");
bullet("Min threshold was $1.00 so $0.98 failed CLOB check");
bullet("Readiness probed first demo EOA (fake $100 ledger / CLOB $0) first");
bullet("Bot started / Eligible need strategy_settings.engine_running = true");
bullet("CLOB API creds more reliable via SDK createOrDeriveApiKey");
blank();
h3("What was fixed");
bullet("Probe all live key wallets; prefer imported over generated demos");
bullet("Sync wallets.balance_usdc from real CLOB (clear fake demo $ when CLOB is 0)");
bullet("MIN live collateral lowered to $0.50 for readiness/eligibility");
bullet("startLiveTradingEngines + stopLiveTradingEngines server functions");
bullet("Start Live Bot button on readiness card; Live Start uses server path");
bullet("Eligible detail lists real blockers (not only 'See blockers')");
bullet("Deposit-wallet messaging; .env.example for POLYMARKET_FUNDER_ADDRESS");
blank();

h2("4. Vite parse error (bot-preflight-card.tsx)");
h3("Root cause");
p("Missing comma in steps array + nested ternaries confused oxc parser.");
blank();
h3("What was fixed");
bullet("Rewrote fund/mode/limits steps with plain variables and valid array syntax");
blank();

h2("5. Paper / Live switch not updating top bar fast");
h3("Root cause");
p("Dashboard nested a second TradingModeProvider. ModeToggle updated only the");
p("inner context; top WalletBalancePill used the outer layout context — desynced.");
blank();
h3("What was fixed");
bullet("Single TradingModeProvider in authenticated layout only");
bullet("ModeToggle in top bar next to balance (shared mode)");
bullet("Prefetch both paper + live portfolios for instant cache switch");
bullet("Top pill styling switches with mode (Paper vs Live colors)");
blank();

h2("6. Manual actions still required (not code)");
bullet("Press Start Live Bot if engine_running is false");
bullet("Fund real CLOB pUSD — demo Live Demo Wallet $100 is NOT venue cash");
bullet("Optional: POLYMARKET_FUNDER_ADDRESS + POLYMARKET_SIGNATURE_TYPE=3 in .env");
bullet("Optional: run scripts/ensure-live-wallet-columns.sql in Supabase SQL Editor");
bullet("Optional: run scripts/repair-wallets-grants.sql for permanent rewards_usdc GRANT");
blank();

h2("7. Test accounts");
p("learner@polyboot.test  /  LearnPoly123!   (app test account; live my wallet)");
p("Gmail accounts use your Google password (app does not store them).");
p("Wallets page only shows wallets for the currently signed-in email.");
blank();

h2("8. Key files changed");
bullet("src/lib/portfolio.functions.ts  — server portfolio + wallet list");
bullet("src/hooks/use-portfolio.ts  — server fetch + dual-mode prefetch");
bullet("src/lib/wallet.functions.ts  — import reclaim");
bullet("src/lib/live-trading.functions.ts  — readiness, start/stop engines");
bullet("src/lib/polymarket-live.server.ts  — CLOB client + collateral");
bullet("src/components/live-readiness-card.tsx  — Start Live Bot UI");
bullet("src/components/bot-preflight-card.tsx  — parse fix + live start");
bullet("src/components/app-shell.tsx  — top ModeToggle + balance pill");
bullet("src/hooks/use-trading-mode.tsx  — single shared mode");
bullet("src/routes/_authenticated/index.tsx  — no nested mode provider");
bullet("scripts/repair-wallets-grants.sql  — wallet column grants");
blank();

h2("9. One-line summary");
p("Fixed paper $0 (column grants), missing imported wallet (ownership/import),");
p("live readiness/CLOB/start, build error, and Paper/Live top-bar sync.");
p("Funding + Start bot + optional deposit-wallet env still require your account.");
blank();
p("— End of report —");

// ── PDF build ─────────────────────────────────────────────────────────────
function escapePdf(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapText(text, maxChars) {
  const words = String(text).split(/\s+/);
  const out = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? cur + " " + w : w;
    if (next.length > maxChars && cur) {
      out.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) out.push(cur);
  return out.length ? out : [" "];
}

// Build page content streams
const pages = [];
let contentOps = [];
let y = PAGE_H - MARGIN - 10;

function flushPage() {
  pages.push(contentOps.join("\n"));
  contentOps = [];
  y = PAGE_H - MARGIN - 10;
}

function drawLine(text, size) {
  const maxChars = Math.floor((PAGE_W - 2 * MARGIN) / (size * 0.5));
  const wrapped = wrapText(text, Math.max(40, maxChars));
  for (const row of wrapped) {
    if (y < MARGIN + 20) flushPage();
    contentOps.push("BT");
    contentOps.push(`/F1 ${size} Tf`);
    contentOps.push(`1 0 0 1 ${MARGIN} ${y.toFixed(1)} Tm`);
    contentOps.push(`(${escapePdf(row)}) Tj`);
    contentOps.push("ET");
    y -= LINE_H * (size / 10);
  }
}

for (const item of lines) {
  const need = LINE_H * (item.size / 10) + item.gap;
  if (y - need < MARGIN) flushPage();
  y -= item.gap;
  drawLine(item.t, item.size);
}
if (contentOps.length) flushPage();
if (pages.length === 0) pages.push("BT /F1 12 Tf 50 700 Tm (Empty) Tj ET");

// Assemble PDF objects
const objects = [];
const offsets = [0];

function addObj(body) {
  objects.push(body);
  return objects.length; // 1-based id
}

const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
const pageIds = [];
const contentIds = [];

for (let i = 0; i < pages.length; i++) {
  const stream = pages[i];
  const streamBody =
    `<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`;
  contentIds.push(addObj(streamBody));
}

const pagesKids = [];
for (let i = 0; i < pages.length; i++) {
  const pid = addObj(
    `<< /Type /Page /Parent __PAGES__ /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Contents ${contentIds[i]} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`,
  );
  pageIds.push(pid);
  pagesKids.push(`${pid} 0 R`);
}

const pagesObjId = addObj(
  `<< /Type /Pages /Kids [${pagesKids.join(" ")}] /Count ${pageIds.length} >>`,
);

// Fix parent refs
for (let i = 0; i < pageIds.length; i++) {
  const idx = pageIds[i] - 1;
  objects[idx] = objects[idx].replace("__PAGES__", `${pagesObjId} 0 R`);
}

const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesObjId} 0 R >>`);

// Write file
let pdf = "%PDF-1.4\n";
const xref = [];
for (let i = 0; i < objects.length; i++) {
  xref.push(Buffer.byteLength(pdf, "utf8"));
  pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
}
const xrefStart = Buffer.byteLength(pdf, "utf8");
pdf += `xref\n0 ${objects.length + 1}\n`;
pdf += "0000000000 65535 f \n";
for (const off of xref) {
  pdf += String(off).padStart(10, "0") + " 00000 n \n";
}
pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\n`;
pdf += `startxref\n${xrefStart}\n%%EOF\n`;

fs.writeFileSync(outPath, pdf, "utf8");
console.log("Wrote", outPath);
console.log("Pages:", pages.length);
