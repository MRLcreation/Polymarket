/**
 * PolyBoot — Professional Client Operations Guide
 * Advanced documentation + live UI screenshots.
 *
 * Prerequisites (optional screenshots):
 *   node scripts/capture-guide-screens.mjs
 *
 * Run:
 *   node scripts/make-client-user-guide.mjs
 *
 * Output:
 *   PolyBoot-Client-Operations-Guide.docx
 *   PolyBoot-Client-Operations-Guide.html
 *   scripts/out/...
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
const AMBER = "92400E";
const WHITE = "FFFFFF";
const SOFT = "CBD5E1";
const ACCENT = "1D4ED8";

const border = { style: BorderStyle.SINGLE, size: 6, color: SOFT };
const borders = { top: border, bottom: border, left: border, right: border };
const TW = 9360;

function cell(text, w, opts = {}) {
  const {
    bold = false,
    fill = WHITE,
    color = INK,
    size = 18,
    align = AlignmentType.LEFT,
  } = opts;
  return new TableCell({
    borders,
    width: { size: w, type: WidthType.DXA },
    shading: { fill, type: ShadingType.CLEAR },
    margins: { top: 70, bottom: 70, left: 100, right: 100 },
    children: [
      new Paragraph({
        alignment: align,
        children: [
          new TextRun({
            text: String(text),
            bold,
            font: "Calibri",
            size,
            color,
          }),
        ],
      }),
    ],
  });
}

function table(rows, widths) {
  const cols = widths || rows[0].map(() => Math.floor(TW / rows[0].length));
  // normalize last col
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
    spacing: { before: 300, after: 140 },
    children: [new TextRun({ text: t, bold: true, font: "Calibri", size: 30, color: BLUE })],
  });
}
function h2(t) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 220, after: 90 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: "93C5FD", space: 3 } },
    children: [new TextRun({ text: t, bold: true, font: "Calibri", size: 24, color: INK })],
  });
}
function h3(t) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_3,
    spacing: { before: 160, after: 70 },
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
      new TextRun({
        text: t,
        font: "Calibri",
        size: 16,
        color: "64748B",
        italics: true,
      }),
    ],
  });
}

/** Embed screenshot if present. Target ~6.2" wide. */
function screenshot(id, captionText) {
  const file = path.join(screenDir, `${id}.png`);
  const nodes = [];
  if (fs.existsSync(file)) {
    const data = fs.readFileSync(file);
    // scale to ~ 6.0 in width, keep aspect; fullPage can be tall — cap height
    const width = 560;
    const height = 340; // representative crop feel; docx will scale image box
    nodes.push(
      new Paragraph({
        spacing: { before: 120, after: 40 },
        alignment: AlignmentType.CENTER,
        children: [
          new ImageRun({
            type: "png",
            data,
            transformation: { width, height },
            altText: {
              title: id,
              description: captionText || id,
              name: id,
            },
          }),
        ],
      }),
    );
    nodes.push(caption(captionText || `Figure — ${id}`));
  } else {
    nodes.push(
      callout(
        `Screenshot “${id}.png” not found. Run: node scripts/capture-guide-screens.mjs`,
      ),
    );
  }
  return nodes;
}

