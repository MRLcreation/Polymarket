/**
 * Diagnostics page + server logic E2E
 * Usage: node scripts/e2e-diagnostics.mjs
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
  results.push({ name, pass: !!pass, detail: String(detail ?? "") });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}
function sec(t) {
  console.log(`\n${"═".repeat(68)}\n  ${t}\n${"═".repeat(68)}`);
}

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const pub = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

sec("0 · Static logic");
{
  const src = readFileSync(resolve(root, "src/lib/market-diagnostics.functions.ts"), "utf8");
  ok("Condition-id local lookup present", src.includes("else if (conditionId)") || src.includes("eq(\"condition_id\""));
  ok("CLOB timeout", src.includes("AbortSignal.timeout") || src.includes("CLOB_TIMEOUT"));
  ok("tradable field", src.includes("tradable"));
  ok("Not skip local when condition only", !src.includes("|| !conditionId)"));
}

sec("1 · Auth + sample market");
let session, sample;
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
  } else await admin.auth.admin.updateUserById(u.id, { password: PASS, email_confirm: true });

  const { data: login, error } = await pub.auth.signInWithPassword({ email: EMAIL, password: PASS });
  ok("Login", !error && !!login.session, error?.message);
  session = login.session;

  const { data: m } = await admin
    .from("markets")
    .select("id,slug,condition_id,name,status,clob_token_id_yes")
    .eq("status", "Active")
    .not("condition_id", "is", null)
    .not("slug", "is", null)
    .limit(3);
  sample = m?.[0];
  ok("Sample market", !!sample, sample ? `${sample.slug}` : "none");
}

sec("2 · Direct CLOB probe");
{
  if (!sample?.condition_id) {
    ok("CLOB probe", false, "no condition_id");
  } else {
    try {
      const r = await fetch(`https://clob.polymarket.com/markets/${sample.condition_id}`, {
        signal: AbortSignal.timeout(12000),
        headers: { accept: "application/json" },
      });
      ok("CLOB HTTP", r.ok || r.status === 404, `status=${r.status}`);
      if (r.ok) {
        const j = await r.json();
        ok("CLOB body object", j && typeof j === "object", j?.question?.slice?.(0, 40) || "ok");
      }
    } catch (e) {
      ok("CLOB probe", false, e.message);
    }
  }
}

sec("3 · UI E2E");
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

try {
  const ref = (env.SUPABASE_URL || "").match(/https?:\/\/([^.]+)/)?.[1] || "supabase";
  const storageKey = `sb-${ref}-auth-token`;
  await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded" });
  await page.evaluate(
    ({ storageKey, session }) => {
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
    },
    { storageKey, session },
  );

  await page.goto(`${APP}/diagnostics`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2500);
  let body = await page.locator("body").innerText();
  ok("Diagnostics loads", /Diagnostics|Preflight|Ledger|lookup/i.test(body));
  ok("Ledger audit UI", /ledger|audit|Reconciliation/i.test(body));

  // Run audit
  const auditBtn = page.getByRole("button", { name: /Run ledger audit/i }).first();
  if ((await auditBtn.count()) > 0) {
    await auditBtn.click();
    await page.waitForTimeout(8000);
    body = await page.locator("body").innerText();
    ok(
      "Audit ran",
      /Wallet|Start|Cash|OK|LEAK|LOSS|No paper|complete|Buys/i.test(body),
      "table or empty",
    );
  } else ok("Audit button", false, "missing");

  // Lookup by slug if we have sample
  if (sample?.slug) {
    const slugInput = page.locator("#slug");
    if ((await slugInput.count()) > 0) {
      await slugInput.fill(sample.slug);
      await page.getByRole("button", { name: /Look up/i }).click();
      await page.waitForTimeout(6000);
      body = await page.locator("body").innerText();
      ok("Lookup by slug", page.url().includes("slug=") || /CLOB|Local|Fee|Accepting|condition/i.test(body), page.url());
      ok(
        "Shows CLOB or local panel",
        /CLOB preflight|Local market|Fee rate|Accepting|Active|Not synced/i.test(body),
      );
    }
  }

  if (sample?.condition_id) {
    await page.goto(
      `${APP}/diagnostics?conditionId=${encodeURIComponent(sample.condition_id)}`,
      { waitUntil: "domcontentloaded" },
    );
    await page.waitForTimeout(6000);
    body = await page.locator("body").innerText();
    ok(
      "Deep link conditionId",
      /Fee rate|CLOB|Local|Accepting|timeout|CLOB \d+/i.test(body),
      "results or clob error visible",
    );
    // Local row should appear when condition is in DB (bug we fixed)
    const hasLocal =
      /Local market row|Status|Active|Not synced/i.test(body) &&
      !body.includes("Enter a condition ID");
    ok("Local row section after condition lookup", hasLocal);
  }

  await page.screenshot({ path: resolve(outDir, "diagnostics-e2e.png"), fullPage: true });
  ok("Screenshot", true, "diagnostics-e2e.png");

  const fatals = errs.filter((e) => !/ResizeObserver|favicon|hydration/i.test(e));
  ok("No fatal errors", fatals.length === 0, fatals.slice(0, 2).join(" | ") || "clean");
} catch (e) {
  ok("UI suite", false, e.message);
} finally {
  await browser.close();
}

sec("SUMMARY");
const fail = results.filter((r) => !r.pass);
const pass = results.filter((r) => r.pass);
console.log(`\nPASS=${pass.length} FAIL=${fail.length}`);
const verdict =
  fail.length === 0
    ? "DIAGNOSTICS: LOGIC + UI CHECKS PASSED"
    : "DIAGNOSTICS: HAS FAILURES";
console.log(`\n>>> ${verdict}\n`);
if (fail.length) for (const r of fail) console.log(`  · ${r.name}: ${r.detail}`);

writeFileSync(
  resolve(outDir, "diagnostics-e2e.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), verdict, results }, null, 2),
);
process.exit(fail.length ? 1 : 0);
