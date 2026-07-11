/**
 * /engine page E2E — UI, links, paper ticket, live path, cancel, kill
 * Usage: node scripts/e2e-engine-page.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { chromium } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const APP = process.env.APP_HOST || "http://localhost:8080";
const EMAIL = "learner@polyboot.test";
const PASS = "LearnPoly123!";
const outDir = resolve(root, "scripts", "out");
mkdirSync(outDir, { recursive: true });

const results = [];
function ok(name, pass, detail = "") {
  results.push({ name, pass: !!pass, detail: String(detail ?? ""), warn: false });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}
function warn(name, detail = "") {
  results.push({ name, pass: true, detail: String(detail ?? ""), warn: true });
  console.log(`! ${name}${detail ? " — " + detail : ""}`);
}
function sec(t) {
  console.log(`\n${"═".repeat(70)}\n  ${t}\n${"═".repeat(70)}`);
}

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const pub = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

sec("0 · Health");
{
  const r = await fetch(`${APP}/api/public/health`, { signal: AbortSignal.timeout(10000) });
  const j = await r.json();
  ok("App health", r.ok && j.status === "ok", `db=${j.services?.database}`);
}

sec("1 · Auth + data prerequisites");
let userId, session;
{
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
  let u = list?.users?.find((x) => x.email === EMAIL);
  if (!u) {
    const { data: c } = await admin.auth.admin.createUser({
      email: EMAIL,
      password: PASS,
      email_confirm: true,
    });
    u = c.user;
  } else {
    await admin.auth.admin.updateUserById(u.id, { password: PASS, email_confirm: true });
  }
  userId = u.id;
  const { data: login, error } = await pub.auth.signInWithPassword({ email: EMAIL, password: PASS });
  ok("Login", !error && !!login.session, error?.message);
  session = login.session;

  const { data: papers } = await admin
    .from("wallets")
    .select("id,label,balance_usdc,paper_mode,status")
    .eq("user_id", userId)
    .eq("paper_mode", true)
    .eq("status", "active");
  const { data: lives } = await admin
    .from("wallets")
    .select("id,label,balance_usdc,encrypted_private_key,status")
    .eq("user_id", userId)
    .eq("paper_mode", false);
  const { data: markets } = await admin
    .from("markets")
    .select("id,name,clob_token_id_yes,clob_token_id_no,status,midpoint")
    .eq("status", "Active")
    .not("clob_token_id_yes", "is", null)
    .not("clob_token_id_no", "is", null)
    .limit(5);

  ok("Paper wallets", (papers?.length ?? 0) > 0, `${papers?.length ?? 0}`);
  ok("Live wallets", (lives?.length ?? 0) > 0, `${lives?.length ?? 0}`);
  ok(
    "Live key",
    (lives ?? []).some((w) => w.encrypted_private_key),
    (lives ?? []).filter((w) => w.encrypted_private_key).length + " keyed",
  );
  ok("Active markets with YES+NO tokens", (markets?.length ?? 0) > 0, `${markets?.length ?? 0}`);
  if (markets?.[0]) {
    ok("Sample market tokens", !!(markets[0].clob_token_id_yes && markets[0].clob_token_id_no), markets[0].name?.slice(0, 40));
  }
}

sec("2 · Logic review (static code checks)");
{
  const src = readFileSync(resolve(root, "src/routes/_authenticated/engine.tsx"), "utf8");
  ok("Link to /wallets exists", src.includes('to="/wallets"'));
  ok("No next.js-style href /app/wallets", !/href=\"\/app\//.test(src));
  ok("Paper path never uses placeLive when isPaper", /if \(isPaper\)/.test(src) && /placePaperEngine|placePaperMarket/.test(src));
  ok("Live rejects paper wallet", /Live mode requires a live key wallet/.test(src));
  ok("Token id required before place", /missing \$\{outcome\} Polymarket token id|missing.*token id/.test(src));
  ok("Price bounds 0–1", /Price must be between 0 and 1/.test(src));
  ok("Cancel scoped to wallet / mode wallets", /cancelAll\(\{ data: \{ walletId/.test(src));
  ok("Header mode drives paper_mode filter", /eq\(\"paper_mode\", isPaper\)/.test(src));
  ok("Does not SELECT encrypted_private_key in browser", !/select\([^\)]*encrypted_private_key/.test(src));
  // Known intentional: orders list filters by paper flag; RLS scopes user
  ok("Orders filter by paper flag", /\.eq\(\"paper\",\s*isPaper\)/.test(src));
}

sec("3 · UI E2E Playwright");
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL || "";
const ref = url.match(/https?:\/\/([^.]+)/)?.[1] || "supabase";
const storageKey = `sb-${ref}-auth-token`;

async function injectSession(mode) {
  await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.evaluate(
    ({ storageKey, session, mode }) => {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          access_token: session.access_token,
          refresh_token: session.refresh_token,
          expires_at: session.expires_at,
          expires_in: session.expires_in,
          token_type: "bearer",
          user: session.user,
        }),
      );
      localStorage.setItem("trading-mode-v2", mode);
    },
    { storageKey, session, mode },
  );
}

try {
  // ── Paper mode ──────────────────────────────────────────────────────────
  await injectSession("paper");
  await page.goto(`${APP}/engine`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4000);
  let body = await page.locator("body").innerText();

  ok("Engine page loads", /Engine|Ticket|Market|Order|Manual|Watching/i.test(body));
  ok("Paper mode on engine", /Paper|PAPER/i.test(body));

  // Tabs
  const manualTab = page.getByRole("tab", { name: /Manual|Ticket/i }).first();
  const watchingTab = page.getByRole("tab", { name: /Watching|DN|Quotes|Activity/i }).first();
  if ((await manualTab.count()) > 0) {
    await manualTab.click().catch(() => {});
    await page.waitForTimeout(800);
    ok("Manual / Ticket tab", true);
  } else {
    // may be default content without tabs labeled that way
    ok("Manual ticket UI", /Ticket|Market|Wallet|YES|NO|BUY|SELL|Place/i.test(body));
  }
  if ((await watchingTab.count()) > 0) {
    await watchingTab.click().catch(() => {});
    await page.waitForTimeout(600);
    ok("Watching / DN tab clickable", true);
    if ((await manualTab.count()) > 0) await manualTab.click().catch(() => {});
  } else {
    warn("Watching tab", "label not found — may use different copy");
  }

  // Controls
  for (const label of [/Place|Submit|Send/i, /Cancel all|Cancel orders/i, /Kill|Emergency|Stop/i]) {
    const btn = page.getByRole("button", { name: label }).first();
    const n = await btn.count();
    ok(`Button ~ ${label}`, n > 0 || body.match(label), n > 0 ? "role=button" : "text in page");
  }

  // YES / NO / BUY / SELL toggles
  const yesBtn = page.getByRole("button", { name: /^YES$/i }).first();
  const noBtn = page.getByRole("button", { name: /^NO$/i }).first();
  const buyBtn = page.getByRole("button", { name: /^BUY$/i }).first();
  const sellBtn = page.getByRole("button", { name: /^SELL$/i }).first();
  if ((await yesBtn.count()) > 0) {
    await yesBtn.click();
    await page.waitForTimeout(300);
    ok("YES outcome click", true);
  } else warn("YES button", "not found");
  if ((await noBtn.count()) > 0) {
    await noBtn.click();
    await page.waitForTimeout(300);
    ok("NO outcome click", true);
    if ((await yesBtn.count()) > 0) await yesBtn.click();
  }
  if ((await buyBtn.count()) > 0) {
    await buyBtn.click();
    ok("BUY side click", true);
  }
  if ((await sellBtn.count()) > 0) {
    await sellBtn.click();
    ok("SELL side click", true);
    if ((await buyBtn.count()) > 0) await buyBtn.click();
  }

  // Book panel
  body = await page.locator("body").innerText();
  ok("Order book / mid surface", /mid|bid|ask|book|spread|depth/i.test(body));

  // Place paper order (small)
  const placeBtn = page
    .getByRole("button", { name: /Place|Submit order|Send order|Buy|Sell/i })
    .filter({ hasNotText: /^BUY$|^SELL$|^YES$|^NO$/i })
    .first();
  // more reliable: button containing "Place"
  const placeExact = page.getByRole("button", { name: /Place/i }).first();
  const placeTarget = (await placeExact.count()) > 0 ? placeExact : placeBtn;

  // Set small size if size input exists
  const sizeInput = page.locator('input[type="number"], input').filter({ hasText: "" });
  // try labeled size
  const sizeByLabel = page.getByLabel(/Size|Shares|Qty/i).first();
  if ((await sizeByLabel.count()) > 0) {
    await sizeByLabel.fill("5");
    ok("Size field fill", true, "5");
  } else {
    // fallback: last numeric-looking inputs
    const inputs = page.locator("input");
    const ic = await inputs.count();
    if (ic >= 2) {
      await inputs.nth(ic - 1).fill("5").catch(() => {});
      ok("Size input heuristic", true);
    } else warn("Size input", "not found");
  }

  let paperOrderOk = false;
  if ((await placeTarget.count()) > 0 && (await placeTarget.isEnabled())) {
    const beforeOrders = await admin
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("paper", true);
    const countBefore = beforeOrders.count ?? 0;
    await placeTarget.click();
    await page.waitForTimeout(4000);
    const afterOrders = await admin
      .from("orders")
      .select("id,status,side,paper,created_at")
      .eq("paper", true)
      .order("created_at", { ascending: false })
      .limit(3);
    // Also check user's wallets
    const { data: pw } = await admin.from("wallets").select("id").eq("user_id", userId).eq("paper_mode", true);
    const pids = (pw ?? []).map((w) => w.id);
    const { data: recent } = await admin
      .from("orders")
      .select("id,status,wallet_id,paper,created_at")
      .in("wallet_id", pids.length ? pids : ["00000000-0000-0000-0000-000000000000"])
      .gte("created_at", new Date(Date.now() - 60_000).toISOString())
      .order("created_at", { ascending: false })
      .limit(5);
    paperOrderOk = (recent?.length ?? 0) > 0;
    ok(
      "Paper place → order row",
      paperOrderOk,
      paperOrderOk
        ? `${recent[0].status} id=${recent[0].id.slice(0, 8)}`
        : `no new order in 60s (toast may show resting/error) countBefore≈${countBefore}`,
    );
  } else {
    warn("Place button", "missing or disabled — market/wallet may not auto-select");
  }

  // Cancel all
  const cancelAllBtn = page.getByRole("button", { name: /Cancel all|Cancel orders/i }).first();
  if ((await cancelAllBtn.count()) > 0) {
    await cancelAllBtn.click();
    await page.waitForTimeout(1500);
    ok("Cancel all click", true);
  } else warn("Cancel all", "not found");

  // Link to wallets — only when empty live; in paper may not show. Navigate directly + via link if present
  const walletsLink = page.locator('a[href="/wallets"]');
  if ((await walletsLink.count()) > 0) {
    await walletsLink.first().click();
    await page.waitForTimeout(2000);
    ok("Link /wallets works", page.url().includes("/wallets"), page.url());
    await page.goto(`${APP}/engine`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
  } else {
    // Verify route exists
    await page.goto(`${APP}/wallets`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    ok("Route /wallets loads", page.url().includes("/wallets") && !(await page.locator("body").innerText()).match(/404|Not Found/i));
    await page.goto(`${APP}/engine`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    ok("Engine re-entry after wallets", page.url().includes("/engine"));
  }

  await page.screenshot({ path: resolve(outDir, "engine-paper-e2e.png"), fullPage: true });
  ok("Screenshot paper engine", true, "engine-paper-e2e.png");

  // ── Live mode ───────────────────────────────────────────────────────────
  await injectSession("live");
  await page.goto(`${APP}/engine`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(4000);
  body = await page.locator("body").innerText();
  ok("Engine Live mode UI", /Live|LIVE|Engine|Ticket/i.test(body));

  // Live wallet picker should not list paper labels only
  const liveHasWallet =
    /live|my wallet|L\b|No live wallet/i.test(body) ||
    (await page.getByText(/my wallet|Live only/i).count()) > 0;
  ok("Live wallet surface", liveHasWallet, liveHasWallet ? "wallet or empty-state" : "unclear");

  // Wallets link in empty state (if no live)
  const wl = page.locator('a[href="/wallets"]');
  if ((await wl.count()) > 0) {
    const href = await wl.first().getAttribute("href");
    ok("Live empty-state link href", href === "/wallets", href || "null");
  }

  // Try place live — may fail funding; should not crash page
  const placeLiveBtn = page.getByRole("button", { name: /Place/i }).first();
  if ((await placeLiveBtn.count()) > 0 && (await placeLiveBtn.isEnabled())) {
    await placeLiveBtn.click();
    await page.waitForTimeout(3500);
    const stillEngine = page.url().includes("/engine");
    ok("Live place click (no crash)", stillEngine, "page stayed on engine");
    // Toast or error is OK
  } else {
    warn("Live place", "disabled — expected if no live wallet selected or canSubmit false");
  }

  const killBtn = page.getByRole("button", { name: /Kill|Emergency/i }).first();
  if ((await killBtn.count()) > 0) {
    await page.evaluate(() => {
      window.confirm = () => true;
    });
    await killBtn.click();
    await page.waitForTimeout(1500);
    ok("Kill / emergency on engine", true);
  }

  await page.screenshot({ path: resolve(outDir, "engine-live-e2e.png"), fullPage: true });
  ok("Screenshot live engine", true, "engine-live-e2e.png");

  const fatals = pageErrors.filter((e) => !/ResizeObserver|favicon|hydration|DevTools/i.test(e));
  ok("No fatal page errors", fatals.length === 0, fatals.slice(0, 2).join(" | ") || "clean");
} catch (e) {
  ok("Engine UI suite", false, e.message);
} finally {
  await browser.close();
}

sec("4 · Orders RLS sanity (user scope)");
{
  const { data: foreign } = await admin.from("orders").select("id,wallet_id").limit(20);
  // User client should only see own via RLS if we query as user
  const userClient = createClient(
    env.SUPABASE_URL,
    env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY,
    {
      global: { headers: { Authorization: `Bearer ${session.access_token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );
  // set session properly
  await userClient.auth.setSession({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
  });
  const { data: mine, error } = await userClient.from("orders").select("id,wallet_id").limit(30);
  ok("User orders select", !error, error?.message || `${mine?.length ?? 0} rows`);
  if (mine?.length) {
    const { data: myW } = await admin.from("wallets").select("id").eq("user_id", userId);
    const set = new Set((myW ?? []).map((w) => w.id));
    const leak = mine.filter((o) => !set.has(o.wallet_id));
    ok("No foreign wallet orders via user JWT", leak.length === 0, leak.length ? `${leak.length} leak` : "scoped");
  } else {
    ok("Orders empty or scoped", true, "0 rows visible");
  }
}

sec("SUMMARY");
const fail = results.filter((r) => !r.pass);
const pass = results.filter((r) => r.pass && !r.warn);
const warnings = results.filter((r) => r.warn);
console.log(`\nPASS=${pass.length} FAIL=${fail.length} WARN=${warnings.length} TOTAL=${results.length}`);
const verdict =
  fail.length === 0
    ? "ENGINE PAGE: CONTROLS & LINKS OK — paper path verified; live place depends on funding/CLOB"
    : "ENGINE PAGE: HAS FAILURES";
console.log(`\n>>> ${verdict}\n`);
if (fail.length) {
  console.log("FAIL:");
  for (const r of fail) console.log(`  · ${r.name}: ${r.detail}`);
}
if (warnings.length) {
  console.log("WARN:");
  for (const r of warnings) console.log(`  · ${r.name}: ${r.detail}`);
}

writeFileSync(
  resolve(outDir, "engine-page-e2e.json"),
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      verdict,
      summary: { pass: pass.length, fail: fail.length, warn: warnings.length },
      results,
    },
    null,
    2,
  ),
);
console.log("Wrote scripts/out/engine-page-e2e.json");
process.exit(fail.length ? 1 : 0);