// ── Page content blocks (advanced) ───────────────────────────────────────
const PAGE_SPECS = [
  {
    id: "auth",
    title: "Authentication",
    route: "/auth",
    purpose:
      "Establishes a Supabase Auth session (JWT) for all subsequent authenticated routes. New registrations are provisioned with email confirmed server-side so operators land directly in the terminal without an email challenge.",
    surfaces: [
      "Sign-in with email/password",
      "Account creation (display name + credentials)",
      "Immediate session issuance and redirect to the dashboard",
      "Profile bootstrap via ensureMyProfile (role trader by default)",
    ],
    paper: "N/A — authentication is mode-agnostic.",
    live: "N/A — authentication is mode-agnostic.",
    advanced: [
      "Sessions are stored by the Supabase client (local storage) and attached to server functions through auth middleware.",
      "Service-role paths never ship to the browser; only publishable keys are client-visible.",
      "Rate limiting and invalid-credential errors surface as operator-facing toasts.",
    ],
  },
  {
    id: "dashboard",
    title: "Bot Dashboard",
    route: "/",
    purpose:
      "Primary operations cockpit for the selected trading mode. Aggregates portfolio equity, free cash, risk posture, open inventory, order/fill activity, wallet rows, and engine control surfaces (start/pause, cancel, kill).",
    surfaces: [
      "Mode-aware portfolio: total equity, cash, mark-to-market, rewards",
      "Risk strip: exposure vs limits, daily stop utilization",
      "Engine controls: start/pause bot, cancel resting orders, emergency kill",
      "Live readiness probe (keys, balances, CLOB path)",
      "Positions / orders / fills panels with realtime invalidation",
      "Per-wallet summary table (equity, pUSD, mark, unrealized, ROI)",
    ],
    paper:
      "Paper wallets are auto-seeded when missing. Autopilot ticks simulate fills against live order books while writing real ledger rows (orders, trades, positions, balance_usdc).",
    live:
      "Surfaces real pUSD / on-chain aware balances for live wallets. Start engines only when readiness is green (encrypted key present, funding path valid, limits configured). Kill switch halts live engines and cancels CLOB exposure where supported.",
    advanced: [
      "Global Paper|Live toggle filters every wallet query by paper_mode.",
      "Realtime subscriptions refresh portfolio widgets without full page reload.",
      "Kill switch maps to emergencyStop server function (engines off + cancel path).",
      "Dashboard default product mode is Live; operators should consciously switch to Paper for simulation.",
    ],
  },
  {
    id: "engine",
    title: "Live Engine (Manual Desk)",
    route: "/engine",
    purpose:
      "Discretionary trading desk for placing, monitoring, and cancelling orders against a selected wallet and market. Complements autopilot by allowing human override and single-ticket workflows.",
    surfaces: [
      "Wallet selector (mode-filtered)",
      "Market selection / token context",
      "Limit and market-style order entry",
      "Open order list with cancel / cancel-all",
      "Engine-running indicator for the selected wallet",
    ],
    paper:
      "Orders rest in Postgres; fills are produced by the paper matcher (simulateFill vs live books) and settled through fill_trade_and_settle.",
    live:
      "Orders are submitted through the live trading stack to Polymarket CLOB. Requires live wallet credentials and valid collateral configuration.",
    advanced: [
      "Client never receives decrypted private keys; signing occurs server-side.",
      "Cancel paths differentiate paper RPCs vs live CLOB cancels.",
      "Use tight size on first live tickets to validate end-to-end settlement.",
    ],
  },
  {
    id: "markets",
    title: "Markets",
    route: "/markets",
    purpose:
      "Discovery surface for Polymarket events and markets (Gamma API, slim payloads + caching). Operators browse liquidity venues before routing bots or manual tickets.",
    surfaces: [
      "Event/market list with search and volume context",
      "Navigation into market detail / event routes",
      "Liquidity and pricing context for selection",
    ],
    paper: "Same market catalog; paper engines quote/trade against these markets in simulation.",
    live: "Same catalog; live engines and CLOB tickets target real condition/token IDs.",
    advanced: [
      "Slim event payloads reduce transfer size versus raw Gamma dumps.",
      "Server-side caching improves repeat load latency.",
      "ensureMarket upserts market rows into Supabase when trading begins.",
    ],
  },
  {
    id: "strategy",
    title: "Bot Rules / Strategy Control",
    route: "/strategy",
    purpose:
      "Per-wallet policy configuration: strategy mode, risk caps, volume-engine knobs, and the engine_running flag that arms autopilot.",
    surfaces: [
      "Wallet cards with mode/role/status",
      "Strategy mode selection",
      "Limits: daily loss, exposure, order cap",
      "Volume knobs: deploy_fraction, markets_per_tick, entry/close timing",
      "Start / pause engine",
      "Paper reset / wipe-and-reseed utilities",
    ],
    paper: "Engine ON schedules paper ticks. Reset restores practice balances without touching live keys.",
    live: "Engine ON schedules live autopilot. Limits should be conservative until funding and fill quality are proven.",
    advanced: [
      "strategy_settings is the source of truth consumed by paper and live workers.",
      "deploy_fraction reserves cash for recycling instead of full deployment.",
      "Wipe/reseed is destructive to paper state — confirm before use.",
    ],
  },
  {
    id: "risk",
    title: "Risk Controls",
    route: "/risk",
    purpose:
      "Enterprise risk console: exposure, daily loss posture, infrastructure signals, and the firm-wide kill switch.",
    surfaces: [
      "Aggregated risk metrics for mode-filtered wallets",
      "Risk event feed",
      "Daily loss / exposure visualizations",
      "Emergency kill switch (halt engines + cancel open orders)",
    ],
    paper: "Kill still stops paper engines and cancels paper opens — useful for drill rehearsals.",
    live: "Primary emergency control for live production. Validate cancel coverage after every kill test.",
    advanced: [
      "Kill maps to emergencyStop across paper and live scopes.",
      "risk_events provide auditability for incidents and threshold breaches.",
      "Pair with Bot Rules limits so automated stops fire before manual kill is needed.",
    ],
  },
  {
    id: "copy",
    title: "Copy Trading",
    route: "/copy-trading",
    purpose:
      "Follow external trader activity: register targets, scale notionals, queue mirror trades, and process the copy queue for live execution paths.",
    surfaces: [
      "Add/remove copy targets (source address, scale, max notional)",
      "Enable/disable watching",
      "Queue / copy-now actions",
      "Queue status and cancellation",
      "Operational status panel",
    ],
    paper: "Primarily a configuration and queue UI; treat sizing carefully even in rehearsal.",
    live: "Queue consumers can produce real CLOB risk. Validate token mapping before enabling size.",
    advanced: [
      "copy_targets and copy_queue tables back the feature.",
      "Workers claim queue items via public API routes secured by shared secrets.",
      "Duplicates are de-duplicated at queue time when payload matches.",
    ],
  },
  {
    id: "reward-engine",
    title: "Reward Engine",
    route: "/reward-engine",
    purpose:
      "Liquidity-reward operations: score markets, record reward ticks, and align strategy settings with reward objectives.",
    surfaces: [
      "Wallet selection",
      "Market list / midpoint probes",
      "Reward tick logging on/off",
      "Strategy persistence for reward-aware params",
      "Recent rewards and cancelled-order context",
    ],
    paper: "Ticks can be recorded against paper wallets for methodology validation.",
    live: "Aligns with real reward programs; verify market eligibility and quote quality.",
    advanced: [
      "Reward computations can be persisted for later audit on Rewards Audit.",
      "Cancelled order feeds help diagnose churn that may harm reward scores.",
    ],
  },
  {
    id: "profile",
    title: "Profile",
    route: "/profile",
    purpose:
      "Operator identity management: display name, avatar storage, and password rotation.",
    surfaces: [
      "Display name update",
      "Avatar upload/remove (avatars storage bucket, owner-scoped paths)",
      "Password change",
    ],
    paper: "N/A",
    live: "N/A",
    advanced: [
      "Avatar objects live under storage path {userId}/… with RLS policies.",
      "Password changes use Supabase Auth updateUser.",
    ],
  },
  {
    id: "wallets",
    title: "Wallets & Treasury",
    route: "/wallets",
    purpose:
      "Full wallet lifecycle: generate/import live keys (encrypted at rest), manage paper treasury, deposits/withdrawals, status controls, on-chain refresh, and CLOB V2 funder configuration.",
    surfaces: [
      "List paper and live wallets with balances",
      "Generate encrypted live wallet",
      "Import private key (server-side encryption)",
      "Deposit / withdraw (ledger and/or on-chain)",
      "Freeze / disable / restore",
      "Refresh on-chain balances, scan deposits, reconcile pending txs",
      "Live CLOB config: funder_address, signature_type",
      "Activity + transaction history",
    ],
    paper:
      "Practice balances are ledger-native. Deposit/withdraw adjust balance_usdc without chain risk.",
    live:
      "Private keys encrypted with WALLET_ENCRYPTION_KEY. Client SELECT is column-locked (no encrypted_private_key). Live trading depends on these rows.",
    advanced: [
      "Column-level grants intentionally omit secrets from authenticated role.",
      "protect_wallet_status allows owner/service status transitions for soft-archive.",
      "signature_type: 0 EOA · 1 proxy · 2 Safe · 3 POLY_1271 deposit wallet.",
      "Never surface raw keys in support tickets or screenshots.",
    ],
  },
  {
    id: "withdrawals",
    title: "Withdrawals",
    route: "/withdrawals",
    purpose:
      "Operational ledger for outbound transfers: pending → confirmed/failed with refresh and detail inspection.",
    surfaces: [
      "Withdrawal list with status badges",
      "Refresh / reconcile pending",
      "Detail drawer (hashes, amounts, destination)",
      "Clipboard helpers for operational handoff",
    ],
    paper: "Ledger-only withdrawals for practice cash.",
    live: "Tracks on-chain withdrawal attempts and confirmation workflow.",
    advanced: [
      "Backed by wallet_transactions with type withdraw.",
      "Realtime notifications toast status transitions.",
      "fail_wallet_tx can refund pending withdraw holds when configured.",
    ],
  },
  {
    id: "rewards",
    title: "Rewards Audit",
    route: "/rewards",
    purpose:
      "Historical reward analytics: time series and wallet-filtered totals for compliance and performance review.",
    surfaces: [
      "Mode-filtered reward series",
      "Aggregates and charts",
      "Wallet attribution",
    ],
    paper: "Shows paper-attributed reward logs if recorded.",
    live: "Shows live-attributed reward history.",
    advanced: ["Reads rewards table / audit RPCs with mode filters."],
  },
  {
    id: "analytics",
    title: "Analytics",
    route: "/analytics",
    purpose:
      "Performance analytics (PnL-style charts, volume/time buckets). Supports manual paper tick to advance simulation state for reporting.",
    surfaces: [
      "Performance charts",
      "Manual paper tick control (when applicable)",
      "Time-bucketed trade metrics",
    ],
    paper: "Tick advances paper engine for fresher analytics.",
    live: "Charts reflect live fills and marks when data is present.",
    advanced: ["Prefer Bot Rules/Dashboard for continuous autopilot; Analytics tick is a reporting aid."],
  },
  {
    id: "diagnostics",
    title: "Diagnostics",
    route: "/diagnostics",
    purpose:
      "Market data and integration health: validates midpoints, books, and connectivity prerequisites before blaming strategy logic.",
    surfaces: [
      "Diagnostic probes for market data paths",
      "Error surfaces for CLOB/Gamma/RPC issues",
    ],
    paper: "Use when paper fills stall due to book fetch failures.",
    live: "Use before go-live and after incidents.",
    advanced: ["Complements /api/public/health for deeper market-path checks."],
  },
  {
    id: "architecture",
    title: "Architecture",
    route: "/architecture",
    purpose:
      "Reference documentation of system topology: UI, server functions, Supabase, Polymarket adapters, workers.",
    surfaces: ["Architecture diagrams and narrative modules"],
    paper: "Reference only.",
    live: "Reference only.",
    advanced: ["Aligns engineering and client stakeholders on boundaries and trust zones."],
  },
  {
    id: "modules",
    title: "Module Map",
    route: "/modules",
    purpose: "Inventory of product modules and their responsibilities for onboarding and audits.",
    surfaces: ["Module cards / map"],
    paper: "Reference only.",
    live: "Reference only.",
    advanced: ["Use during delivery acceptance to verify feature coverage."],
  },
  {
    id: "roadmap",
    title: "Roadmap",
    route: "/roadmap",
    purpose: "Product roadmap and milestones for planning — not a trading control surface.",
    surfaces: ["Phases / milestones"],
    paper: "Reference only.",
    live: "Reference only.",
    advanced: ["Keep separate from production runbooks."],
  },
  {
    id: "admin",
    title: "Admin Console",
    route: "/admin (+ /users, /activity, /settings)",
    purpose:
      "Privileged operations for users with admin role: platform stats, user administration, activity inspection, and settings.",
    surfaces: [
      "Admin dashboard statistics",
      "User management",
      "Activity review",
      "Settings",
      "Non-admin gate: Access required",
    ],
    paper: "Admin is orthogonal to Paper/Live.",
    live: "Admin is orthogonal to Paper/Live.",
    advanced: [
      "Authorization via user_roles + has_role RPC.",
      "Grant admin only to trusted operators.",
      "All admin mutations should be audited operationally.",
    ],
  },
];

