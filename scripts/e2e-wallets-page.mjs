/**
 * Deep E2E: /wallets page load + crash detection + UI smoke
 * Usage: node scripts/e2e-wallets-page.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { chromium } from "playwright";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const APP = process.env.APP_HOST || "http://localhost:8080";
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const results = [];
function sec(t) {
  console.log(`\n${"═".repeat(70)}\n  ${t}\n${"═".repeat(70)}`);
}
function ok(name, pass, detail = "") {
  results.push({ name, pass: !!pass, detail: String(detail ?? "") });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}
function info(name, detail) {
  console.log(`ℹ ${name} — ${detail}`);
}

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const userClient = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const email = "learner@polyboot.test";
const password = "LearnPoly123!";

sec("0 · Auth + DB");
{
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
  let u = list?.users?.find((x) => x.email === email);
  if (!u) {
    const { data: created, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    ok("Create learner", !error && !!created?.user, error?.message);
    u = created?.user;
  } else {
    await admin.auth.admin.updateUserById(u.id, { password });
    ok("Learner exists", true, u.id.slice(0, 8));
  }
  const { error: le } = await userClient.auth.signInWithPassword({ email, password });
  ok("Password login", !le, le?.message);

  const { data: rows, error: wErr } = await admin
    .from("wallets")
    .select("id,label,address,paper_mode,status,balance_usdc")
    .eq("user_id", u.id);
  ok("Wallets in DB", !wErr && (rows?.length ?? 0) > 0, wErr?.message ?? `${rows?.length} rows`);
}

sec("1 · Playwright /wallets");
const outDir = resolve(root, "scripts", "out");
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const pageErrors = [];
const consoleErrors = [];
page.on("pageerror", (err) => pageErrors.push(String(err?.message || err)));
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text());
});

try {
  await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(800);
  await page.locator('input[type="email"]').first().fill(email);
  await page.locator('input[type="password"]').first().fill(password);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForTimeout(2500);

  await page.goto(`${APP}/wallets`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  // Wait for either wallet cards or empty state
  await page
    .waitForFunction(
      () => {
        const t = document.body?.innerText || "";
        return (
          /Live treasury|No wallets yet|Could not load wallets|my wallet|Paper wallets/i.test(t) &&
          !/This page didn't load/i.test(t)
        );
      },
      { timeout: 30_000 },
    )
    .catch(() => null);
  await page.waitForTimeout(2500);

  const body = await page.locator("body").innerText();
  info("url", page.url());
  info("title", await page.title());

  const crash = /This page didn't load|Something went wrong on our end/i.test(body);
  ok("No error-boundary crash", !crash, crash ? body.slice(0, 180) : "clean");
  ok("On /wallets", /\/wallets/i.test(page.url()), page.url());
  ok("Live treasury strip", /Live treasury/i.test(body));
  ok("Live wallet card", /my wallet|IMPORTED|On-chain pUSD|ON-CHAIN/i.test(body));
  ok("Paper wallets section", /Paper wallets|Prime Maker|Directional Alpha|Edge Liquidity/i.test(body));
  ok("Add wallet CTA", /Add wallet/i.test(body));

  // Dialogs
  const addBtn = page.locator('button:has-text("Add wallet")').first();
  await addBtn.click();
  await page.waitForTimeout(500);
  let t = await page.locator("body").innerText();
  ok("Add wallet dialog", /Generate|Import key|Watch-only/i.test(t));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  const txBtn = page.locator('button:has-text("Tx")').first();
  await txBtn.click();
  await page.waitForTimeout(500);
  t = await page.locator("body").innerText();
  ok("Tx dialog", /Transaction/i.test(t));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  const actBtn = page.locator('button:has-text("Activity")').first();
  await actBtn.click();
  await page.waitForTimeout(500);
  t = await page.locator("body").innerText();
  ok("Activity dialog", /Activity timeline|Audit log|No activity/i.test(t));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  // Open live wallet detail (tap card)
  const liveCard = page.locator('[role="button"]').filter({ hasText: /my wallet|IMPORTED/i }).first();
  if ((await liveCard.count()) > 0) {
    await liveCard.click();
    await page.waitForTimeout(800);
    t = await page.locator("body").innerText();
    ok("Detail dialog", /Private key|PolygonScan|Address|QR/i.test(t));
    await page.keyboard.press("Escape");
  } else {
    ok("Detail dialog", false, "live card not found");
  }

  // Deposit button on live card
  const dep = page.locator('button:has-text("Deposit")').first();
  if ((await dep.count()) > 0 && !(await dep.isDisabled())) {
    await dep.click();
    await page.waitForTimeout(800);
    t = await page.locator("body").innerText();
    ok("Deposit dialog", /Receive|pUSD|Polygon|copy|QR|address/i.test(t));
    await page.keyboard.press("Escape");
  } else {
    info("Deposit", "skipped (disabled or missing)");
    ok("Deposit dialog", true, "skipped");
  }

  await page.screenshot({ path: resolve(outDir, "wallets-page.png"), fullPage: true });
  info("screenshot", resolve(outDir, "wallets-page.png"));

  ok("No pageerror", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | ") || "none");

  // Only fail on real render bugs — ignore fetch network blips & hydration source attrs
  const critical = consoleErrors.filter(
    (e) =>
      /TypeError|ReferenceError|Cannot read|is not a function|WagmiProvider/i.test(e) &&
      !/Failed to fetch|hydrat|Download the React/i.test(e),
  );
  ok("No render-critical console errors", critical.length === 0, critical.slice(0, 3).join(" | ") || "none");
} catch (e) {
  ok("Playwright run", false, e.message);
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
}

sec("SUMMARY");
const pass = results.filter((r) => r.pass).length;
const fail = results.filter((r) => !r.pass).length;
console.log(`Passed: ${pass}  Failed: ${fail}  Total: ${results.length}`);
for (const r of results.filter((r) => !r.pass)) console.log(`  FAIL: ${r.name} — ${r.detail}`);
writeFileSync(resolve(outDir, "wallets-e2e.json"), JSON.stringify({ pass, fail, results, pageErrors }, null, 2));
process.exit(fail > 0 ? 1 : 0);
