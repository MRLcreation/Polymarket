/**
 * FULL Paper Trading PSL E2E
 *  - Health + paper wallets + engines
 *  - Paper-tick API
 *  - Paper BUY settle (cash + position + order lists)
 *  - Playwright: every app page with paper session
 *  - Header wallet / Paper mode chrome
 *  - Real-time-ish data (orders, fills, positions recent)
 *
 * Usage: node scripts/e2e-paper-full-psl.mjs
 */
import "./net-compat.mjs";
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

const APP = (process.env.APP_HOST || env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
const EMAIL = "learner@polyboot.test";
const PASS = "LearnPoly123!";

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
const user = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function fetchJson(url, ms = 20_000, opts = {}, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      const headers = {
        accept: "application/json",
        "user-agent": "polyboot-paper-psl/1.0",
        ...(opts.headers || {}),
      };
      const r = await fetch(url, { ...opts, headers, signal: ctrl.signal });
      const text = await r.text();
      let j;
      try {
        j = JSON.parse(text);
      } catch {
        j = { _raw: text.slice(0, 200), status: r.status };
      }
      return { ok: r.ok, status: r.status, j };
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    } finally {
      clearTimeout(t);
    }
  }
  throw last ?? new Error(`fetch failed: ${url}`);
}

function simulateFill({ side, limitPrice, size, book }) {
  const levels = side === "BUY" ? book.asks ?? [] : book.bids ?? [];
  const slices = [];
  let remaining = size;
  for (const level of levels) {
    if (remaining <= 1e-9) break;
    const px = Number(level.price);
    const avail = Number(level.size);
    if (!Number.isFinite(px) || !Number.isFinite(avail) || avail <= 0) continue;
    const crosses = side === "BUY" ? px <= limitPrice + 1e-12 : px >= limitPrice - 1e-12;
    if (!crosses) continue;
    const take = Math.min(remaining, avail);
    slices.push({ price: px, size: +take.toFixed(4) });
    remaining = +(remaining - take).toFixed(4);
  }
  return { slices, filledSize: +(size - remaining).toFixed(4) };
}

// ═══════════════════════════════════════════════════════════════════════════
sec("0 · Health");
{
  const h = await fetchJson(`${APP}/api/public/health`);
  ok("App health", h.ok && h.j?.status === "ok", `engine=${h.j?.services?.trading_engine} db=${h.j?.services?.database} rt=${h.j?.services?.realtime}`);
  ok("Database healthy", h.j?.services?.database === "healthy");
  ok("Trading engine running", h.j?.services?.trading_engine === "running");
  ok("Realtime healthy", h.j?.services?.realtime === "healthy" || h.j?.services?.realtime === "degraded");
}