const children = [];

// Cover
children.push(spacer(500));
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({ text: "POLYBOOT", bold: true, font: "Calibri", size: 48, color: BLUE }),
    ],
  }),
);
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 120 },
    children: [
      new TextRun({
        text: "Client Operations Guide",
        bold: true,
        font: "Calibri",
        size: 36,
        color: INK,
      }),
    ],
  }),
);
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 160 },
    children: [
      new TextRun({
        text: "Polymarket Liquidity Suite  ·  End-to-End Product & Trading Manual",
        font: "Calibri",
        size: 20,
        color: MUTED,
        italics: true,
      }),
    ],
  }),
);
children.push(spacer(160));
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({
        text: "Paper simulation  ·  Live CLOB execution  ·  Wallets, risk, rewards, copy trading",
        font: "Calibri",
        size: 18,
        color: MUTED,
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
        text: "Includes annotated live UI screenshots from the running application",
        font: "Calibri",
        size: 18,
        color: ACCENT,
        bold: true,
      }),
    ],
  }),
);
children.push(spacer(360));
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({
        text: "Version 4.2  ·  Confidential client delivery package",
        font: "Calibri",
        size: 17,
        color: "64748B",
      }),
    ],
  }),
);
children.push(pageBreak());

// TOC style intro
children.push(h1("Document control"));
children.push(
  table(
    [
      ["Item", "Detail"],
      ["Product", "PolyBoot — Polymarket Liquidity Suite"],
      ["Audience", "Client operators, trading desk leads, technical stakeholders"],
      ["Scope", "Full UI surface, Paper vs Live execution model, operational runbooks"],
      ["Data plane", "Production Supabase project (not a mock database)"],
      ["Demo operator", "learner@polyboot.test  /  LearnPoly123!"],
      ["Companion install", "SETUP.md + scripts/POLYBOOT_ONE_SCRIPT.sql"],
    ],
    [2800, 6560],
  ),
);
children.push(spacer(120));
children.push(h2("How to use this guide"));
children.push(
  bullet("Part I — Operating model: modes, shell, security boundaries."),
);
children.push(
  bullet("Part II — Page-by-page reference with live screenshots and advanced behavior."),
);
children.push(
  bullet("Part III — Rewards farming (delta-neutral YES/NO, rate_per_day)."),
);
children.push(
  bullet("Part IV — Live trading runbook, incident response, glossary, acceptance checklist."),
);
children.push(pageBreak());

// Part I
children.push(h1("Part I — Operating model"));
children.push(h2("1. Platform overview"));
children.push(
  p(
    "PolyBoot is an institutional-style trading terminal for Polymarket liquidity operations. The browser UI talks to authenticated server functions; durable state lives in Supabase (Postgres + Auth + Storage + Realtime). Market data is sourced from Polymarket Gamma/CLOB endpoints. Live execution signs and submits real orders; Paper execution reuses real books but settles simulated fills into the same database schema.",
  ),
);
children.push(
  table(
    [
      ["Layer", "Responsibility"],
      ["UI (TanStack Start/React)", "Navigation, mode toggle, operator workflows, realtime refresh"],
      ["Server functions", "Privileged actions: trading, wallet crypto, engines, admin"],
      ["Supabase", "Users, wallets, markets, orders, trades, risk, rewards, RLS"],
      ["Polymarket adapters", "Gamma discovery, CLOB books/orders, live settlement inputs"],
      ["Workers / public APIs", "Paper ticks, deposit polls, copy-queue claims, heartbeats"],
    ],
    [3000, 6360],
  ),
);

children.push(h2("2. Paper vs Live (execution model)"));
children.push(
  p(
    "The top-bar Paper | Live control is a global execution context. Nearly every data query filters wallets by paper_mode. Switching mode does not delete data; it changes which portfolio and engines you operate.",
  ),
);
children.push(
  table(
    [
      ["Dimension", "Paper", "Live"],
      ["Capital", "Simulated ledger balances", "Real collateral / pUSD path"],
      ["Order placement", "DB orders + matcher", "CLOB submission + DB mirror"],
      ["Fill source", "simulateFill vs live books", "Exchange/fill ingest + settlement RPCs"],
      ["Private keys", "Not required for starter paper", "Encrypted at rest; server-side use only"],
      ["Risk of funds", "None (play capital)", "Full market and operational risk"],
      ["Primary use", "Training, strategy validation", "Production liquidity"],
    ],
    [2200, 3580, 3580],
  ),
);
children.push(
  caution(
    "Live mode can deploy real capital. Validate readiness, limits, and kill-switch behavior before enabling autopilot size.",
  ),
);

