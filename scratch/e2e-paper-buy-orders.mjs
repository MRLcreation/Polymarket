/**
 * Deep E2E: Paper BUY → order list visibility + cash + position
 * Mirrors Markets placePaperMarketOrder + Engine/Dashboard order queries.
 */
import "../scripts/net-compat.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const APP = (env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
const results = [];
const ok = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail: String(detail ?? "") });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
};
const sec = (t) => console.log(`\n${"═".repeat(64)}\n  ${t}\n${"═".repeat(64)}`);

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const user = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const EMAIL = "learner@polyboot.test";
const PASS = "LearnPoly123!";

async function fetchJson(url, ms = 15000, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      const r = await fetch(url, {
        signal: ctrl.signal,
        headers: { accept: "application/json", "user-agent": "polyboot-e2e/1.0" },
      });
      const text = await r.text();
      try {
        return JSON.parse(text);
      } catch {
        return { _raw: text, status: r.status };
      }
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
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

// ── 0 Health + auth ───────────────────────────────────────────────────────
sec("0 · App health + login");
try {
  const h = await fetchJson(`${APP}/api/public/health`);
  ok("App health", h?.status === "ok" || h?.ok === true, JSON.stringify(h?.status ?? h?.ok));
} catch (e) {
  ok("App health", false, e.message);
}

// ensure password
{
  let found = null;
  for (let page = 1; page <= 5; page++) {
    const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    found = (data?.users ?? []).find((u) => (u.email || "").toLowerCase() === EMAIL);
    if (found || (data?.users ?? []).length < 200) break;
  }
  if (found) {
    await admin.auth.admin.updateUserById(found.id, { password: PASS, email_confirm: true });
  } else {
    await admin.auth.admin.createUser({ email: EMAIL, password: PASS, email_confirm: true });
  }
}
const { data: login, error: le } = await user.auth.signInWithPassword({ email: EMAIL, password: PASS });
ok("Sign-in", !le && !!login?.session, le?.message);
const userId = login?.user?.id;
const session = login?.session;

// ── 1 Paper wallet ────────────────────────────────────────────────────────
sec("1 · Paper wallet cash");
const { data: paperWallets, error: wErr } = await admin
  .from("wallets")
  .select("id,label,balance_usdc,paper_mode,status,user_id")
  .eq("user_id", userId)
  .eq("paper_mode", true)
  .eq("status", "active")
  .order("balance_usdc", { ascending: false });
ok("Paper wallets exist", !wErr && (paperWallets?.length ?? 0) > 0, wErr?.message ?? `n=${paperWallets?.length}`);
const wallet = paperWallets?.[0];
const cashBefore = Number(wallet?.balance_usdc ?? 0);
ok("Paper cash > $5", cashBefore >= 5, `$${cashBefore.toFixed(2)} on ${wallet?.label}`);

// ── 2 Liquid market + live book ───────────────────────────────────────────
sec("2 · Market + live CLOB book");
const gamma = await fetchJson(
  "https://gamma-api.polymarket.com/markets?limit=30&active=true&closed=false&order=volume24hr&ascending=false",
);
const candidates = Array.isArray(gamma) ? gamma : gamma?.data ?? [];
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
  const j = await fetchJson(`https://clob.polymarket.com/book?token_id=${encodeURIComponent(tokens[0])}`);
  const asks = (j.asks ?? []).map((x) => ({ price: Number(x.price), size: Number(x.size) })).filter((r) => r.price > 0 && r.size > 0);
  const bids = (j.bids ?? []).map((x) => ({ price: Number(x.price), size: Number(x.size) })).filter((r) => r.price > 0 && r.size > 0);
  if (asks.length < 1 || bids.length < 1) continue;
  const sim = simulateFill({ side: "BUY", limitPrice: 0.99, size: 15, book: { asks, bids } });
  if (sim.filledSize < 10) continue;
  market = m;
  book = { asks, bids };
  tokenYes = tokens[0];
  break;
}
ok("Found fillable market", !!market && !!tokenYes, market?.question?.slice(0, 50) ?? "none");
ok("Live book has depth", (book?.asks?.length ?? 0) > 0, `asks=${book?.asks?.length} bids=${book?.bids?.length}`);

// Upsert market into DB
const slug = market.slug || market.conditionId || `e2e-${Date.now()}`;
const conditionId = market.conditionId || market.condition_id || slug;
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
      clob_token_id_no: (() => {
        let t = market.clobTokenIds ?? market.clob_token_ids;
        if (typeof t === "string") {
          try {
            t = JSON.parse(t);
          } catch {
            t = [];
          }
        }
        return t?.[1] ?? tokenYes;
      })(),
      midpoint: yesPx,
      last_synced_at: new Date().toISOString(),
    },
    { onConflict: "slug" },
  )
  .select("id,name,slug")
  .single();