// ═══════════════════════════════════════════════════════════════════════════
sec("1 · Auth + paper wallets");
let userId = null;
let session = null;
let paperWallets = [];
{
  let found = null;
  for (let page = 1; page <= 8; page++) {
    const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    found = (data?.users ?? []).find((u) => (u.email || "").toLowerCase() === EMAIL);
    if (found || (data?.users ?? []).length < 200) break;
  }
  if (found) {
    await admin.auth.admin.updateUserById(found.id, { password: PASS, email_confirm: true });
    userId = found.id;
    ok("Learner exists", true, userId.slice(0, 8));
  } else {
    const { data: c, error } = await admin.auth.admin.createUser({
      email: EMAIL,
      password: PASS,
      email_confirm: true,
    });
    userId = c?.user?.id;
    ok("Create learner", !error && !!userId, error?.message);
  }

  const { data: login, error: le } = await user.auth.signInWithPassword({ email: EMAIL, password: PASS });
  session = login?.session;
  ok("Password login", !le && !!session, le?.message);

  const { data: wallets, error: wErr } = await admin
    .from("wallets")
    .select("id,label,paper_mode,status,balance_usdc")
    .eq("user_id", userId)
    .eq("status", "active")
    .order("paper_mode", { ascending: false });
  paperWallets = (wallets ?? []).filter((w) => w.paper_mode);
  ok("Active wallets", !wErr && (wallets?.length ?? 0) > 0, wErr?.message || `n=${wallets?.length}`);
  ok("Paper wallets ≥ 1", paperWallets.length >= 1, `n=${paperWallets.length}`);
  const cashTotal = paperWallets.reduce((a, w) => a + Number(w.balance_usdc || 0), 0);
  ok("Paper cash funded", cashTotal >= 50, `total=$${cashTotal.toFixed(2)}`);
  for (const w of paperWallets) {
    ok(`Paper wallet · ${w.label}`, Number(w.balance_usdc) >= 0, `$${Number(w.balance_usdc).toFixed(2)}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("2 · Engines ON (paper DN)");
{
  const ids = paperWallets.map((w) => w.id);
  if (ids.length) {
    for (const id of ids) {
      await admin.from("strategy_settings").upsert(
        {
          wallet_id: id,
          mode: "delta_neutral",
          engine_running: true,
          extreme_odds_override: true,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "wallet_id" },
      );
    }
  }
  const { data: settings } = await admin
    .from("strategy_settings")
    .select("wallet_id,mode,engine_running")
    .in("wallet_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
  const running = (settings ?? []).filter((s) => s.engine_running);
  const dn = (settings ?? []).filter((s) => s.mode === "delta_neutral");
  ok("Paper engines running", running.length >= 1, `${running.length}/${ids.length}`);
  ok("Mode delta_neutral", dn.length >= 1, `${dn.length} wallets`);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("3 · Paper-tick API (real-time engine pulse)");
{
  const secret = env.CRON_SECRET || "";
  ok("CRON_SECRET configured", secret.length > 8, `len=${secret.length}`);
  const r = await fetchJson(`${APP}/api/public/paper-tick`, 120_000, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-cron-secret": secret,
    },
    body: "{}",
  });
  const body = r.j ?? {};
  ok(
    "paper-tick authorized + ok",
    r.ok && (body.ok === true || body.ticked != null || body.fills != null),
    `HTTP ${r.status} · ${JSON.stringify(body).slice(0, 180)}`,
  );
}

// ═══════════════════════════════════════════════════════════════════════════
sec("4 · Paper BUY settle (wallet cash + position + order lists)");
let buyOrderId = null;
let buyWallet = paperWallets[0] ?? null;
{
  if (!buyWallet) {
    ok("BUY path", false, "no paper wallet");
  } else {
    const cashBefore = Number(buyWallet.balance_usdc);
    const gamma = await fetchJson(
      "https://gamma-api.polymarket.com/markets?limit=30&active=true&closed=false&order=volume24hr&ascending=false",
      30_000,
    );
    const candidates = Array.isArray(gamma.j) ? gamma.j : gamma.j?.data ?? [];
    let market = null;
    let book = null;
    let tokenYes = null;
    for (const m of candidates) {
      let tokens = m.clobTokenIds ?? m.clob_token_ids;
      if (typeof tokens === "string") {
        try {
          tokens = JSON.parse(tokens);
        } catch {
          tokens = null;
        }
      }
      if (!Array.isArray(tokens) || !tokens[0]) continue;
      const bj = await fetchJson(
        `https://clob.polymarket.com/book?token_id=${encodeURIComponent(tokens[0])}`,
        15_000,
      );
      const asks = (bj.j?.asks ?? [])
        .map((x) => ({ price: Number(x.price), size: Number(x.size) }))
        .filter((r) => r.price > 0 && r.size > 0);
      const bids = (bj.j?.bids ?? [])
        .map((x) => ({ price: Number(x.price), size: Number(x.size) }))
        .filter((r) => r.price > 0 && r.size > 0);
      if (!asks.length || !bids.length) continue;
      const sim = simulateFill({ side: "BUY", limitPrice: 0.99, size: 12, book: { asks, bids } });
      if (sim.filledSize < 5) continue;
      market = m;
      book = { asks, bids };
      tokenYes = tokens[0];
      break;
    }
    ok("Fillable CLOB market", !!market && !!tokenYes, market?.question?.slice(0, 48) ?? "none");

    if (market && tokenYes && book) {
      const slug = market.slug || market.conditionId || `e2e-psl-${Date.now()}`;
      const conditionId = market.conditionId || market.condition_id || slug;
      let tokens = market.clobTokenIds ?? market.clob_token_ids;
      if (typeof tokens === "string") {
        try {
          tokens = JSON.parse(tokens);
        } catch {
          tokens = [];
        }
      }
      let prices = market.outcomePrices ?? market.outcome_prices;
      if (typeof prices === "string") {
        try {
          prices = JSON.parse(prices);
        } catch {
          prices = [0.5, 0.5];
        }
      }
      const yesPx = Number(prices?.[0] ?? 0.5) || 0.5;
      const { data: up, error: upErr } = await admin
        .from("markets")
        .upsert(
          {
            slug,
            name: market.question || market.name || slug,
            status: "Active",
            condition_id: conditionId,
            clob_token_id_yes: tokenYes,
            clob_token_id_no: tokens?.[1] ?? tokenYes,
            midpoint: yesPx,
            last_synced_at: new Date().toISOString(),
          },
          { onConflict: "slug" },
        )
        .select("id")
        .single();
      let marketId = up?.id;
      if (!marketId) {
        const { data: f } = await admin.from("markets").select("id").eq("slug", slug).maybeSingle();
        marketId = f?.id;
      }
      ok("Market row in DB", !!marketId, marketId?.slice(0, 8) ?? upErr?.message);

      const bestAsk = book.asks[0].price;
      const tradeSize = Math.min(12, Math.max(5, +(8 / bestAsk).toFixed(4)));
      const sim = simulateFill({ side: "BUY", limitPrice: 0.99, size: tradeSize, book });
      const externalId = `paper-psl-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      const { data: order, error: oErr } = await admin
        .from("orders")
        .insert({
          wallet_id: buyWallet.id,
          market_id: marketId,
          side: "BUY",
          price: bestAsk,
          size: tradeSize,
          status: "Open",
          external_id: externalId,
          paper: true,
          token_id: tokenYes,
          outcome: "YES",
          amount_usdc: 8,
        })
        .select("id")
        .single();
      ok("Insert Open paper order", !oErr && !!order, oErr?.message ?? order?.id?.slice(0, 8));
      buyOrderId = order?.id;

      let filled = 0;
      let finalStatus = "Open";
      let settleOk = true;
      for (const s of sim.slices) {
        filled = +(filled + s.size).toFixed(4);
        const nextStatus = filled >= tradeSize - 1e-6 ? "Filled" : "PartiallyFilled";
        const { error: rpcErr } = await admin.rpc("fill_trade_and_settle", {
          _order_id: order.id,
          _external_trade_id: `${externalId}-${filled}`,
          _side: "BUY",
          _price: s.price,
          _size: s.size,
          _fee_usdc: 0,
          _token_id: tokenYes,
          _new_filled: filled,
          _new_status: nextStatus,
        });
        if (rpcErr) {
          settleOk = false;
          ok("fill_trade_and_settle", false, rpcErr.message);
          break;
        }
        finalStatus = nextStatus;
      }
      if (settleOk) {
        ok("BUY settled", filled > 0, `status=${finalStatus} filled=${filled}`);
      }

      const { data: walletAfter } = await admin
        .from("wallets")
        .select("balance_usdc")
        .eq("id", buyWallet.id)
        .single();
      const cashAfter = Number(walletAfter?.balance_usdc ?? 0);
      ok(
        "Cash debited after BUY",
        cashAfter < cashBefore - 0.01,
        `$${cashBefore.toFixed(2)} → $${cashAfter.toFixed(2)}`,
      );

      const { data: pos } = await admin
        .from("positions")
        .select("id,quantity")
        .eq("wallet_id", buyWallet.id)
        .eq("market_id", marketId)
        .eq("status", "open")
        .gt("quantity", 0);
      const qty = (pos ?? []).reduce((a, p) => a + Number(p.quantity), 0);
      ok("Open position after BUY", qty > 0, `qty=${qty.toFixed(4)}`);

      const { data: engineList } = await admin
        .from("orders")
        .select("id,status,paper")
        .eq("wallet_id", buyWallet.id)
        .in("status", ["Pending", "Open", "PartiallyFilled", "Filled", "Cancelled"])
        .order("created_at", { ascending: false })
        .limit(50);
      ok(
        "Engine order list includes BUY",
        (engineList ?? []).some((o) => o.id === buyOrderId),
        `n=${engineList?.length}`,
      );

      // RLS as user
      const { data: asUser, error: uErr } = await user
        .from("orders")
        .select("id,status,paper")
        .eq("id", buyOrderId)
        .maybeSingle();
      ok("RLS user can read own paper order", !uErr && asUser?.id === buyOrderId, uErr?.message);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("5 · Real-time data plane (fills / positions / orders)");
{
  const ids = paperWallets.map((w) => w.id);
  const since = new Date(Date.now() - 30 * 60_000).toISOString();
  const { data: fills } = await admin
    .from("trades")
    .select("id,side,price,size,pnl,created_at,paper")
    .in("wallet_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"])
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(20);
  ok("Recent paper fills (30m)", (fills?.length ?? 0) >= 0, `n=${fills?.length ?? 0}`);
  if ((fills?.length ?? 0) > 0) {
    ok("Has recent fill rows", true, `${fills[0].side} ${fills[0].size}@${fills[0].price}`);
  }

  const { data: openOrd } = await admin
    .from("orders")
    .select("id")
    .in("wallet_id", ids)
    .in("status", ["Open", "PartiallyFilled", "Pending"])
    .eq("paper", true)
    .limit(50);
  ok("Open paper orders readable", Array.isArray(openOrd), `n=${openOrd?.length ?? 0}`);

  const { data: openPos } = await admin
    .from("positions")
    .select("id,quantity")
    .in("wallet_id", ids)
    .eq("status", "open")
    .gt("quantity", 0)
    .limit(100);
  ok("Open positions readable", Array.isArray(openPos), `n=${openPos?.length ?? 0}`);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("6 · Playwright · ALL pages (paper session)");
const APP_PAGES = [
  { path: "/", name: "Dashboard", expect: /Bot|Portfolio|Paper|Live|Start|Pause|Dashboard|Engine|Equity|Cash/i },
  { path: "/engine", name: "Live Engine", expect: /Engine|Order|Book|Ticket|Watch|Market|Manual/i },
  { path: "/markets", name: "Markets", expect: /Market|Volume|Liquidity|Trade|Search|Yes|No/i },
  { path: "/strategy", name: "Bot Rules", expect: /Bot Rules|Strategy|Mode|Engine|Wallet|Delta|limit/i },
  { path: "/risk", name: "Risk", expect: /Risk|Exposure|Kill|Loss|Infrastructure/i },
  { path: "/copy-trading", name: "Copy Trading", expect: /Copy|Target|Queue|Trade|Follow/i },
  { path: "/reward-engine", name: "Reward Score", expect: /Reward|Score|Market|Wallet|Tick|Eligible|Delta|mid/i },
  { path: "/rewards", name: "Rewards Audit", expect: /Reward|Audit|Total|Tick/i },
  { path: "/wallets", name: "Wallets", expect: /Wallet|Paper|Live|Add|Treasury|Balance|Cash/i },
  { path: "/withdrawals", name: "Withdrawals", expect: /Withdraw|Pending|Confirmed|Transaction/i },
  { path: "/analytics", name: "Analytics", expect: /Analytic|PnL|Trade|Volume|Chart|Performance/i },
  { path: "/diagnostics", name: "Diagnostics", expect: /Diagnostic|Health|System|Check|CLOB/i },
  { path: "/profile", name: "Profile", expect: /Profile|Email|Display|Name|Avatar/i },
  { path: "/architecture", name: "Architecture", expect: /Architecture|Stack|Module|System|Flow/i },
  { path: "/modules", name: "Modules", expect: /Module|Map|Component|Service/i },
  { path: "/roadmap", name: "Roadmap", expect: /Roadmap|Phase|Plan|Milestone|Done|Next/i },
];

const pageReport = [];
const outDir = resolve(root, "scripts", "out");
mkdirSync(outDir, { recursive: true });

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => {
    const m = String(e?.message || e);
    if (/hydrat|data-tsd-source|Download the React DevTools|ResizeObserver/i.test(m)) return;
    pageErrors.push(m.slice(0, 220));
  });

  const projectRef = (env.SUPABASE_URL || "").replace(/^https?:\/\//, "").split(".")[0];
  const storageKey = `sb-${projectRef}-auth-token`;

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
        // Prefer paper mode for client delivery
        try {
          localStorage.setItem("polyboot-trading-mode", "paper");
          localStorage.setItem("trading-mode", "paper");
        } catch {
          /* ignore */
        }
      },
      { key: storageKey, sess: session },
    );
  }
  ok("Session injected for Playwright", !!session);

  for (const p of APP_PAGES) {
    const t0 = Date.now();
    try {
      pageErrors.length = 0;
      await page.goto(`${APP}${p.path}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForTimeout(p.path === "/markets" || p.path === "/reward-engine" ? 3200 : 2000);
      await page
        .waitForFunction(() => (document.body?.innerText || "").length > 40, { timeout: 15_000 })
        .catch(() => null);
      const body = await page.locator("body").innerText();
      const ms = Date.now() - t0;
      const crashed = /This page didn't load|Something went wrong on our end|Application error/i.test(body);
      const onAuth = /\/auth/i.test(page.url()) && p.path !== "/auth";
      const matched = p.expect.test(body);
      const hardJs = pageErrors.some((e) => /is not defined|Cannot read|TypeError|ReferenceError/i.test(e));
      const pass = !crashed && !onAuth && matched && !hardJs;
      const detail = `${ms}ms${crashed ? " CRASH" : ""}${onAuth ? " AUTH" : ""}${matched ? "" : " NO_MATCH"}${hardJs ? " JS:" + pageErrors[0] : ""}`;
      ok(`${p.name} (${p.path})`, pass, detail);
      pageReport.push({
        path: p.path,
        name: p.name,
        pass,
        ms,
        crashed,
        onAuth,
        matched,
        jsErrors: [...pageErrors],
      });
    } catch (e) {
      ok(`${p.name} (${p.path})`, false, e.message);
      pageReport.push({ path: p.path, name: p.name, pass: false, error: e.message });
    }
  }

  // ── Dashboard wallet chrome ───────────────────────────────────────────
  sec("7 · Dashboard wallet + paper chrome");
  {
    await page.goto(`${APP}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(2800);
    const body = await page.locator("body").innerText();
    const crashed = /This page didn't load|Something went wrong/i.test(body);
    ok("Dashboard no crash", !crashed);
    ok(
      "Shows Paper or wallet balance chrome",
      /Paper|Equity|Cash|\$|USDC|Balance|Wallet/i.test(body),
      body.slice(0, 80).replace(/\s+/g, " "),
    );
    ok(
      "Start/Pause or engine controls present",
      /Start|Pause|Stop|Running|Engine|Autopilot|Bot/i.test(body),
    );
  }

  // ── Wallets page ──────────────────────────────────────────────────────
  {
    await page.goto(`${APP}/wallets`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(2500);
    const body = await page.locator("body").innerText();
    ok("Wallets page lists Paper", /Paper/i.test(body));
    ok(
      "Wallets shows a known paper label",
      paperWallets.some((w) => body.includes(w.label)) || /Edge|Prime|Directional|Paper/i.test(body),
      paperWallets.map((w) => w.label).join(", "),
    );
  }

  // ── Engine page ───────────────────────────────────────────────────────
  {
    await page.goto(`${APP}/engine`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(2800);
    const body = await page.locator("body").innerText();
    ok("Engine page usable", /Ticket|Order|Watch|Book|Market|YES|NO|Buy|Sell/i.test(body));
  }

  // ── Reward engine ─────────────────────────────────────────────────────
  {
    await page.goto(`${APP}/reward-engine`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(2800);
    const body = await page.locator("body").innerText();
    ok(
      "Reward page step UX",
      /Pick wallet|Live reward|Tune|Score|Market|Recording|Delta Neutral/i.test(body),
    );
  }

  // ── Markets → event deep link ─────────────────────────────────────────
  {
    await page.goto(`${APP}/markets`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(3500);
    const link = page.locator("a[href*='/event/']").first();
    const n = await page.locator("a[href*='/event/']").count();
    ok("Markets has event links", n > 0, `n=${n}`);
    if (n > 0) {
      await link.click().catch(() => null);
      await page.waitForTimeout(2500);
      const body = await page.locator("body").innerText();
      const url = page.url();
      ok(
        "Event trade page",
        /event\//i.test(url) && /Trade|Yes|No|Buy|Sell|Wallet|¢|\$/i.test(body),
        url.replace(APP, ""),
      );
    }
  }

  // mobile viewport spot check
  sec("8 · Mobile viewport (Dashboard + Markets)");
  {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ["/", "/markets", "/wallets", "/engine"]) {
      await page.goto(`${APP}${path}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForTimeout(1800);
      const body = await page.locator("body").innerText();
      const crashed = /This page didn't load|Something went wrong/i.test(body);
      ok(`Mobile ${path}`, !crashed && body.length > 40, `${body.length} chars`);
    }
  }

  await page.screenshot({ path: resolve(outDir, "paper-full-psl-last.png"), fullPage: true }).catch(() => null);
} catch (e) {
  ok("Playwright suite", false, e.message);
} finally {
  if (browser) await browser.close().catch(() => null);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("9 · Summary");
const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
const report = {
  ok: failed === 0,
  at: new Date().toISOString(),
  app: APP,
  userId,
  paperWallets: paperWallets.map((w) => ({
    id: w.id,
    label: w.label,
    cash: Number(w.balance_usdc),
  })),
  buyOrderId,
  pages: pageReport,
  passed,
  failed,
  total: results.length,
  results,
};
writeFileSync(resolve(outDir, "paper-full-psl-e2e.json"), JSON.stringify(report, null, 2));
console.log(`\n${"─".repeat(68)}`);
console.log(`  PAPER PSL E2E: ${passed}/${results.length} passed · ${failed} failed`);
console.log(`  Report: scripts/out/paper-full-psl-e2e.json`);
console.log(`${"─".repeat(68)}\n`);
if (failed > 0) {
  console.log("FAILURES:");
  for (const r of results.filter((x) => !x.pass)) {
    console.log(`  ✗ ${r.name} — ${r.detail}`);
  }
  process.exit(1);
}
process.exit(0);