children.push(h2("3. Application shell"));
children.push(
  bullet("Left navigation — Cockpit, Autopilot, Account, System groups."),
);
children.push(
  bullet("Top bar — Autopilot status, Kill affordances, Paper|Live, balances, Admin, profile, logout."),
);
children.push(
  bullet("Main stage — Active route content with mode-aware data."),
);
children.push(
  bullet("Realtime — Deposits, withdrawals, and trading tables invalidate React Query caches."),
);
children.push(
  ops(
    "Treat Kill switch as the global emergency control. Confirm engines show idle after every kill drill.",
  ),
);

children.push(h2("4. Security boundaries"));
children.push(
  bullet("Publishable/anon key: browser, RLS-enforced."),
);
children.push(
  bullet("Service role: server only — never embed in client bundles."),
);
children.push(
  bullet("WALLET_ENCRYPTION_KEY: encrypts live private keys; backup offline."),
);
children.push(
  bullet("Column privileges: authenticated cannot SELECT encrypted_private_key."),
);
children.push(
  bullet("Admin routes require user_roles.role = admin via has_role."),
);
children.push(pageBreak());

// Part II
children.push(h1("Part II — Page reference (with screenshots)"));
children.push(
  p(
    "Each section documents purpose, operator surfaces, Paper/Live behavior, and advanced notes. Screenshots were captured from the running application against the real project database.",
  ),
);

for (const page of PAGE_SPECS) {
  children.push(h2(`${page.title}`));
  children.push(
    p(`Route: ${page.route}`, { bold: true, color: INK, size: 18 }),
  );
  children.push(...screenshot(page.id, `Figure — ${page.title} (${page.route})`));
  children.push(h3("Purpose"));
  children.push(p(page.purpose));
  children.push(h3("Operator surfaces"));
  for (const s of page.surfaces) children.push(bullet(s));
  children.push(h3("Paper mode behavior"));
  children.push(p(page.paper));
  children.push(h3("Live mode behavior"));
  children.push(p(page.live));
  children.push(h3("Advanced notes"));
  for (const a of page.advanced) children.push(bullet(a));
  children.push(spacer(80));
}

children.push(pageBreak());

// Part III — Rewards farming (core product focus)
children.push(h1("Part III — Rewards farming (neutral YES / NO)"));
children.push(
  p(
    "PolyBoot’s primary trading focus is liquidity rewards farming with delta-neutral YES+NO exposure — the same problem space as Polymarket’s rewards leaderboard sorted by rate_per_day (https://polymarket.com/rewards?id=rate_per_day&desc=true).",
  ),
);
children.push(
  p(
    "The system is not designed as a directional “pick who wins” bot. Default strategy mode is delta_neutral: quote both outcome tokens as a balanced pair, prefer high daily reward rate markets, and stay inside each market’s rewards max spread / min size so quotes can qualify for liquidity rewards.",
  ),
);

children.push(h2("1. What we optimize for"));
children.push(
  table(
    [
      ["Goal", "How PolyBoot approaches it"],
      ["High rate_per_day markets", "Sync CLOB sampling/reward feed → store rewards_daily_rate; engine ORDER BY rate DESC"],
      ["Two-sided liquidity", "Paired BUY YES + BUY NO (equal quantity) via dn-strategy"],
      ["Neutral risk at set level", "Only enter when pYes + pNo < ~$1 so a complete set is never-lose at resolution"],
      ["Reward eligibility", "Respect rewards_max_spread and rewards_min_size; score via reward-engine"],
      ["Maker style", "Rest on bid (maker) instead of lifting both asks (taker often costs > $1)"],
    ],
    [3000, 6360],
  ),
);

children.push(h2("2. End-to-end farming flow"));
children.push(num("Sync reward markets from Polymarket CLOB sampling feed (rewards rates + min size / max spread)."));
children.push(num("Persist into public.markets: rewards_daily_rate, rewards_enabled, rewards_min_size, rewards_max_spread, YES/NO token IDs."));
children.push(num("Operator sets Bot Rules mode = delta_neutral (default) and engine_running = ON."));
children.push(num("Paper/live tick selects Active markets with both tokens, ordered by rewards_daily_rate DESC (same idea as rate_per_day&desc=true)."));
children.push(num("buildDnQuotes posts equal-size BUY on YES and BUY on NO only if both legs pass safety checks."));
children.push(num("Fills settle via fill_trade_and_settle into orders / trades / positions / cash."));
children.push(num("Reward Engine scores quote quality (spread, size, mid distance, inventory balance w≈0.5)."));
children.push(num("Exit path (paper simple engine): hold complete sets; sell both legs when realizable bids cover cost — never below cost."));

children.push(h2("3. YES / NO neutral math (why it is “risk neutral”)"));
children.push(
  p(
    "Binary markets have two outcome tokens. Buying the same quantity Q of YES and NO at prices pYes and pNo costs Q×(pYes+pNo). At resolution, exactly one outcome pays $1 per share, so the set pays Q×$1. If entry enforced pYes+pNo < 1, settlement profit is Q×(1−pYes−pNo) regardless of which side wins. That is set farming — not directional speculation.",
  ),
);
children.push(
  caution(
    "Naked one-sided inventory breaks neutrality. buildDnQuotes returns no quotes if either YES or NO leg fails — it never leaves a single leg naked.",
  ),
);

children.push(h2("4. Code map (implementation locations)"));
children.push(
  table(
    [
      ["Component", "Path", "Role"],
      ["Reward market ingest", "src/lib/reward-markets.server.ts", "CLOB sampling-markets → rewards_daily_rate"],
      ["Paper farming tick", "src/lib/paper-tick-simple.server.ts", "Rank by rate DESC; maker DN entry/exit"],
      ["YES+NO quote builder", "src/lib/dn-strategy.ts", "Equal-qty dual BUY quotes + pair ceiling"],
      ["Reward score math", "src/lib/reward-engine.ts", "delta_neutral scoring + eligibility"],
      ["Live autopilot", "src/lib/live-trading.functions.ts", "Default mode delta_neutral on live wallets"],
      ["Strategy defaults", "src/lib/api.functions.ts", "mode enum delta_neutral | directional"],
      ["UI — rules", "/strategy (Bot Rules)", "Select mode, limits, engine ON/OFF"],
      ["UI — scoring", "/reward-engine", "Live reward tick / midpoint tools"],
      ["UI — audit", "/rewards", "Historical rewards ledger"],
    ],
    [2400, 3400, 3560],
  ),
);

children.push(h2("5. Operator checklist (rewards farming)"));
children.push(bullet("Bot Rules → mode Delta Neutral (not Directional unless intentionally directional)."));
children.push(bullet("Paper first: confirm markets sync shows rewards_daily_rate and engines place paired YES/NO orders."));
children.push(bullet("Dashboard / Engine → verify positions appear as both outcomes on the same market when filled."));
children.push(bullet("Reward Engine → confirm eligibility signals (spread/size) before Live size."));
children.push(bullet("Live: fund wallet, optional funder/signature for CLOB V2, tight limits, then arm engine."));
children.push(bullet("Risk → kill switch drill before scaling capital."));
children.push(
  ops(
    "Polymarket rewards page ranking is mirrored by ORDER BY rewards_daily_rate DESC after syncRewardMarketsFromClob(). If rates look empty, re-run market/reward sync (paper tick or public sync routes).",
  ),
);