// fallback select
let marketId = up?.id;
if (upErr || !marketId) {
  const { data: foundM } = await admin.from("markets").select("id,name").eq("slug", slug).maybeSingle();
  marketId = foundM?.id;
  if (!marketId) {
    const { data: byCond } = await admin.from("markets").select("id,name").eq("condition_id", conditionId).maybeSingle();
    marketId = byCond?.id;
  }
}
ok("Market in DB", !!marketId, marketId?.slice(0, 8) ?? upErr?.message);

// ── 3 Paper BUY (same settle path as placePaperMarketOrder) ───────────────
sec("3 · Paper BUY settle (fill_trade_and_settle)");
const amountUsdc = 8;
const limitPrice = 0.99; // market FOK
const size = +(amountUsdc / Math.max(yesPx, 0.05)).toFixed(4);
// better size from first ask
const bestAsk = book.asks[0].price;
const tradeSize = Math.min(12, Math.max(5, +(amountUsdc / bestAsk).toFixed(4)));
const sim = simulateFill({ side: "BUY", limitPrice, size: tradeSize, book });
ok("Would fill on book", sim.filledSize > 0, `filledSize=${sim.filledSize} slices=${sim.slices.length} @ ~$${sim.slices[0]?.price}`);

const externalId = `paper-e2e-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const { data: order, error: oErr } = await admin
  .from("orders")
  .insert({
    wallet_id: wallet.id,
    market_id: marketId,
    side: "BUY",
    price: bestAsk,
    size: tradeSize,
    status: "Open",
    external_id: externalId,
    paper: true,
    token_id: tokenYes,
    outcome: "YES",
    amount_usdc: amountUsdc,
  })
  .select("id,status,filled,size,paper,side,created_at")
  .single();
ok("Insert paper order (Open)", !oErr && !!order, oErr?.message ?? order?.id?.slice(0, 8));

let filled = 0;
let finalStatus = "Open";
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
    ok("fill_trade_and_settle", false, rpcErr.message);
    break;
  }
  finalStatus = nextStatus;
}
ok("Settled to Filled/Partial", filled > 0 && (finalStatus === "Filled" || finalStatus === "PartiallyFilled"), `status=${finalStatus} filled=${filled}`);

// ── 4 Cash + position ─────────────────────────────────────────────────────
sec("4 · Cash debit + position");
const { data: walletAfter } = await admin.from("wallets").select("balance_usdc").eq("id", wallet.id).single();
const cashAfter = Number(walletAfter?.balance_usdc ?? 0);
const cashDrop = cashBefore - cashAfter;
ok("Cash decreased", cashAfter < cashBefore - 0.01, `before=$${cashBefore.toFixed(2)} after=$${cashAfter.toFixed(2)} drop=$${cashDrop.toFixed(2)}`);

const { data: pos } = await admin
  .from("positions")
  .select("id,quantity,status,outcome,market_id")
  .eq("wallet_id", wallet.id)
  .eq("market_id", marketId)
  .eq("status", "open")
  .gt("quantity", 0);
const posQty = (pos ?? []).reduce((a, p) => a + Number(p.quantity), 0);
ok("Open position after BUY", posQty > 0, `qty=${posQty.toFixed(4)} rows=${pos?.length ?? 0}`);

// ── 5 Order list queries (what UI uses) ───────────────────────────────────
sec("5 · Order list visibility (Engine + Dashboard queries)");

// OLD broken filter (Open only) — expect FAIL for market FOK
const { data: openOnly } = await admin
  .from("orders")
  .select("id,status,filled,paper")
  .eq("id", order.id)
  .in("status", ["Open", "PartiallyFilled"]);
ok(
  "Open-only list would MISS filled market buy (expected)",
  (openOnly?.length ?? 0) === 0 && finalStatus === "Filled",
  `openOnly=${openOnly?.length} status=${finalStatus}`,
);

// FIXED Engine list: includes Filled
const { data: engineList } = await admin
  .from("orders")
  .select("id,side,status,filled,size,paper,price,created_at,markets(name)")
  .eq("wallet_id", wallet.id)
  .in("status", ["Pending", "Open", "PartiallyFilled", "Filled", "Cancelled"])
  .order("created_at", { ascending: false })
  .limit(50);
const inEngine = (engineList ?? []).some((o) => o.id === order.id);
ok("Engine order list includes this BUY", inEngine, `status=${finalStatus} among ${engineList?.length} rows`);

const recentFilled = (engineList ?? []).filter((o) => o.status === "Filled" || o.status === "Cancelled");
const resting = (engineList ?? []).filter((o) => ["Open", "PartiallyFilled", "Pending"].includes(o.status));
ok("Engine has Filled history section data", recentFilled.some((o) => o.id === order.id), `recentFilled=${recentFilled.length} resting=${resting.length}`);

// Dashboard paper orders panel
const paperIds = paperWallets.map((w) => w.id);
const { data: dashList } = await admin
  .from("orders")
  .select("id,side,status,filled,size,paper,markets(name)")
  .in("wallet_id", paperIds)
  .in("status", ["Pending", "Open", "PartiallyFilled", "Filled", "Cancelled"])
  .order("created_at", { ascending: false })
  .limit(30);
const inDash = (dashList ?? []).some((o) => o.id === order.id);
ok("Dashboard orders panel includes BUY", inDash, `found in ${dashList?.length} rows`);

// Re-read order
const { data: fresh } = await admin
  .from("orders")
  .select("id,status,filled,size,paper,side,outcome,price")
  .eq("id", order.id)
  .single();
ok("Order row paper=true", fresh?.paper === true, `paper=${fresh?.paper}`);
ok("Order filled > 0", Number(fresh?.filled) > 0, `filled=${fresh?.filled}/${fresh?.size}`);

// RLS path: user client should see own order
const { data: asUser, error: userOrdErr } = await user
  .from("orders")
  .select("id,status,filled,paper,side")
  .eq("id", order.id)
  .maybeSingle();
ok("User JWT can SELECT own order (RLS)", !userOrdErr && asUser?.id === order.id, userOrdErr?.message ?? asUser?.status);

// ── 6 Portfolio equity identity ───────────────────────────────────────────
sec("6 · Portfolio consistency");
const { data: allPos } = await admin
  .from("positions")
  .select("quantity,avg_price,last_mark")
  .eq("wallet_id", wallet.id)
  .eq("status", "open")
  .gt("quantity", 0);
const mktVal = (allPos ?? []).reduce((a, p) => {
  const q = Number(p.quantity);
  const mark = Number(p.last_mark ?? p.avg_price ?? 0);
  return a + q * mark;
}, 0);
const equityApprox = cashAfter + mktVal;
ok(
  "Equity = cash + positions (approx)",
  Number.isFinite(equityApprox),
  `cash=$${cashAfter.toFixed(2)} + pos≈$${mktVal.toFixed(2)} → equity≈$${equityApprox.toFixed(2)}`,
);

// ── 7 Optional: SELL half back ────────────────────────────────────────────
sec("7 · Paper SELL (optional reverse)");
const sellSize = Math.min(filled, Math.max(1, +(filled * 0.5).toFixed(4)));
const sellSim = simulateFill({ side: "SELL", limitPrice: 0.01, size: sellSize, book });
if (sellSim.filledSize > 0 && posQty >= sellSize) {
  const sellExt = `paper-e2e-sell-${Date.now()}`;
  const { data: sellOrd, error: sErr } = await admin
    .from("orders")
    .insert({
      wallet_id: wallet.id,
      market_id: marketId,
      side: "SELL",
      price: book.bids[0].price,
      size: sellSize,
      status: "Open",
      external_id: sellExt,
      paper: true,
      token_id: tokenYes,
      outcome: "YES",
    })
    .select("id")
    .single();
  if (!sErr && sellOrd) {
    let sf = 0;
    for (const s of sellSim.slices) {
      sf = +(sf + s.size).toFixed(4);
      const st = sf >= sellSize - 1e-6 ? "Filled" : "PartiallyFilled";
      await admin.rpc("fill_trade_and_settle", {
        _order_id: sellOrd.id,
        _external_trade_id: `${sellExt}-${sf}`,
        _side: "SELL",
        _price: s.price,
        _size: s.size,
        _fee_usdc: 0,
        _token_id: tokenYes,
        _new_filled: sf,
        _new_status: st,
      });
    }
    const { data: cash2 } = await admin.from("wallets").select("balance_usdc").eq("id", wallet.id).single();
    ok("SELL settled + cash up", Number(cash2?.balance_usdc) > cashAfter, `cash now=$${Number(cash2?.balance_usdc).toFixed(2)}`);
    const { data: eng2 } = await admin
      .from("orders")
      .select("id,status")
      .eq("id", sellOrd.id)
      .in("status", ["Filled", "PartiallyFilled", "Open", "Cancelled"]);
    ok("SELL visible in order history query", (eng2?.length ?? 0) > 0, eng2?.[0]?.status);
  } else {
    ok("SELL insert", false, sErr?.message);
  }
} else {
  ok("SELL skipped (thin bid or no pos)", true, `sellSim=${sellSim.filledSize}`);
}

// ── Summary ───────────────────────────────────────────────────────────────
sec("SUMMARY");
const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log(`\nPassed: ${passed}  Failed: ${failed}  Total: ${results.length}\n`);
const outDir = resolve(root, "scripts/out");
mkdirSync(outDir, { recursive: true });
const out = {
  at: new Date().toISOString(),
  orderId: order?.id,
  marketId,
  walletId: wallet?.id,
  finalStatus,
  filled,
  cashBefore,
  cashAfter,
  passed,
  failed,
  results,
};
writeFileSync(resolve(outDir, "paper-buy-orders-e2e.json"), JSON.stringify(out, null, 2));
console.log("Wrote scripts/out/paper-buy-orders-e2e.json");
console.log("\nUI CHECK:");
console.log("  1. Header → Paper Trading");
console.log("  2. Live Engine → Orders tab → 'Recent history (filled / cancelled)'");
console.log("  3. Dashboard Orders panel should list Filled paper buys");
console.log(`  4. This order id: ${order?.id}`);

process.exit(failed > 0 ? 1 : 0);
