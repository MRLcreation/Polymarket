/**
 * PolyBoot — Standalone Rewards Farming Guide
 * Delta-neutral YES/NO liquidity rewards (rate_per_day focus)
 *
 * Run:  node scripts/make-rewards-farming-guide.mjs
 *
 * Out:
 *   PolyBoot-Rewards-Farming-Guide.docx
 *   PolyBoot-Rewards-Farming-Guide.html          (self-contained, images embedded)
 *   PolyBoot-Rewards-Farming-Guide-SINGLE.html   (same)
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  PageBreak,
} from "docx";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "scripts", "out");
const screenDir = path.join(outDir, "guide-screens");
fs.mkdirSync(outDir, { recursive: true });

const BLUE = "1E3A8A";
const INK = "0F172A";
const MUTED = "334155";
const LIGHT = "F1F5F9";
const GREEN = "166534";
const WHITE = "FFFFFF";
const SOFT = "CBD5E1";
const ACCENT = "1D4ED8";
const TW = 9360;

const border = { style: BorderStyle.SINGLE, size: 6, color: SOFT };
const borders = { top: border, bottom: border, left: border, right: border };

function cell(text, w, opts = {}) {
  const { bold = false, fill = WHITE, color = INK, size = 18 } = opts;
  return new TableCell({
    borders,
    width: { size: w, type: WidthType.DXA },
    shading: { fill, type: ShadingType.CLEAR },
    margins: { top: 70, bottom: 70, left: 100, right: 100 },
    children: [
      new Paragraph({
        children: [
          new TextRun({ text: String(text), bold, font: "Calibri", size, color }),
        ],
      }),
    ],
  });
}

function table(rows, widths) {
  const cols = widths || rows[0].map(() => Math.floor(TW / rows[0].length));
  const sum = cols.reduce((a, b) => a + b, 0);
  if (sum !== TW) cols[cols.length - 1] += TW - sum;
  return new Table({
    width: { size: TW, type: WidthType.DXA },
    columnWidths: cols,
    rows: rows.map((r, i) =>
      new TableRow({
        children: r.map((val, j) =>
          cell(val, cols[j], {
            bold: i === 0 || j === 0,
            fill: i === 0 ? BLUE : j === 0 ? LIGHT : WHITE,
            color: i === 0 ? WHITE : INK,
            size: i === 0 ? 18 : 17,
          }),
        ),
      }),
    ),
  });
}

function h1(t) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    spacing: { before: 280, after: 140 },
    children: [new TextRun({ text: t, bold: true, font: "Calibri", size: 30, color: BLUE })],
  });
}
function h2(t) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 200, after: 90 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: "93C5FD", space: 3 } },
    children: [new TextRun({ text: t, bold: true, font: "Calibri", size: 24, color: INK })],
  });
}
function h3(t) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_3,
    spacing: { before: 140, after: 70 },
    children: [new TextRun({ text: t, bold: true, font: "Calibri", size: 20, color: ACCENT })],
  });
}
function p(t, opts = {}) {
  return new Paragraph({
    spacing: { after: 100, line: 276 },
    children: [
      new TextRun({
        text: t,
        font: "Calibri",
        size: opts.size || 20,
        color: opts.color || MUTED,
        bold: !!opts.bold,
        italics: !!opts.italics,
      }),
    ],
  });
}
function note(label, t, color, bg) {
  return new Paragraph({
    spacing: { before: 80, after: 120 },
    shading: { fill: bg, type: ShadingType.CLEAR },
    border: { left: { style: BorderStyle.SINGLE, size: 20, color, space: 6 } },
    children: [
      new TextRun({ text: `${label}: `, bold: true, font: "Calibri", size: 18, color }),
      new TextRun({ text: t, font: "Calibri", size: 18, color: INK }),
    ],
  });
}
function callout(t) {
  return note("Note", t, ACCENT, "EFF6FF");
}
function caution(t) {
  return note("Caution", t, "B91C1C", "FEF2F2");
}
function ops(t) {
  return note("Operations", t, GREEN, "F0FDF4");
}
function bullet(text) {
  return new Paragraph({
    numbering: { reference: "bullets", level: 0 },
    spacing: { after: 50, line: 270 },
    children: [new TextRun({ text, font: "Calibri", size: 19, color: MUTED })],
  });
}
function num(text) {
  return new Paragraph({
    numbering: { reference: "steps", level: 0 },
    spacing: { after: 55, line: 270 },
    children: [new TextRun({ text, font: "Calibri", size: 19, color: MUTED })],
  });
}
function spacer(after = 100) {
  return new Paragraph({ spacing: { after }, children: [] });
}
function pageBreak() {
  return new Paragraph({ children: [new PageBreak()] });
}
function caption(t) {
  return new Paragraph({
    spacing: { before: 60, after: 140 },
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({ text: t, font: "Calibri", size: 16, color: "64748B", italics: true }),
    ],
  });
}
function screenshot(id, captionText) {
  const file = path.join(screenDir, `${id}.png`);
  const nodes = [];
  if (fs.existsSync(file)) {
    nodes.push(
      new Paragraph({
        spacing: { before: 100, after: 40 },
        alignment: AlignmentType.CENTER,
        children: [
          new ImageRun({
            type: "png",
            data: fs.readFileSync(file),
            transformation: { width: 560, height: 340 },
            altText: { title: id, description: captionText || id, name: id },
          }),
        ],
      }),
    );
    nodes.push(caption(captionText || id));
  } else {
    nodes.push(callout(`Screenshot ${id}.png missing — run capture-guide-screens.mjs`));
  }
  return nodes;
}

const children = [];

// Cover
children.push(spacer(420));
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({ text: "POLYBOOT", bold: true, font: "Calibri", size: 44, color: BLUE }),
    ],
  }),
);
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 120 },
    children: [
      new TextRun({
        text: "Rewards Farming Guide",
        bold: true,
        font: "Calibri",
        size: 34,
        color: INK,
      }),
    ],
  }),
);
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 140 },
    children: [
      new TextRun({
        text: "Delta-Neutral YES / NO Liquidity Rewards",
        font: "Calibri",
        size: 22,
        color: MUTED,
        italics: true,
      }),
    ],
  }),
);
children.push(spacer(120));
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({
        text: "rate_per_day targeting  ·  balanced sets  ·  maker quoting  ·  paper & live",
        font: "Calibri",
        size: 18,
        color: MUTED,
      }),
    ],
  }),
);
children.push(spacer(100));
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({
        text: "Standalone playbook  ·  Polymarket Liquidity Suite v4.2",
        font: "Calibri",
        size: 17,
        color: "64748B",
      }),
    ],
  }),
);
children.push(pageBreak());

// Ch 1
children.push(h1("1. Purpose of this book"));
children.push(
  p(
    "This standalone guide covers only rewards farming: how PolyBoot targets Polymarket liquidity rewards using a delta-neutral YES+NO system. It is the product’s primary trading thesis — not directional prediction.",
  ),
);
children.push(
  p(
    "Reference rewards board (sorted by daily rate): https://polymarket.com/rewards?id=rate_per_day&desc=true",
  ),
);
children.push(
  table(
    [
      ["Item", "Detail"],
      ["Strategy default", "delta_neutral"],
      ["Market ranking metric", "rewards_daily_rate (= Polymarket rate_per_day)"],
      ["Core structure", "Equal-quantity BUY YES + BUY NO (complete set)"],
      ["Style", "Maker (rest on bid), not taker both asks"],
      ["Companion full guide", "PolyBoot-Client-Operations-Guide (all pages)"],
    ],
    [3000, 6360],
  ),
);

// Ch 2
children.push(h2("2. Product thesis"));
children.push(
  bullet("Farm liquidity rewards on markets that pay the highest rate_per_day."),
);
children.push(
  bullet("Keep market risk near-neutral by holding balanced YES and NO quantities."),
);
children.push(
  bullet("Enter only when the pair cost is below ~$1 so a completed set is never-lose at resolution."),
);
children.push(
  bullet("Stay inside each market’s rewards max spread and min size so quotes can be eligible."),
);
children.push(
  caution(
    "Directional mode exists for advanced use. Rewards farming should run in delta_neutral unless the desk explicitly chooses directional risk.",
  ),
);

children.push(pageBreak());
children.push(h1("3. How Polymarket rewards relate to PolyBoot"));
children.push(
  table(
    [
      ["Polymarket concept", "PolyBoot field / behavior"],
      ["rate_per_day (rewards page sort)", "markets.rewards_daily_rate; ORDER BY DESC"],
      ["Reward-eligible markets", "rewards_enabled = true from CLOB sampling feed"],
      ["Max spread / min size rules", "rewards_max_spread, rewards_min_size"],
      ["Two-sided liquidity", "buildDnQuotes → YES + NO maker BUYs"],
      ["Inventory balance", "reward-engine inventory weight w ≈ 0.5 in DN mode"],
    ],
    [3600, 5760],
  ),
);
children.push(
  ops(
    "Gamma market sync alone does not always expose daily reward rate. PolyBoot pulls the CLOB sampling-markets feed (syncRewardMarketsFromClob) as the authoritative rate source.",
  ),
);

// Ch 4
children.push(h1("4. End-to-end farming pipeline"));
children.push(num("Ingest: syncRewardMarketsFromClob reads CLOB sampling-markets (rates, min size, max spread, YES/NO tokens)."));
children.push(num("Store: upsert public.markets with rewards_daily_rate, rewards_enabled, token IDs, constraints."));
children.push(num("Arm: Bot Rules → mode delta_neutral, engine_running ON (Paper or Live toggle as appropriate)."));
children.push(num("Select: engine loads Active markets with both tokens, ordered by rewards_daily_rate DESC."));
children.push(num("Quote: buildDnQuotes posts equal-size BUY YES and BUY NO at maker prices; skip if either leg fails."));
children.push(num("Gate: only when pYes + pNo is under the pair ceiling (~0.995–0.999 / maker max)."));
children.push(num("Settle: fills go through fill_trade_and_settle → orders, trades, positions, cash."));
children.push(num("Score: reward-engine evaluates spread, size, mid distance, inventory balance, eligibility."));
children.push(num("Exit (paper simple path): hold complete sets; sell both legs when bids cover cost — never below cost."));

children.push(h2("Pipeline diagram"));
children.push(
  p(
    "1) CLOB reward feed  →  2) markets.rewards_daily_rate  →  3) rank DESC  →  4) buildDnQuotes(YES,NO)  →  5) maker fills  →  6) settle RPC  →  7) reward score / audit  →  8) pair exit when profitable",
    { size: 18 },
  ),
);

children.push(pageBreak());
children.push(h1("5. YES / NO neutral math"));
children.push(
  p(
    "A binary market has two outcome tokens. Buy quantity Q of YES at pYes and Q of NO at pNo.",
  ),
);
children.push(bullet("Set cost = Q × (pYes + pNo)"));
children.push(bullet("At resolution, exactly one side pays $1 per share → payout = Q × $1"));
children.push(bullet("If pYes + pNo < 1, profit = Q × (1 − pYes − pNo) no matter which side wins"));
children.push(
  p(
    "That is set farming / merge-edge logic. It is not a bet on the event outcome. Equal quantity is required: 50/50 capital split on unequal prices is not the same as equal token quantity and can lose on the favorite side.",
  ),
);
children.push(
  caution(
    "If either YES or NO quote fails circuit breakers, buildDnQuotes returns no orders. The system refuses naked single-leg DN exposure.",
  ),
);

// Ch 6
children.push(h1("6. Implementation map"));
children.push(
  table(
    [
      ["Layer", "File / route", "Responsibility"],
      ["Reward ingest", "src/lib/reward-markets.server.ts", "sampling-markets → rewards_daily_rate"],
      ["Paper farming tick", "src/lib/paper-tick-simple.server.ts", "Rate DESC selection; maker DN entry/exit"],
      ["Quote builder", "src/lib/dn-strategy.ts", "Equal-qty YES+NO BUY quotes + depth/pair caps"],
      ["Reward math", "src/lib/reward-engine.ts", "delta_neutral score, eligibility, extreme-odds force"],
      ["Live autopilot", "src/lib/live-trading.functions.ts", "Default mode delta_neutral on live wallets"],
      ["Strategy API", "src/lib/api.functions.ts", "mode: delta_neutral | directional"],
      ["UI rules", "/strategy", "Mode, limits, engine ON/OFF"],
      ["UI cockpit", "/", "Start/stop bots, portfolio, kill"],
      ["UI engine desk", "/engine", "Manual tickets / cancel"],
      ["UI scoring", "/reward-engine", "Ticks, midpoints, recording"],
      ["UI audit", "/rewards", "Historical rewards ledger"],
      ["UI markets", "/markets", "Discovery (engine ranks by rate when synced)"],
    ],
    [2200, 3400, 3760],
  ),
);

children.push(pageBreak());
children.push(h1("7. Screens in the farming workflow"));

const farmScreens = [
  {
    id: "strategy",
    title: "Bot Rules — arm delta_neutral",
    text: "Set mode to delta_neutral, configure daily loss / exposure / order caps and volume knobs, then set engine_running ON. This is the policy surface for farming.",
  },
  {
    id: "dashboard",
    title: "Bot Dashboard — operate & monitor",
    text: "Start/pause bots, watch equity, free cash, risk utilization, positions, orders, fills. Use kill switch if exposure misbehaves.",
  },
  {
    id: "reward-engine",
    title: "Reward Engine — score & eligibility",
    text: "Inspect reward scoring inputs (mid, spread, size, inventory). Use before scaling Live size.",
  },
  {
    id: "rewards",
    title: "Rewards Audit — history",
    text: "Historical reward rows and charts for compliance and performance review.",
  },
  {
    id: "markets",
    title: "Markets — venue discovery",
    text: "Browse Polymarket events. Engine prioritization still uses rewards_daily_rate when the reward feed has synced.",
  },
  {
    id: "engine",
    title: "Live Engine — discretionary desk",
    text: "Manual place/cancel when you need human override alongside autopilot farming.",
  },
  {
    id: "risk",
    title: "Risk Controls — emergency",
    text: "Firm kill switch and risk posture. Mandatory before Live capital scaling.",
  },
  {
    id: "wallets",
    title: "Wallets — capital & keys",
    text: "Paper wallets for practice farming; live wallets with encrypted keys and optional CLOB funder/signature config.",
  },
];

for (const s of farmScreens) {
  children.push(h2(s.title));
  children.push(...screenshot(s.id, `Figure — ${s.title}`));
  children.push(p(s.text));
}

children.push(pageBreak());
children.push(h1("8. Operator runbook"));
children.push(h2("8.1 Paper farming (mandatory first)"));
children.push(num("Open app → toggle PAPER."));
children.push(num("Bot Rules → mode Delta Neutral → tight limits → engine ON."));
children.push(num("Dashboard → start paper bot if required; wait for ticks."));
children.push(num("Confirm markets show rewards_daily_rate (or re-trigger sync via paper tick)."));
children.push(num("Verify paired YES+NO activity / positions on the same market."));
children.push(num("Reward Engine → review eligibility signals."));
children.push(num("Risk → execute kill drill; confirm engines idle."));

children.push(h2("8.2 Live farming (production)"));
children.push(num("Complete Paper path successfully."));
children.push(num("Toggle LIVE → Wallets: generate/import live wallet; fund pUSD/deposit path."));
children.push(num("Optional: set funder_address + signature_type for CLOB V2 deposit wallets."));
children.push(num("Bot Rules: delta_neutral, conservative limits, engine ON."));
children.push(num("Monitor Dashboard + Risk continuously on first sessions."));
children.push(num("Scale size only after fill quality and cancel reliability are proven."));
children.push(num("End of session: pause engines, cancel residuals, reconcile."));

children.push(h2("8.3 Incident matrix"));
children.push(
  table(
    [
      ["Symptom", "Immediate", "Follow-up"],
      ["No reward rates on markets", "Force paper tick / reward sync", "Check CLOB sampling-markets reachability"],
      ["Only one side fills", "Pause engine; review open orders", "DN builder should avoid naked entries — audit exceptions"],
      ["Set cost ≥ $1", "Engine should skip; cancel if needed", "Tighten maxPairPrice / books"],
      ["Runaway size", "Kill switch", "Lower order_cap / deploy_fraction"],
      ["Cancel failures (Live)", "Cancel-all + kill", "Diagnostics / CLOB connectivity"],
    ],
    [2800, 3000, 3560],
  ),
);

children.push(pageBreak());
children.push(h1("9. Paper vs Live (farming only)"));
children.push(
  table(
    [
      ["Dimension", "Paper", "Live"],
      ["Market ranking", "rewards_daily_rate DESC when synced", "Same ranking + real CLOB"],
      ["YES+NO pairing", "Simulated maker fills on live books", "Real CLOB posts when funded"],
      ["Polymarket reward USD", "Not paid — methodology only", "Paid only if real quotes qualify"],
      ["Ledger", "Full DB audit trail", "Full DB + CLOB/on-chain identifiers"],
      ["Keys", "Not required for starter paper", "Encrypted private keys server-side"],
    ],
    [2600, 3380, 3380],
  ),
);

children.push(h1("10. Glossary"));
children.push(
  table(
    [
      ["Term", "Definition"],
      ["rate_per_day", "Polymarket rewards sort key; stored as rewards_daily_rate"],
      ["delta_neutral", "Balanced YES+NO set farming mode (default)"],
      ["buildDnQuotes", "Equal-qty dual-outcome maker quote builder"],
      ["Complete set", "Same quantity of YES and NO on one market"],
      ["Maker", "Resting limit liquidity (earn spread + rewards eligibility)"],
      ["Taker", "Crossing the book (often costs more; weaker for set farming)"],
      ["rewards_max_spread", "Max quote width allowed for reward eligibility"],
      ["rewards_min_size", "Minimum size on each side for eligibility"],
      ["engine_running", "Autopilot arm flag on strategy_settings"],
      ["fill_trade_and_settle", "Atomic settlement RPC for fills"],
      ["Kill switch", "Emergency halt engines + cancel open orders"],
    ],
    [2800, 6560],
  ),
);

children.push(h1("11. Acceptance checklist (farming)"));
children.push(bullet("Default strategy mode available and set to delta_neutral."));
children.push(bullet("Reward sync populates rewards_daily_rate / rewards_enabled."));
children.push(bullet("Engine orders markets by rewards_daily_rate DESC when rates exist."));
children.push(bullet("DN quotes are equal quantity YES+NO; no intentional naked DN entry."));
children.push(bullet("Pair ceiling prevents entries with set cost ≥ ~$1."));
children.push(bullet("Paper path produces orders/trades/positions in Supabase."));
children.push(bullet("Reward Engine and Rewards Audit pages render."));
children.push(bullet("Kill switch stops farming engines."));
children.push(bullet("Live path requires funded wallet + secrets; client cannot read encrypted keys."));

children.push(spacer(160));
children.push(
  ops(
    "Demo operator: learner@polyboot.test / LearnPoly123! — rotate for production. Full product manual: PolyBoot-Client-Operations-Guide.",
  ),
);
children.push(spacer(120));
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({
        text: "— End of PolyBoot Rewards Farming Guide —",
        font: "Calibri",
        size: 18,
        color: "64748B",
        italics: true,
      }),
    ],
  }),
);

const doc = new Document({
  styles: {
    default: { document: { run: { font: "Calibri", size: 20, color: MUTED } } },
    paragraphStyles: [
      {
        id: "Heading1",
        name: "Heading 1",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { size: 30, bold: true, font: "Calibri", color: BLUE },
        paragraph: { spacing: { before: 280, after: 140 }, outlineLevel: 0 },
      },
      {
        id: "Heading2",
        name: "Heading 2",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { size: 24, bold: true, font: "Calibri", color: INK },
        paragraph: { spacing: { before: 200, after: 90 }, outlineLevel: 1 },
      },
      {
        id: "Heading3",
        name: "Heading 3",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { size: 20, bold: true, font: "Calibri", color: ACCENT },
        paragraph: { spacing: { before: 140, after: 70 }, outlineLevel: 2 },
      },
    ],
  },
  numbering: {
    config: [
      {
        reference: "bullets",
        levels: [
          {
            level: 0,
            format: LevelFormat.BULLET,
            text: "•",
            alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: 720, hanging: 360 } } },
          },
        ],
      },
      {
        reference: "steps",
        levels: [
          {
            level: 0,
            format: LevelFormat.DECIMAL,
            text: "%1.",
            alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: 720, hanging: 360 } } },
          },
        ],
      },
    ],
  },
  sections: [
    {
      properties: {
        page: {
          size: { width: 12240, height: 15840 },
          margin: { top: 900, right: 900, bottom: 900, left: 900 },
        },
      },
      headers: {
        default: new Header({
          children: [
            new Paragraph({
              border: {
                bottom: { style: BorderStyle.SINGLE, size: 8, color: SOFT, space: 4 },
              },
              children: [
                new TextRun({
                  text: "PolyBoot  ·  Rewards Farming Guide (YES/NO Neutral)",
                  font: "Calibri",
                  size: 15,
                  color: "64748B",
                }),
              ],
            }),
          ],
        }),
      },
      footers: {
        default: new Footer({
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              border: {
                top: { style: BorderStyle.SINGLE, size: 8, color: SOFT, space: 4 },
              },
              children: [
                new TextRun({ text: "Page ", font: "Calibri", size: 15, color: "64748B" }),
                new TextRun({
                  children: [PageNumber.CURRENT],
                  font: "Calibri",
                  size: 15,
                  color: "64748B",
                }),
                new TextRun({
                  text: "  ·  Standalone farming playbook  ·  v4.2",
                  font: "Calibri",
                  size: 15,
                  color: "94A3B8",
                }),
              ],
            }),
          ],
        }),
      },
      children,
    },
  ],
});

const docxName = "PolyBoot-Rewards-Farming-Guide.docx";
const buffer = await Packer.toBuffer(doc);
fs.writeFileSync(path.join(outDir, docxName), buffer);
fs.writeFileSync(path.join(root, docxName), buffer);

// ── Self-contained HTML ──────────────────────────────────────────────────
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function imgData(id, title) {
  const file = path.join(screenDir, `${id}.png`);
  if (!fs.existsSync(file)) {
    return `<p class="missing">Screenshot missing: ${esc(id)}</p>`;
  }
  const b64 = fs.readFileSync(file).toString("base64");
  return `<figure><img src="data:image/png;base64,${b64}" alt="${esc(title)}"/><figcaption>Figure — ${esc(title)}</figcaption></figure>`;
}

let screensHtml = "";
for (const s of farmScreens) {
  screensHtml += `
  <article class="card">
    <h2>${esc(s.title)}</h2>
    ${imgData(s.id, s.title)}
    <p>${esc(s.text)}</p>
  </article>`;
}

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>PolyBoot Rewards Farming Guide — Neutral YES/NO</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Serif:wght@600;700&display=swap');
  :root { --ink:#0f172a; --muted:#334155; --blue:#1e3a8a; --accent:#1d4ed8; --line:#cbd5e1; --bg:#f8fafc; --card:#fff; --ok:#166534; --bad:#991b1b; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:"IBM Plex Sans",system-ui,sans-serif; color:var(--muted); background:var(--bg); line-height:1.55; font-size:16px; }
  .wrap { max-width:920px; margin:0 auto; padding:28px 18px 72px; }
  .cover { background:linear-gradient(145deg,#052e16,#14532d 40%,#1e3a8a); color:#e2e8f0; border-radius:18px; padding:44px 32px; margin-bottom:22px; }
  .cover h1 { font-family:"IBM Plex Serif",Georgia,serif; font-size:2.2rem; margin:0 0 8px; color:#fff; }
  .cover h2 { margin:0 0 12px; font-weight:500; color:#bbf7d0; font-size:1.2rem; }
  .pill { display:inline-block; background:rgba(255,255,255,.12); border:1px solid rgba(255,255,255,.22); padding:6px 12px; border-radius:999px; font-size:.78rem; font-weight:700; letter-spacing:.04em; }
  .card, nav.toc { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:22px 24px; margin:14px 0; }
  h1 { font-family:"IBM Plex Serif",Georgia,serif; color:var(--blue); font-size:1.45rem; margin:26px 0 10px; }
  h2 { font-family:"IBM Plex Serif",Georgia,serif; color:var(--ink); font-size:1.15rem; margin:18px 0 8px; border-bottom:2px solid #bbf7d0; padding-bottom:5px; }
  h3 { color:var(--accent); font-size:1rem; margin:14px 0 6px; }
  p { margin:0 0 10px; }
  ul, ol { margin:6px 0 12px; padding-left:1.2rem; }
  li { margin:4px 0; }
  table { width:100%; border-collapse:collapse; margin:12px 0 14px; font-size:.92rem; }
  th, td { border:1px solid var(--line); padding:9px 11px; text-align:left; vertical-align:top; }
  th { background:var(--blue); color:#fff; }
  tr:nth-child(even) td { background:#f8fafc; }
  td:first-child { font-weight:600; color:var(--ink); }
  code { font-family:ui-monospace,Menlo,monospace; font-size:.86em; background:#f1f5f9; padding:1px 6px; border-radius:4px; color:var(--ink); }
  a { color:var(--accent); }
  pre { background:#0f172a; color:#e2e8f0; padding:16px 18px; border-radius:12px; overflow:auto; font-size:12.5px; line-height:1.45; }
  figure { margin:12px 0 16px; background:#0b1220; border-radius:12px; overflow:hidden; border:1px solid #1e293b; }
  figure img { display:block; width:100%; height:auto; }
  figcaption { font-size:.8rem; color:#94a3b8; padding:8px 12px; background:#0f172a; }
  .ops, .caution, .note { border-radius:10px; padding:12px 14px; margin:12px 0; color:var(--ink); }
  .ops { background:#f0fdf4; border-left:4px solid var(--ok); }
  .caution { background:#fef2f2; border-left:4px solid var(--bad); }
  .note { background:#eff6ff; border-left:4px solid var(--accent); }
  .missing { color:var(--bad); font-style:italic; }
  nav.toc a { color:var(--accent); text-decoration:none; font-weight:500; }
  footer { text-align:center; color:#94a3b8; font-size:.85rem; margin-top:28px; }
  @media print { body { background:#fff; } .cover { break-after:page; } .card { break-inside:avoid; } }
</style>
</head>
<body>
<div class="wrap">
  <header class="cover">
    <div class="pill">STANDALONE PLAYBOOK · v4.2</div>
    <h1>Rewards Farming Guide</h1>
    <h2>Delta-Neutral YES / NO Liquidity Rewards</h2>
    <p>Targets Polymarket-style <code>rate_per_day</code> markets with balanced YES+NO maker sets.</p>
    <p><a href="https://polymarket.com/rewards?id=rate_per_day&amp;desc=true" style="color:#bbf7d0" target="_blank" rel="noopener">polymarket.com/rewards?id=rate_per_day&amp;desc=true</a></p>
    <p style="margin-top:12px;font-size:.9rem">Self-contained file — screenshots embedded. Send this single HTML only.</p>
  </header>

  <nav class="toc">
    <h2 style="border:0;margin-top:0">Contents</h2>
    <ol>
      <li><a href="#c1">Purpose</a></li>
      <li><a href="#c2">Product thesis</a></li>
      <li><a href="#c3">Polymarket ↔ PolyBoot mapping</a></li>
      <li><a href="#c4">End-to-end pipeline</a></li>
      <li><a href="#c5">YES/NO neutral math</a></li>
      <li><a href="#c6">Implementation map</a></li>
      <li><a href="#c7">Workflow screenshots</a></li>
      <li><a href="#c8">Operator runbook</a></li>
      <li><a href="#c9">Paper vs Live</a></li>
      <li><a href="#c10">Glossary</a></li>
      <li><a href="#c11">Acceptance checklist</a></li>
    </ol>
  </nav>

  <section class="card" id="c1">
    <h1>1. Purpose of this book</h1>
    <p>Standalone guide for <b>rewards farming only</b>: how PolyBoot targets Polymarket liquidity rewards with a <b>delta-neutral YES+NO</b> system. Not a directional prediction bot.</p>
    <table>
      <tr><th>Item</th><th>Detail</th></tr>
      <tr><td>Strategy default</td><td><code>delta_neutral</code></td></tr>
      <tr><td>Ranking metric</td><td><code>rewards_daily_rate</code> (= <code>rate_per_day</code>)</td></tr>
      <tr><td>Core structure</td><td>Equal-quantity BUY YES + BUY NO</td></tr>
      <tr><td>Style</td><td>Maker (rest on bid)</td></tr>
      <tr><td>Full product guide</td><td>PolyBoot-Client-Operations-Guide</td></tr>
    </table>
  </section>

  <section class="card" id="c2">
    <h1>2. Product thesis</h1>
    <ul>
      <li>Farm liquidity rewards on highest <code>rate_per_day</code> markets</li>
      <li>Keep risk near-neutral with balanced YES and NO quantity</li>
      <li>Enter only when pair cost is below ~$1 (never-lose set at resolution)</li>
      <li>Stay inside each market’s max spread / min size for eligibility</li>
    </ul>
    <div class="caution"><b>Caution:</b> Use <code>delta_neutral</code> for farming. Directional mode is optional risk, not the default thesis.</div>
  </section>

  <section class="card" id="c3">
    <h1>3. Polymarket ↔ PolyBoot mapping</h1>
    <table>
      <tr><th>Polymarket</th><th>PolyBoot</th></tr>
      <tr><td><code>rate_per_day</code> sort</td><td><code>markets.rewards_daily_rate</code> ORDER BY DESC</td></tr>
      <tr><td>Reward-eligible markets</td><td><code>rewards_enabled = true</code> from CLOB sampling feed</td></tr>
      <tr><td>Max spread / min size</td><td><code>rewards_max_spread</code>, <code>rewards_min_size</code></td></tr>
      <tr><td>Two-sided liquidity</td><td><code>buildDnQuotes</code> → YES + NO maker BUYs</td></tr>
      <tr><td>Inventory balance</td><td>reward-engine <code>w ≈ 0.5</code> in DN mode</td></tr>
    </table>
    <div class="ops"><b>Operations:</b> Daily rate comes from CLOB sampling feed (<code>syncRewardMarketsFromClob</code>), not only Gamma.</div>
  </section>

  <section class="card" id="c4">
    <h1>4. End-to-end farming pipeline</h1>
    <pre>1) syncRewardMarketsFromClob()
      → rewards_daily_rate, min size, max spread, YES/NO tokens

2) Bot Rules: mode = delta_neutral, engine_running = ON

3) Tick selects markets
      ORDER BY rewards_daily_rate DESC
      (= rate_per_day&desc=true idea)

4) buildDnQuotes
      BUY YES + BUY NO · EQUAL size · maker prices
      skip if either leg fails (no naked side)

5) Safety
      pYes + pNo &lt; ~$1.00 pair ceiling

6) Fills → fill_trade_and_settle
      orders / trades / positions / cash

7) Reward Engine
      score spread, size, mid distance, inventory
      eligible only inside market rules

8) Exit (paper simple path)
      sell complete set when bids ≥ cost
      never below entry cost</pre>
  </section>

  <section class="card" id="c5">
    <h1>5. YES / NO neutral math</h1>
    <p>Buy quantity <code>Q</code> of YES at <code>pYes</code> and <code>Q</code> of NO at <code>pNo</code>.</p>
    <ul>
      <li>Set cost = <code>Q × (pYes + pNo)</code></li>
      <li>Resolution payout = <code>Q × $1</code> (exactly one side wins)</li>
      <li>If <code>pYes + pNo &lt; 1</code>, profit = <code>Q × (1 − pYes − pNo)</code> regardless of winner</li>
    </ul>
    <p>Equal <b>token quantity</b> matters. Splitting capital 50/50 on unequal prices is not the same and can lose on the favorite side.</p>
    <div class="caution"><b>Caution:</b> If either leg fails, <code>buildDnQuotes</code> returns no orders — never leaves a naked DN leg.</div>
  </section>

  <section class="card" id="c6">
    <h1>6. Implementation map</h1>
    <table>
      <tr><th>Layer</th><th>Path</th><th>Role</th></tr>
      <tr><td>Reward ingest</td><td><code>src/lib/reward-markets.server.ts</code></td><td>sampling-markets → rates</td></tr>
      <tr><td>Paper tick</td><td><code>src/lib/paper-tick-simple.server.ts</code></td><td>Rate DESC + maker DN cycle</td></tr>
      <tr><td>Quotes</td><td><code>src/lib/dn-strategy.ts</code></td><td>Equal-qty YES+NO BUYs</td></tr>
      <tr><td>Score</td><td><code>src/lib/reward-engine.ts</code></td><td>DN scoring + eligibility</td></tr>
      <tr><td>Live</td><td><code>src/lib/live-trading.functions.ts</code></td><td>Default <code>delta_neutral</code></td></tr>
      <tr><td>UI rules</td><td><code>/strategy</code></td><td>Mode, limits, engine ON</td></tr>
      <tr><td>UI scoring</td><td><code>/reward-engine</code></td><td>Ticks / midpoints</td></tr>
      <tr><td>UI audit</td><td><code>/rewards</code></td><td>History</td></tr>
    </table>
  </section>

  <h1 id="c7">7. Workflow screenshots</h1>
  ${screensHtml}

  <section class="card" id="c8">
    <h1>8. Operator runbook</h1>
    <h2>8.1 Paper (first)</h2>
    <ol>
      <li>Toggle <b>PAPER</b></li>
      <li>Bot Rules → Delta Neutral → tight limits → engine ON</li>
      <li>Dashboard → start bot; wait for ticks</li>
      <li>Confirm <code>rewards_daily_rate</code> present (tick runs reward sync)</li>
      <li>Verify paired YES+NO activity</li>
      <li>Reward Engine eligibility check</li>
      <li>Risk → kill drill</li>
    </ol>
    <h2>8.2 Live</h2>
    <ol>
      <li>Paper path green</li>
      <li>LIVE → fund live wallet (+ optional funder/signature)</li>
      <li>Bot Rules: delta_neutral, conservative limits, ON</li>
      <li>Monitor Dashboard + Risk</li>
      <li>Scale only after proven fills/cancels</li>
      <li>Session end: pause, cancel residuals, reconcile</li>
    </ol>
    <h2>8.3 Incidents</h2>
    <table>
      <tr><th>Symptom</th><th>Immediate</th><th>Follow-up</th></tr>
      <tr><td>No rates</td><td>Force tick / reward sync</td><td>CLOB sampling path</td></tr>
      <tr><td>One-sided fill</td><td>Pause; review orders</td><td>Audit DN exceptions</td></tr>
      <tr><td>Set cost ≥ $1</td><td>Should skip; cancel if needed</td><td>Pair ceiling / books</td></tr>
      <tr><td>Runaway size</td><td>Kill switch</td><td>Lower caps</td></tr>
    </table>
  </section>

  <section class="card" id="c9">
    <h1>9. Paper vs Live</h1>
    <table>
      <tr><th></th><th>Paper</th><th>Live</th></tr>
      <tr><td>Ranking</td><td>rate DESC when synced</td><td>Same + real CLOB</td></tr>
      <tr><td>YES+NO</td><td>Simulated maker on live books</td><td>Real CLOB posts</td></tr>
      <tr><td>Reward USD</td><td>Not paid</td><td>Only if quotes qualify</td></tr>
      <tr><td>Keys</td><td>Not needed for starter paper</td><td>Encrypted server-side</td></tr>
    </table>
  </section>

  <section class="card" id="c10">
    <h1>10. Glossary</h1>
    <table>
      <tr><th>Term</th><th>Definition</th></tr>
      <tr><td>rate_per_day</td><td>Rewards sort key; stored as rewards_daily_rate</td></tr>
      <tr><td>delta_neutral</td><td>Balanced YES+NO set farming (default)</td></tr>
      <tr><td>buildDnQuotes</td><td>Equal-qty dual BUY builder</td></tr>
      <tr><td>Complete set</td><td>Same qty YES and NO on one market</td></tr>
      <tr><td>Maker</td><td>Resting liquidity</td></tr>
      <tr><td>Kill switch</td><td>Emergency halt + cancel</td></tr>
    </table>
  </section>

  <section class="card" id="c11">
    <h1>11. Acceptance checklist</h1>
    <ul>
      <li>Mode available: <code>delta_neutral</code></li>
      <li>Reward sync fills <code>rewards_daily_rate</code></li>
      <li>Engine ranks by rate DESC when rates exist</li>
      <li>Equal-qty YES+NO; no intentional naked DN entry</li>
      <li>Pair ceiling blocks set cost ≥ ~$1</li>
      <li>Paper writes full ledger rows</li>
      <li>Reward Engine + Rewards Audit work</li>
      <li>Kill switch stops engines</li>
    </ul>
    <div class="note"><b>Note:</b> Demo login <code>learner@polyboot.test</code> / <code>LearnPoly123!</code> — rotate for production.</div>
  </section>

  <footer>PolyBoot Rewards Farming Guide · Standalone · Self-contained images · v4.2</footer>
</div>
</body>
</html>`;

const htmlName = "PolyBoot-Rewards-Farming-Guide.html";
const singleName = "PolyBoot-Rewards-Farming-Guide-SINGLE.html";
for (const name of [htmlName, singleName]) {
  fs.writeFileSync(path.join(root, name), html, "utf8");
  fs.writeFileSync(path.join(outDir, name), html, "utf8");
}

const htmlSize = fs.statSync(path.join(root, singleName)).size;
console.log("Wrote DOCX:", path.join(root, docxName));
console.log("Wrote HTML:", path.join(root, singleName));
console.log("HTML size MB:", (htmlSize / 1024 / 1024).toFixed(2));
console.log(
  "Screens:",
  farmScreens.filter((s) => fs.existsSync(path.join(screenDir, `${s.id}.png`))).length,
  "/",
  farmScreens.length,
);