children.push(h2("6. Paper vs Live for farming"));
children.push(
  table(
    [
      ["", "Paper", "Live"],
      ["Market selection", "Same rate ranking when feed syncs", "Same ranking + real CLOB"],
      ["YES+NO pairing", "Simulated maker fills on live books", "Real CLOB posts when funded"],
      ["Reward USD from Polymarket", "Not paid (practice)", "Depends on real eligibility & program"],
      ["DB audit trail", "Full orders/trades/positions", "Full + on-chain/CLOB ids where applicable"],
    ],
    [2400, 3480, 3480],
  ),
);

children.push(pageBreak());

// Part IV
children.push(h1("Part IV — Live trading runbook"));
children.push(h2("1. Preconditions"));
children.push(num("Supabase schema applied via scripts/POLYBOOT_ONE_SCRIPT.sql."));
children.push(num(".env complete: Supabase URL/keys, WALLET_ENCRYPTION_KEY, POLYGON_RPC_URL, worker/cron secrets."));
children.push(num("node scripts/check-database-all.mjs reports FAIL=0."));
children.push(num("Operator account authenticated; admin only if required."));
children.push(num("Live wallet generated or imported on Wallets page."));
children.push(num("Funding path complete (pUSD / deposit wallet as required by Polymarket CLOB V2)."));
children.push(num("Optional funder_address + signature_type saved for deposit-wallet signing."));
children.push(num("Bot Rules limits configured conservatively."));

children.push(h2("2. Go-live sequence"));
children.push(num("Toggle top bar to Live."));
children.push(num("Open Dashboard — confirm live readiness signals."));
children.push(num("Open Diagnostics if market data appears stale."));
children.push(num("Bot Rules — set engine_running true for the target wallet (or place a single manual ticket on Live Engine)."));
children.push(num("Monitor positions, orders, fills, and risk utilization."));
children.push(num("When finished: pause engines, cancel residual orders, reconcile withdrawals if any."));

children.push(h2("3. Incident response"));
children.push(
  table(
    [
      ["Symptom", "Immediate action", "Follow-up"],
      ["Unexpected size / runaway", "Kill switch", "Review Bot Rules limits; inspect orders"],
      ["Cannot cancel", "Engine cancel-all + kill", "Check CLOB connectivity; Diagnostics"],
      ["Balances disagree", "Refresh on-chain / reconcile txs", "Audit wallet_transactions"],
      ["No markets", "Diagnostics + wait/retry", "Gamma cache / network path"],
      ["Auth loop", "Hard refresh; re-login", "Confirm publishable URL/keys"],
    ],
    [2400, 3200, 3760],
  ),
);

children.push(h2("4. Paper validation path (recommended before Live)"));
children.push(num("Toggle Paper."));
children.push(num("Confirm seeded paper wallets with cash."));
children.push(num("Arm Bot Rules with tight limits; start engine."));
children.push(num("Observe Dashboard fills/positions for several cycles."));
children.push(num("Place one manual paper order on Live Engine."));
children.push(num("Execute a kill drill; confirm idle state."));
children.push(num("Only then proceed to Live with minimal capital."));

children.push(pageBreak());
children.push(h1("Part V — Glossary"));
children.push(
  table(
    [
      ["Term", "Definition"],
      ["rate_per_day", "Polymarket rewards ranking metric; stored as rewards_daily_rate."],
      ["delta_neutral", "Default mode: balanced YES+NO set farming (not directional)."],
      ["buildDnQuotes", "Equal-qty YES+NO maker quote builder (dn-strategy)."],
      ["CLOB", "Central limit order book used by Polymarket for order matching."],
      ["Gamma", "Polymarket market discovery/metadata API."],
      ["paper_mode", "Wallet flag: true = simulated capital, false = live."],
      ["engine_running", "Autopilot arming flag on strategy_settings."],
      ["fill_trade_and_settle", "RPC that applies fills to balances/positions atomically."],
      ["pUSD", "Polymarket collateral unit used in modern CLOB flows."],
      ["funder_address", "Deposit/proxy wallet that holds collateral for certain signature types."],
      ["signature_type", "CLOB auth mode: EOA / proxy / Safe / POLY_1271."],
      ["RLS", "Row Level Security — Postgres policies scoping user data."],
      ["Kill switch", "Emergency halt of engines and cancellation of open orders."],
      ["Copy queue", "Durable work queue of mirror-trade intents."],
      ["Realtime", "Supabase publication streaming table changes to the UI."],
    ],
    [2800, 6560],
  ),
);

