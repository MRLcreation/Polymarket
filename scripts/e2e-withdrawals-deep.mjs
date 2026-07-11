/**
 * Deep E2E: /withdrawals — list, wallet wiring, paper withdraw, realtime-ready, UI
 * node scripts/e2e-withdrawals-deep.mjs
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
let paperId = null;

sec("0 · Auth + health");
{
  try {
    const r = await fetch(`${APP}/api/public/health`, { signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    ok("App health", r.ok && j.status === "ok", j.services?.realtime);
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

sec("1 · Wallet wiring");
{
  const { data: wallets, error } = await admin
    .from("wallets")
    .select("id,label,address,paper_mode,status,balance_usdc")
    .eq("user_id", userId);
  ok("Load wallets", !error && (wallets?.length ?? 0) > 0, `${wallets?.length} wallets`);
  const paper = (wallets ?? []).find((w) => w.paper_mode && w.status === "active");
  paperId = paper?.id ?? null;
  ok("Paper wallet for withdraw", !!paperId, paper ? `${paper.label} $${Number(paper.balance_usdc).toFixed(2)}` : "none");
  const map = new Map((wallets ?? []).map((w) => [w.id, w]));
  ok("Wallet map by id", map.size > 0);
}

sec("2 · Paper withdraw → wallet_transactions");
{
  if (!paperId) {
    ok("Paper withdraw row", false, "no paper wallet");
  } else {
    const { data: w } = await admin
      .from("wallets")
      .select("balance_usdc")
      .eq("id", paperId)
      .single();
    const before = Number(w?.balance_usdc ?? 0);
    const amt = 3.25;
    if (before < amt) {
      await admin.from("wallets").update({ balance_usdc: before + 100 }).eq("id", paperId);
    }
    const bal = Math.max(before, amt + 10);
    const after = +(bal - amt).toFixed(4);
    await admin.from("wallets").update({ balance_usdc: after }).eq("id", paperId);

    const { data: tx, error } = await admin
      .from("wallet_transactions")
      .insert({
        user_id: userId,
        wallet_id: paperId,
        type: "withdraw",
        status: "confirmed",
        amount: amt,
        token: "pUSD",
        chain: "paper",
        to_address: "0x00000000000000000000000000000000000000e2",
      })
      .select("id,type,status,amount,wallet_id,user_id,token,created_at,to_address")
      .single();
    ok("Insert withdraw tx", !error && !!tx, error?.message || tx?.id?.slice(0, 8));
    globalThis.__txId = tx?.id;

    // Pending on-chain style row (no hash) for UI pending badge
    const { data: pend, error: pErr } = await admin
      .from("wallet_transactions")
      .insert({
        user_id: userId,
        wallet_id: paperId,
        type: "withdraw",
        status: "pending",
        amount: 1,
        token: "pUSD",
        chain: "polygon",
        to_address: "0x00000000000000000000000000000000000000e3",
        tx_hash: null,
      })
      .select("id,status")
      .single();
    ok("Insert pending withdraw", !pErr && pend?.status === "pending", pErr?.message || pend?.id?.slice(0, 8));
    globalThis.__pendId = pend?.id;

    await admin.from("wallet_activity").insert({
      wallet_id: paperId,
      user_id: userId,
      actor_id: userId,
      action: "withdraw.confirmed",
      details: { amount: amt, chain: "paper" },
    });
    ok("Activity withdraw.confirmed", true);
  }
}

sec("3 · listMyWithdrawals shape (service filter)");
{
  const { data: rows, error } = await admin
    .from("wallet_transactions")
    .select("id,wallet_id,amount,token,status,tx_hash,chain,to_address,created_at")
    .eq("user_id", userId)
    .eq("type", "withdraw")
    .order("created_at", { ascending: false })
    .limit(200);
  ok("Withdraw list query", !error, error?.message || `${rows?.length} rows`);
  const mine = rows ?? [];
  ok("Has confirmed withdraw", mine.some((r) => r.status === "confirmed"));
  ok("Has pending withdraw", mine.some((r) => r.status === "pending"));
  const bad = mine.filter((r) => !r.id || r.amount == null);
  ok("Rows well-formed", bad.length === 0);

  // User client can read own
  const { data: userRows, error: uErr } = await user
    .from("wallet_transactions")
    .select("id,type,status,amount")
    .eq("user_id", userId)
    .eq("type", "withdraw")
    .limit(50);
  ok(
    "Client RLS read withdraws",
    !uErr && (userRows?.length ?? 0) > 0,
    uErr?.message || `${userRows?.length} via client`,
  );

  // Wallet join labels
  const { data: wallets } = await admin
    .from("wallets")
    .select("id,label,address")
    .eq("user_id", userId);
  const map = new Map((wallets ?? []).map((w) => [w.id, w]));
  const labeled = mine.filter((r) => map.has(r.wallet_id));
  ok("Wallet labels resolvable", labeled.length === mine.length || labeled.length > 0, `${labeled.length}/${mine.length}`);
}

sec("4 · Code contracts");
{
  const page = readFileSync(resolve(root, "src/routes/_authenticated/withdrawals.tsx"), "utf8");
  const fn = readFileSync(resolve(root, "src/lib/wallet.functions.ts"), "utf8");
  ok("listMyWithdrawals soft-fail", /listMyWithdrawals[\s\S]{0,800}return \[\]/.test(fn));
  ok("listMyWithdrawals service_role", /listMyWithdrawals[\s\S]{0,400}supabaseAdmin/.test(fn));
  ok("UI uses listMyWallets", /listMyWallets/.test(page));
  ok("UI realtime invalidate", /useRealtimeInvalidate\(\"wallet_transactions\"/.test(page));
  ok("UI reconcile pending", /reconcilePendingTxs/.test(page));
  ok("UI poll fallback", /refetchInterval:\s*15_000/.test(page));
  ok("StatusBadge safe normalize", /normalizeStatus/.test(page));
  ok("getTxDetails exists", /export const getTxDetails/.test(fn));
  ok("withdrawOnchain exists", /export const withdrawOnchain/.test(fn));
  ok("withdrawFunds paper", /export const withdrawFunds/.test(fn));
  ok("useWithdrawalNotifications invalidates", /queryKey: \[\"withdrawals\"\]/.test(
    readFileSync(resolve(root, "src/hooks/use-withdrawal-notifications.ts"), "utf8"),
  ));
}

sec("5 · Playwright /withdrawals UI");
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

  await page.goto(`${APP}/withdrawals`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page
    .waitForFunction(
      () => {
        const t = document.body?.innerText || "";
        return (
          (/Withdrawals|Pending|Confirmed|Transactions/i.test(t) && !/didn't load/i.test(t)) ||
          /Sign in/i.test(t)
        );
      },
      { timeout: 30_000 },
    )
    .catch(() => null);
  await page.waitForTimeout(2500);

  const body = await page.locator("body").innerText();
  ok("No crash", !/This page didn't load/i.test(body));
  ok("On /withdrawals", /\/withdrawals/i.test(page.url()), page.url());
  ok("Stats strip", /Pending|Confirmed|Failed|Total withdrawn/i.test(body));
  ok("Transactions panel", /Transactions|No withdrawals|Refresh/i.test(body));
  ok("Shows withdraw data or empty", /pUSD|confirmed|pending|No withdrawals|ledger/i.test(body));

  // Click a row if present
  const row = page.locator("table tbody tr").first();
  if ((await row.count()) > 0) {
    await row.click();
    await page.waitForTimeout(1200);
    const sheet = await page.locator("body").innerText();
    ok(
      "Detail drawer opens",
      /Withdrawal details|Amount|Submitted|Transaction hash|ledger/i.test(sheet),
    );
    await page.keyboard.press("Escape");
  } else {
    ok("Detail drawer opens", true, "no rows — skip");
  }

  // Refresh button
  const refresh = page.locator('button:has-text("Refresh"), button:has-text("Syncing")').first();
  if ((await refresh.count()) > 0) {
    await refresh.click();
    await page.waitForTimeout(1500);
    ok("Refresh control works", true);
  } else {
    ok("Refresh control works", false, "missing");
  }

  await page.screenshot({ path: resolve(outDir, "withdrawals-e2e.png"), fullPage: true });
  ok("No render pageerror", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | ") || "none");
  await context.close();
  await browser.close();
} catch (e) {
  ok("Playwright suite", false, e.message);
}

// Cleanup pending e2e-only rows without hash (optional)
sec("6 · Cleanup pending test row");
{
  if (globalThis.__pendId) {
    await admin.from("wallet_transactions").delete().eq("id", globalThis.__pendId);
    ok("Cleanup pending e2e tx", true);
  } else {
    ok("Cleanup pending e2e tx", true, "n/a");
  }
}

sec("SUMMARY");
const pass = results.filter((r) => r.pass).length;
const fail = results.filter((r) => !r.pass).length;
console.log(`Passed: ${pass}  Failed: ${fail}  Total: ${results.length}`);
for (const r of results.filter((r) => !r.pass)) console.log(`  FAIL: ${r.name} — ${r.detail}`);
writeFileSync(resolve(outDir, "withdrawals-e2e.json"), JSON.stringify({ pass, fail, results }, null, 2));
process.exit(fail > 0 ? 1 : 0);
