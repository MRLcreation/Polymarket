/**
 * Deep E2E: /risk page + getRisk snapshot + kill switch wiring
 * node scripts/e2e-risk-deep.mjs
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

const results = [];
function ok(n, p, d = "") {
  results.push({ name: n, pass: !!p, detail: String(d ?? "") });
  console.log(`${p ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`);
}
function sec(t) {
  console.log(`\n══ ${t} ══`);
}

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const user = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let userId = null;

sec("0 · Auth");
{
  try {
    const r = await fetch(`${APP}/api/public/health`, { signal: AbortSignal.timeout(8000) });
    ok("App health", r.ok, `${Date.now()}`);
  } catch (e) {
    ok("App health", false, e.message);
  }
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
  let u = list?.users?.find((x) => x.email === EMAIL);
  if (!u) {
    const { data: c, error } = await admin.auth.admin.createUser({
      email: EMAIL,
      password: PASS,
      email_confirm: true,
    });
    ok("Create learner", !error);
    u = c?.user;
  } else {
    await admin.auth.admin.updateUserById(u.id, { password: PASS });
    ok("Learner ready", true, u.id.slice(0, 8));
  }
  userId = u.id;
  const { error: le } = await user.auth.signInWithPassword({ email: EMAIL, password: PASS });
  ok("Login", !le, le?.message);
}

sec("1 · Data model for risk snapshot");
{
  const { data: wallets } = await admin
    .from("wallets")
    .select("id,label,paper_mode,status,balance_usdc")
    .eq("user_id", userId);
  ok("Wallets for user", (wallets?.length ?? 0) > 0, `${wallets?.length}`);
  const ids = (wallets ?? []).map((w) => w.id);

  const { data: pos, error: pErr } = await admin
    .from("positions")
    .select("id,quantity,avg_price,status,wallet_id")
    .in("wallet_id", ids)
    .eq("status", "open");
  ok("Open positions query", !pErr, pErr?.message || `${pos?.length ?? 0} open`);

  const since = new Date(Date.now() - 864e5).toISOString();
  const { data: trades, error: tErr } = await admin
    .from("trades")
    .select("pnl,price,size,executed_at")
    .in("wallet_id", ids)
    .gte("executed_at", since);
  ok("Trades 24h query", !tErr, tErr?.message || `${trades?.length ?? 0} trades`);

  const { data: settings, error: sErr } = await admin
    .from("strategy_settings")
    .select("wallet_id,exposure_limit,daily_loss_limit,engine_running")
    .in("wallet_id", ids);
  ok("Strategy settings", !sErr, sErr?.message || `${settings?.length ?? 0} rows`);

  // Seed a sample risk event if none (optional)
  if (ids[0]) {
    const { data: evs } = await admin
      .from("risk_events")
      .select("id")
      .in("wallet_id", ids)
      .limit(1);
    if (!(evs?.length)) {
      const { error: eIns } = await admin.from("risk_events").insert({
        wallet_id: ids[0],
        type: "exposure",
        severity: "low",
        message: "E2E sample risk event",
        occurred_at: new Date().toISOString(),
      });
      ok("Seed sample risk_event", !eIns, eIns?.message || "inserted");
    } else {
      ok("Seed sample risk_event", true, "already has events");
    }
  }

  const exposure = (pos ?? []).reduce(
    (a, p) => a + Number(p.quantity ?? 0) * Number(p.avg_price ?? 0),
    0,
  );
  const dayPnl = (trades ?? []).reduce((a, t) => a + Number(t.pnl ?? 0), 0);
  ok("Exposure math finite", Number.isFinite(exposure), String(exposure));
  ok("Day PnL math finite", Number.isFinite(dayPnl), String(dayPnl));
}

sec("2 · Code contracts");
{
  const page = readFileSync(resolve(root, "src/routes/_authenticated/risk.tsx"), "utf8");
  const api = readFileSync(resolve(root, "src/lib/api.functions.ts"), "utf8");
  ok("Uses getRisk snapshot", /getRisk/.test(page));
  ok("Uses emergencyStop", /emergencyStop/.test(page));
  ok("Kill switch UI", /Kill switch|Octagon/.test(page));
  ok("Realtime invalidate risk-snapshot", /risk-snapshot/.test(page));
  ok("Safe event type render", /typeLabel|String\(a\.type/.test(page));
  ok("getRisk owner-scoped", /getRisk[\s\S]{0,800}user_id/.test(api) || /getRisk[\s\S]{0,1200}supabaseAdmin/.test(api));
  ok("getRisk soft system_logs", /system_logs[\s\S]{0,200}catch|try[\s\S]{0,300}system_logs/.test(api));
  ok("No bare a.type.replace crash path", !/a\.type\.replace/.test(page) || /String\(a\.type/.test(page));
  ok("Strategy limits from settings", /exposure_limit|daily_loss_limit|exposureLimit/.test(page));
}

sec("3 · Playwright /risk");
const outDir = resolve(root, "scripts", "out");
mkdirSync(outDir, { recursive: true });
try {
  const { data: login } = await user.auth.signInWithPassword({ email: EMAIL, password: PASS });
  const session = login?.session;
  const projectRef = (env.SUPABASE_URL || "").replace(/^https?:\/\//, "").split(".")[0];
  const storageKey = `sb-${projectRef}-auth-token`;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => {
    const m = String(e?.message || e);
    if (/hydrat|data-tsd-source/i.test(m)) return;
    pageErrors.push(m);
  });

  await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  if (session) {
    await page.evaluate(
      ({ key, sess }) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            access_token: sess.access_token,
            refresh_token: sess.refresh_token,
            expires_at: sess.expires_at,
            expires_in: sess.expires_in,
            token_type: sess.token_type,
            user: sess.user,
          }),
        );
      },
      { key: storageKey, sess: session },
    );
  }

  await page.goto(`${APP}/risk`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page
    .waitForFunction(
      () => {
        const t = document.body?.innerText || "";
        return (
          (/Risk Center|Exposure|Daily Loss|Infrastructure/i.test(t) &&
            !/didn't load/i.test(t)) ||
          /Sign in/i.test(t)
        );
      },
      { timeout: 30_000 },
    )
    .catch(() => null);
  await page.waitForTimeout(3000);

  const body = await page.locator("body").innerText();
  ok("No crash boundary", !/This page didn't load/i.test(body));
  ok("On /risk", /\/risk/i.test(page.url()), page.url());
  ok("Exposure Monitor", /Exposure/i.test(body));
  ok("Daily Loss Limit", /Daily Loss|daily limit/i.test(body));
  ok("Risk Events panel", /Risk Events|No risk events/i.test(body));
  ok("Infrastructure panel", /Infrastructure|Trade engine|Realtime/i.test(body));
  ok("Kill switch button", /Kill switch/i.test(body));
  ok("Refresh button", /Refresh/i.test(body));

  // Refresh
  const ref = page.locator('button:has-text("Refresh")').first();
  if ((await ref.count()) > 0) {
    await ref.click();
    await page.waitForTimeout(1500);
    ok("Refresh click", true);
  } else {
    ok("Refresh click", false, "missing");
  }

  await page.screenshot({ path: resolve(outDir, "risk-e2e.png"), fullPage: true });
  ok("No render pageerror", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | ") || "none");

  await context.close();
  await browser.close();
} catch (e) {
  ok("Playwright suite", false, e.message);
}

sec("SUMMARY");
const pass = results.filter((r) => r.pass).length;
const fail = results.filter((r) => !r.pass).length;
console.log(`Passed: ${pass}  Failed: ${fail}  Total: ${results.length}`);
for (const r of results.filter((r) => !r.pass)) console.log(`  FAIL: ${r.name} — ${r.detail}`);
writeFileSync(resolve(outDir, "risk-e2e.json"), JSON.stringify({ pass, fail, results }, null, 2));
process.exit(fail > 0 ? 1 : 0);