children.push(pageBreak());
children.push(h1("Part VI — Delivery acceptance checklist"));
children.push(bullet("Authentication: register/login without email challenge; session reaches dashboard."));
children.push(bullet("Paper: wallets seeded; engine produces orders/trades/positions in Supabase."));
children.push(bullet("Rewards farming: markets carry rewards_daily_rate; engine prefers rate DESC; default mode delta_neutral."));
children.push(bullet("YES+NO: paired entries use equal quantity strategy (dn-strategy); no naked single-leg DN quotes."));
children.push(bullet("Markets: event list loads; market detail navigable."));
children.push(bullet("Bot Rules: limits persist; engine_running toggles; mode delta_neutral available."));
children.push(bullet("Risk: kill switch stops engines."));
children.push(bullet("Wallets: generate/import live wallet; secrets not readable from client."));
children.push(bullet("Withdrawals: rows visible with status lifecycle."));
children.push(bullet("Copy / Rewards / Analytics: pages render; no hard crashes."));
children.push(bullet("Admin gate: non-admin blocked; admin pages load when role granted."));
children.push(bullet("Health API: database healthy; trading_engine reported."));
children.push(bullet("Database check: FAIL=0 on check-database-all.mjs."));
children.push(spacer(160));
children.push(
  ops(
    "Demo credentials for acceptance: learner@polyboot.test / LearnPoly123! — rotate for production handoff.",
  ),
);
children.push(spacer(200));
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [
      new TextRun({
        text: "— End of PolyBoot Client Operations Guide —",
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
        paragraph: { spacing: { before: 300, after: 140 }, outlineLevel: 0 },
      },
      {
        id: "Heading2",
        name: "Heading 2",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { size: 24, bold: true, font: "Calibri", color: INK },
        paragraph: { spacing: { before: 220, after: 90 }, outlineLevel: 1 },
      },
      {
        id: "Heading3",
        name: "Heading 3",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { size: 20, bold: true, font: "Calibri", color: ACCENT },
        paragraph: { spacing: { before: 160, after: 70 }, outlineLevel: 2 },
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
                  text: "PolyBoot  ·  Client Operations Guide",
                  font: "Calibri",
                  size: 15,
                  color: "64748B",
                }),
                new TextRun({
                  text: "   ·   Confidential",
                  font: "Calibri",
                  size: 15,
                  color: "94A3B8",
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
                  text: "  ·  Live capital risk applies in Live mode  ·  v4.2",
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

const docxName = "PolyBoot-Client-Operations-Guide.docx";
const docxPath = path.join(outDir, docxName);
const buffer = await Packer.toBuffer(doc);
fs.writeFileSync(docxPath, buffer);
fs.copyFileSync(docxPath, path.join(root, docxName));

// ── Professional HTML with embedded screenshots ──────────────────────────
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function imgTag(id, title) {
  const rel = `scripts/out/guide-screens/${id}.png`;
  const abs = path.join(screenDir, `${id}.png`);
  if (!fs.existsSync(abs)) {
    return `<p class="missing">Screenshot pending: ${esc(id)} — run capture-guide-screens.mjs</p>`;
  }
  // For HTML in root, path is scripts/out/...
  // Also copy-friendly path for out folder version
  return `<figure><img src="${rel}" alt="${esc(title)}" loading="lazy"/><figcaption>Figure — ${esc(title)}</figcaption></figure>`;
}

let pagesHtml = "";
for (const page of PAGE_SPECS) {
  pagesHtml += `
  <article class="page-card" id="${esc(page.id)}">
    <h2>${esc(page.title)}</h2>
    <p class="route"><code>${esc(page.route)}</code></p>
    ${imgTag(page.id, page.title)}
    <h3>Purpose</h3>
    <p>${esc(page.purpose)}</p>
    <h3>Operator surfaces</h3>
    <ul>${page.surfaces.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
    <div class="grid2">
      <div><h3>Paper mode</h3><p>${esc(page.paper)}</p></div>
      <div><h3>Live mode</h3><p>${esc(page.live)}</p></div>
    </div>
    <h3>Advanced notes</h3>
    <ul>${page.advanced.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
  </article>`;
}

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>PolyBoot Client Operations Guide</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Serif:wght@600;700&display=swap');
  :root {
    --ink:#0f172a; --muted:#334155; --blue:#1e3a8a; --accent:#1d4ed8;
    --line:#cbd5e1; --bg:#f8fafc; --card:#fff; --ok:#166534; --bad:#991b1b;
  }
  * { box-sizing:border-box; }
  body {
    margin:0; font-family:"IBM Plex Sans", system-ui, sans-serif;
    color:var(--muted); background:var(--bg); line-height:1.55; font-size:16px;
  }
  .wrap { max-width:980px; margin:0 auto; padding:28px 20px 80px; }
  .cover {
    background:linear-gradient(145deg,#0f172a,#1e3a8a 55%,#1d4ed8);
    color:#e2e8f0; border-radius:18px; padding:48px 36px; margin-bottom:28px;
  }
  .cover h1 { font-family:"IBM Plex Serif", Georgia, serif; font-size:2.4rem; margin:0 0 8px; color:#fff; }
  .cover h2 { font-weight:500; font-size:1.25rem; margin:0 0 16px; color:#bfdbfe; }
  .cover p { margin:8px 0; color:#cbd5e1; }
  .pill { display:inline-block; background:rgba(255,255,255,.12); border:1px solid rgba(255,255,255,.2);
    padding:6px 12px; border-radius:999px; font-size:.8rem; font-weight:600; letter-spacing:.03em; }
  nav.toc, .card, .page-card {
    background:var(--card); border:1px solid var(--line); border-radius:14px;
    padding:22px 24px; margin:16px 0;
  }
  h1 { font-family:"IBM Plex Serif", Georgia, serif; color:var(--blue); font-size:1.55rem; margin:28px 0 12px; }
  h2 { font-family:"IBM Plex Serif", Georgia, serif; color:var(--ink); font-size:1.25rem;
    margin:0 0 8px; border-bottom:2px solid #bfdbfe; padding-bottom:6px; }
  h3 { color:var(--accent); font-size:1rem; margin:16px 0 6px; }
  p { margin:0 0 10px; }
  ul, ol { margin:6px 0 12px; padding-left:1.2rem; }
  li { margin:4px 0; }
  table { width:100%; border-collapse:collapse; margin:12px 0 16px; font-size:.92rem; }
  th, td { border:1px solid var(--line); padding:9px 11px; text-align:left; vertical-align:top; }
  th { background:var(--blue); color:#fff; }
  tr:nth-child(even) td { background:#f8fafc; }
  td:first-child { font-weight:600; color:var(--ink); }
  code { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:.88em;
    background:#f1f5f9; padding:1px 6px; border-radius:4px; color:var(--ink); }
  .route { margin-bottom:12px; }
  figure { margin:14px 0 18px; background:#0b1220; border-radius:12px; overflow:hidden;
    border:1px solid #1e293b; }
  figure img { display:block; width:100%; height:auto; }
  figcaption { font-size:.82rem; color:#94a3b8; padding:8px 12px; background:#0f172a; }
  .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
  @media (max-width:800px) { .grid2 { grid-template-columns:1fr; } }
  .grid2 > div { background:#f8fafc; border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
  .note, .caution, .ops { border-radius:10px; padding:12px 14px; margin:12px 0; }
  .note { background:#eff6ff; border-left:4px solid var(--accent); color:var(--ink); }
  .caution { background:#fef2f2; border-left:4px solid var(--bad); color:var(--ink); }
  .ops { background:#f0fdf4; border-left:4px solid var(--ok); color:var(--ink); }
  .missing { color:var(--bad); font-style:italic; }
  nav.toc a { color:var(--accent); text-decoration:none; font-weight:500; }
  nav.toc a:hover { text-decoration:underline; }
  footer { text-align:center; color:#94a3b8; font-size:.85rem; margin-top:32px; }
  @media print {
    body { background:#fff; }
    .cover { break-after:page; }
    .page-card { break-inside:avoid; }
    figure { break-inside:avoid; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="cover">
    <div class="pill">CLIENT OPERATIONS GUIDE · v4.2</div>
    <h1>PolyBoot</h1>
    <h2>End-to-End Product &amp; Trading Manual</h2>
    <p>Professional reference for operators and technical stakeholders.</p>
    <p>Paper simulation · Live CLOB · <b>Delta-neutral YES/NO rewards farming</b> · Risk · Copy trading</p>
    <p>Focus: Polymarket-style <code>rate_per_day</code> liquidity farming with balanced YES+NO sets.</p>
    <p>Live UI screenshots included from the running application.</p>
  </header>

  <nav class="toc">
    <h2 style="border:0;margin-top:0">Contents</h2>
    <ol>
      <li><a href="#part1">Operating model</a></li>
      <li><a href="#part2">Page reference with screenshots</a>
        <ul>${PAGE_SPECS.map((p) => `<li><a href="#${esc(p.id)}">${esc(p.title)}</a></li>`).join("")}</ul>
      </li>
      <li><a href="#part3">Rewards farming (neutral YES/NO)</a></li>
      <li><a href="#part4">Live trading runbook</a></li>
      <li><a href="#part5">Glossary</a></li>
      <li><a href="#part6">Acceptance checklist</a></li>
    </ol>
  </nav>

  <section class="card" id="part1">
    <h1>Part I — Operating model</h1>
    <h2>Platform overview</h2>
    <p>PolyBoot is an institutional-style trading terminal for Polymarket liquidity operations. The browser UI calls authenticated server functions; durable state lives in Supabase. Live execution submits real CLOB orders; Paper reuses real books but settles simulated fills into the same schema.</p>
    <table>
      <tr><th>Layer</th><th>Responsibility</th></tr>
      <tr><td>UI</td><td>Navigation, mode toggle, operator workflows, realtime refresh</td></tr>
      <tr><td>Server functions</td><td>Trading, wallet crypto, engines, admin</td></tr>
      <tr><td>Supabase</td><td>Users, wallets, markets, orders, trades, risk, rewards, RLS</td></tr>
      <tr><td>Polymarket adapters</td><td>Gamma discovery, CLOB books/orders</td></tr>
      <tr><td>Workers / public APIs</td><td>Paper ticks, deposit polls, copy-queue, heartbeats</td></tr>
    </table>

    <h2>Paper vs Live</h2>
    <table>
      <tr><th>Dimension</th><th>Paper</th><th>Live</th></tr>
      <tr><td>Capital</td><td>Simulated ledger</td><td>Real collateral / pUSD</td></tr>
      <tr><td>Orders</td><td>DB + matcher</td><td>CLOB + DB mirror</td></tr>
      <tr><td>Fills</td><td>simulateFill vs live books</td><td>Exchange fills + settlement RPCs</td></tr>
      <tr><td>Keys</td><td>Not required for starter paper</td><td>Encrypted at rest; server-side only</td></tr>
      <tr><td>Fund risk</td><td>None</td><td>Full market &amp; operational risk</td></tr>
    </table>
    <div class="caution"><b>Caution:</b> Live mode can deploy real capital. Validate readiness and kill-switch behavior before enabling size.</div>

    <h2>Shell &amp; security</h2>
    <ul>
      <li>Left nav: Cockpit · Autopilot · Account · System</li>
      <li>Top bar: autopilot status, Paper|Live, balances, Admin, profile, logout</li>
      <li>Publishable key in browser (RLS); service role server-only</li>
      <li>Client cannot SELECT <code>encrypted_private_key</code></li>
      <li>Admin routes require <code>user_roles.role = admin</code></li>
    </ul>
    <div class="ops"><b>Operations:</b> Demo operator <code>learner@polyboot.test</code> / <code>LearnPoly123!</code> — rotate for production.</div>
  </section>

  <h1 id="part2">Part II — Page reference</h1>
  ${pagesHtml}

  <section class="card" id="part3">
    <h1>Part III — Rewards farming (neutral YES / NO)</h1>
    <p><b>Product focus:</b> liquidity rewards farming with <b>delta-neutral YES+NO</b> exposure — the same problem space as Polymarket’s rewards leaderboard sorted by <code>rate_per_day</code>
      (<a href="https://polymarket.com/rewards?id=rate_per_day&amp;desc=true" target="_blank" rel="noopener">polymarket.com/rewards?id=rate_per_day&amp;desc=true</a>).</p>
    <p>Default strategy mode is <code>delta_neutral</code>. The bot is not primarily a directional “pick the winner” system.</p>

    <h2>What we optimize for</h2>
    <table>
      <tr><th>Goal</th><th>How PolyBoot does it</th></tr>
      <tr><td>High <code>rate_per_day</code> markets</td><td>CLOB sampling/reward feed → <code>rewards_daily_rate</code>; engine <code>ORDER BY rate DESC</code></td></tr>
      <tr><td>Two-sided liquidity</td><td>Paired <b>BUY YES + BUY NO</b> (equal quantity) via <code>dn-strategy</code></td></tr>
      <tr><td>Neutral set risk</td><td>Enter only when <code>pYes + pNo &lt; ~$1</code> so a complete set is never-lose at resolution</td></tr>
      <tr><td>Reward eligibility</td><td>Respect <code>rewards_max_spread</code> / <code>rewards_min_size</code>; score with reward-engine</td></tr>
      <tr><td>Maker style</td><td>Rest on bid (earn spread + rewards) instead of lifting both asks</td></tr>
    </table>

    <h2>End-to-end farming flow</h2>
    <pre style="background:#0f172a;color:#e2e8f0;padding:16px 18px;border-radius:12px;overflow:auto;font-size:13px;line-height:1.45">1) syncRewardMarketsFromClob()
      → markets.rewards_daily_rate  (= rate_per_day)
      → rewards_max_spread, rewards_min_size, YES/NO token IDs

2) Bot Rules: mode = delta_neutral, engine_running = ON

3) Paper / live tick selects markets
      ORDER BY rewards_daily_rate DESC   ← same idea as rewards page sort

4) buildDnQuotes(market)
      BUY YES @ maker bid   +   BUY NO @ maker bid
      EQUAL size on both legs  ← neutral / set farming
      Skip market if either leg fails (no naked side)

5) Safety gate
      only if price_YES + price_NO &lt; ~$1.00
      settlement: one side pays $1 → profit ≈ 1 − (pYes+pNo) per set

6) Fills → fill_trade_and_settle
      orders / trades / positions / balance_usdc

7) Reward Engine
      score spread, size, mid distance, inventory w≈0.5
      eligible only inside market reward rules

8) Exit (paper simple engine)
      hold complete YES+NO set; sell both when bids cover cost
      never sell the set below entry cost</pre>

    <h2>YES / NO neutral math</h2>
    <p>Cost of a set = <code>Q × (pYes + pNo)</code>. At resolution one outcome pays <code>Q × $1</code>.
      If entry enforced <code>pYes + pNo &lt; 1</code>, profit is <code>Q × (1 − pYes − pNo)</code> <b>regardless of which side wins</b>.</p>
    <div class="caution"><b>Caution:</b> One-sided inventory is not delta-neutral. <code>buildDnQuotes</code> returns empty if either YES or NO leg fails — never leaves a naked leg.</div>

    <h2>Code map</h2>
    <table>
      <tr><th>Component</th><th>Path</th><th>Role</th></tr>
      <tr><td>Reward market ingest</td><td><code>src/lib/reward-markets.server.ts</code></td><td>CLOB sampling → <code>rewards_daily_rate</code></td></tr>
      <tr><td>Paper farming tick</td><td><code>src/lib/paper-tick-simple.server.ts</code></td><td>Rank by rate DESC; maker DN entry/exit</td></tr>
      <tr><td>YES+NO quotes</td><td><code>src/lib/dn-strategy.ts</code></td><td>Equal-qty dual BUY + pair ceiling</td></tr>
      <tr><td>Reward score</td><td><code>src/lib/reward-engine.ts</code></td><td><code>delta_neutral</code> scoring + eligibility</td></tr>
      <tr><td>Live autopilot</td><td><code>src/lib/live-trading.functions.ts</code></td><td>Default mode <code>delta_neutral</code></td></tr>
      <tr><td>UI — rules</td><td><code>/strategy</code></td><td>Mode, limits, engine ON/OFF</td></tr>
      <tr><td>UI — scoring</td><td><code>/reward-engine</code></td><td>Ticks / midpoints</td></tr>
      <tr><td>UI — audit</td><td><code>/rewards</code></td><td>Historical rewards ledger</td></tr>
    </table>

    <h2>Operator checklist</h2>
    <ol>
      <li>Bot Rules → mode <b>Delta Neutral</b></li>
      <li>Paper first: confirm <code>rewards_daily_rate</code> populated and paired YES/NO activity</li>
      <li>Dashboard / Engine → both outcomes on the same market when filled</li>
      <li>Reward Engine → eligibility (spread/size) before Live size</li>
      <li>Live: fund, optional funder/signature, tight limits, arm engine</li>
      <li>Risk → kill-switch drill before scaling</li>
    </ol>
    <div class="ops"><b>Operations:</b> Empty rates usually mean reward sync has not run — paper tick calls <code>syncRewardMarketsFromClob()</code>, or use public sync routes with cron secret.</div>

    <h2>Paper vs Live for farming</h2>
    <table>
      <tr><th></th><th>Paper</th><th>Live</th></tr>
      <tr><td>Market selection</td><td>Rate ranking when feed syncs</td><td>Same ranking + real CLOB</td></tr>
      <tr><td>YES+NO pairing</td><td>Simulated maker fills on live books</td><td>Real CLOB posts when funded</td></tr>
      <tr><td>Polymarket reward USD</td><td>Not paid (practice)</td><td>Depends on real eligibility &amp; program</td></tr>
      <tr><td>DB audit</td><td>Full ledger</td><td>Full + CLOB/on-chain ids where applicable</td></tr>
    </table>
  </section>

  <section class="card" id="part4">
    <h1>Part IV — Live trading runbook</h1>
    <h2>Preconditions</h2>
    <ol>
      <li>Schema applied: <code>scripts/POLYBOOT_ONE_SCRIPT.sql</code></li>
      <li><code>.env</code> complete (Supabase, encryption, RPC, secrets)</li>
      <li><code>node scripts/check-database-all.mjs</code> → FAIL=0</li>
      <li>Live wallet generated/imported; funding path complete</li>
      <li>Optional CLOB funder_address / signature_type configured</li>
      <li>Bot Rules: <b>delta_neutral</b> + conservative limits</li>
    </ol>
    <h2>Go-live sequence</h2>
    <ol>
      <li>Toggle <b>Live</b></li>
      <li>Dashboard — confirm readiness</li>
      <li>Diagnostics if market data is stale</li>
      <li>Bot Rules — arm engine <em>or</em> place a single Live Engine ticket</li>
      <li>Monitor risk, orders, fills (expect paired YES/NO when DN)</li>
      <li>Pause engines; cancel residuals; reconcile withdrawals</li>
    </ol>
    <h2>Incident response</h2>
    <table>
      <tr><th>Symptom</th><th>Immediate</th><th>Follow-up</th></tr>
      <tr><td>Runaway size</td><td>Kill switch</td><td>Review limits &amp; orders</td></tr>
      <tr><td>Cancel failure</td><td>Cancel-all + kill</td><td>Diagnostics / CLOB path</td></tr>
      <tr><td>Balance mismatch</td><td>Refresh on-chain / reconcile</td><td>Audit wallet_transactions</td></tr>
      <tr><td>Empty markets / zero rates</td><td>Retry reward/market sync</td><td>Gamma + CLOB sampling path</td></tr>
    </table>
    <div class="note"><b>Note:</b> Complete Paper farming validation (paired fills + kill drill) before Live capital.</div>
  </section>

  <section class="card" id="part5">
    <h1>Part V — Glossary</h1>
    <table>
      <tr><th>Term</th><th>Definition</th></tr>
      <tr><td>rate_per_day</td><td>Polymarket rewards ranking metric; stored as <code>rewards_daily_rate</code></td></tr>
      <tr><td>delta_neutral</td><td>Default mode: balanced YES+NO set farming, not directional bets</td></tr>
      <tr><td>CLOB</td><td>Polymarket central limit order book</td></tr>
      <tr><td>Gamma</td><td>Market discovery / metadata API</td></tr>
      <tr><td>paper_mode</td><td>Wallet flag: simulated vs live capital</td></tr>
      <tr><td>engine_running</td><td>Autopilot arming flag</td></tr>
      <tr><td>fill_trade_and_settle</td><td>Atomic fill settlement RPC</td></tr>
      <tr><td>buildDnQuotes</td><td>Equal-qty YES+NO maker quote builder</td></tr>
      <tr><td>funder_address</td><td>Deposit/proxy collateral wallet</td></tr>
      <tr><td>signature_type</td><td>EOA / proxy / Safe / POLY_1271</td></tr>
      <tr><td>Kill switch</td><td>Emergency halt + cancel path</td></tr>
    </table>
  </section>

  <section class="card" id="part6">
    <h1>Part VI — Acceptance checklist</h1>
    <ul>
      <li>Auth: register/login without email challenge</li>
      <li>Paper: engine produces orders/trades/positions in Supabase</li>
      <li>Rewards farming: <code>rewards_daily_rate</code> populated; ranking DESC; default <code>delta_neutral</code></li>
      <li>YES+NO equal-qty pairing (no naked DN single-leg quotes)</li>
      <li>Markets load; Bot Rules persist; Risk kill works</li>
      <li>Wallets: live key encrypted; secrets not client-readable</li>
      <li>Withdrawals status lifecycle visible</li>
      <li>Admin gate correct for role</li>
      <li>Health API healthy; database check FAIL=0</li>
    </ul>
  </section>

  <footer>PolyBoot Client Operations Guide · Confidential · Live mode involves real capital risk</footer>
</div>
</body>
</html>`;

const htmlName = "PolyBoot-Client-Operations-Guide.html";
const htmlPath = path.join(outDir, htmlName);
fs.writeFileSync(htmlPath, html, "utf8");
// Root copy: fix image paths relative to project root
fs.writeFileSync(path.join(root, htmlName), html, "utf8");

// Also keep legacy filenames pointing users to new names via short HTML redirect note
const legacyNote = `<!-- Moved to PolyBoot-Client-Operations-Guide.html — professional operations guide with screenshots -->
<meta http-equiv="refresh" content="0; url=PolyBoot-Client-Operations-Guide.html"/>
<p>Redirecting to <a href="PolyBoot-Client-Operations-Guide.html">PolyBoot Client Operations Guide</a>.</p>`;
fs.writeFileSync(path.join(root, "PolyBoot-Client-User-Guide.html"), legacyNote, "utf8");

console.log("Wrote:");
console.log(" ", docxPath);
console.log(" ", path.join(root, docxName));
console.log(" ", htmlPath);
console.log(" ", path.join(root, htmlName));
console.log(
  "Screens on disk:",
  PAGE_SPECS.filter((p) => fs.existsSync(path.join(screenDir, `${p.id}.png`))).length,
  "/",
  PAGE_SPECS.length,
);

// Self-contained HTML: base64-embed images so a single file works when emailed
try {
  const { spawnSync } = await import("child_process");
  const r = spawnSync(process.execPath, [path.join(root, "scripts", "embed-guide-images.mjs")], {
    cwd: root,
    encoding: "utf8",
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.status !== 0) {
    console.warn("embed-guide-images failed:", r.stderr || r.status);
  }
} catch (e) {
  console.warn("Could not auto-embed images:", e.message);
}
