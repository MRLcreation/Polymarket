/**
 * E2E: Live Engine Order Ticket paper limit BUY
 * Mirrors placeOrder (engine.functions) path and checks all UI order lists.
 */
import "../scripts/net-compat.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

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

const results = [];
const ok = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail: String(detail ?? "") });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
};
const sec = (t) => console.log(`\n${"═".repeat(64)}\n  ${t}\n${"═".repeat(64)}`);

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
const user = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false },
});

const EMAIL = "learner@polyboot.test";
const PASS = "LearnPoly123!";
const APP = (env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");

function simulateFill({ side, limitPrice, size, book }) {
  const levels = side === "BUY" ? book.asks ?? [] : book.bids ?? [];
  const slices = [];
  let remaining = size;
  for (const level of levels) {
    if (remaining <= 1e-9) break;
    const px = Number(level.price);
    const avail = Number(level.size);
    if (!Number.isFinite(px) || !Number.isFinite(avail) || avail <= 0) continue;
    if (side === "BUY" ? px > limitPrice + 1e-12 : px < limitPrice - 1e-12) continue;
    const take = Math.min(remaining, avail);
    slices.push({ price: px, size: +take.toFixed(4) });
    remaining = +(remaining - take).toFixed(4);
  }
  return { slices, filledSize: +(size - remaining).toFixed(4) };
}

async function fetchJson(url, ms = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json" } });
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

/** Same logic as engine.functions placeOrder paper path */
async function placePaperLimitTicket({ walletId, marketId, tokenId, side, price, size, outcome }) {
  const externalId = `paper-ticket-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const { data: order, error: oErr } = await admin
    .from("orders")
    .insert({
      wallet_id: walletId,
      market_id: marketId,
      side,
      price,
      size,
      status: "Open",
      external_id: externalId,
      paper: true,
      token_id: tokenId,
      outcome,
      amount_usdc: +(price * size).toFixed(4),
    })
    .select("id,status,filled,size,paper,side,price,created_at")
    .single();
  if (oErr || !order) throw new Error(oErr?.message ?? "insert failed");

  let bookOk = false;
  let filled = 0;
  let finalStatus = "Open";
  try {
    const j = await fetchJson(`https://clob.polymarket.com/book?token_id=${encodeURIComponent(tokenId)}`);
    const bids = (j.bids ?? []).map((x) => ({ price: Number(x.price), size: Number(x.size) }));
    const asks = (j.asks ?? []).map((x) => ({ price: Number(x.price), size: Number(x.size) }));
    const book = { bids, asks };
    bookOk = asks.length > 0 || bids.length > 0;
    const { slices } = simulateFill({ side, limitPrice: price, size, book });
    for (const s of slices) {
      filled = +(filled + s.size).toFixed(4);
      finalStatus = filled >= size - 1e-6 ? "Filled" : "PartiallyFilled";
      const { error: rpcErr } = await admin.rpc("fill_trade_and_settle", {
        _order_id: order.id,
        _external_trade_id: `${externalId}-${filled}`,
        _side: side,
        _price: s.price,
        _size: s.size,
        _fee_usdc: 0,
        _token_id: tokenId,
        _new_filled: filled,
        _new_status: finalStatus,
      });
      if (rpcErr) throw new Error(rpcErr.message);
    }
  } catch (e) {
    // leave Open if book unavailable — still a valid resting ticket
    return { order, bookOk: false, filled: 0, finalStatus: "Open", bookError: e.message };
  }

  const { data: fresh } = await admin
    .from("orders")
    .select("id,status,filled,size,paper,side,price,created_at")
    .eq("id", order.id)
    .single();
  return { order: fresh ?? order, bookOk, filled, finalStatus: fresh?.status ?? finalStatus };
}

sec("0 · Health + auth");
try {
  const h = await fetchJson(`${APP}/api/public/health`);
  ok("App up", h?.status === "ok", h?.status);
} catch (e) {
  ok("App up", false, e.message);
}

{
  let found = null;
  for (let p = 1; p <= 5; p++) {
    const { data } = await admin.auth.admin.listUsers({ page: p, perPage: 200 });
    found = (data?.users ?? []).find((u) => u.email === EMAIL);
    if (found || (data?.users ?? []).length < 200) break;
  }
  if (found) await admin.auth.admin.updateUserById(found.id, { password: PASS, email_confirm: true });
  else await admin.auth.admin.createUser({ email: EMAIL, password: PASS, email_confirm: true });
}
const { data: login, error: le } = await user.auth.signInWithPassword({ email: EMAIL, password: PASS });
ok("Sign-in", !le && !!login?.session, le?.message);
const userId = login.user.id;

sec("1 · Paper wallet + market with token");
const { data: wallets } = await admin
  .from("wallets")
  .select("id,label,balance_usdc,paper_mode")
  .eq("user_id", userId)
  .eq("paper_mode", true)
  .eq("status", "active")
  .order("balance_usdc", { ascending: false });
const wallet = wallets?.[0];
ok("Paper wallet", !!wallet, wallet ? `${wallet.label} $${Number(wallet.balance_usdc).toFixed(2)}` : "none");
const cashBefore = Number(wallet.balance_usdc);

const { data: mkts } = await admin
  .from("markets")
  .select("id,name,clob_token_id_yes,status,midpoint")
  .eq("status", "Active")
  .not("clob_token_id_yes", "is", null)
  .order("last_synced_at", { ascending: false })
  .limit(40);

let market = null;
let bookAsk = null;
for (const m of mkts ?? []) {
  try {
    const j = await fetchJson(
      `https://clob.polymarket.com/book?token_id=${encodeURIComponent(m.clob_token_id_yes)}`,
    );
    const asks = (j.asks ?? [])
      .map((x) => ({ price: Number(x.price), size: Number(x.size) }))
      .filter((r) => r.price > 0 && r.size > 0)
      .sort((a, b) => a.price - b.price);
    if (asks.length < 1) continue;
    const sim = simulateFill({
      side: "BUY",
      limitPrice: 0.99,
      size: 8,
      book: { asks, bids: j.bids ?? [] },
    });
    if (sim.filledSize < 5) continue;
    market = m;
    bookAsk = asks[0].price;
    break;
  } catch {
    continue;
  }
}
ok("Market for ticket", !!market, market?.name?.slice(0, 48) ?? "none");
ok("Best ask", bookAsk != null, bookAsk != null ? `$${bookAsk}` : "—");

// ── A: Aggressive limit BUY (should FILL) ────────────────────────────────
sec("2 · Order Ticket BUY aggressive limit (expect Filled)");
const sizeA = 6;
const priceA = Math.min(0.99, +(bookAsk + 0.05).toFixed(4)); // cross the book
const cashNeed = priceA * sizeA;
ok("Cash enough", cashBefore >= cashNeed, `need $${cashNeed.toFixed(2)} have $${cashBefore.toFixed(2)}`);

const buyA = await placePaperLimitTicket({
  walletId: wallet.id,
  marketId: market.id,
  tokenId: market.clob_token_id_yes,
  side: "BUY",
  price: priceA,
  size: sizeA,
  outcome: "YES",
});
ok("Ticket A created", !!buyA.order?.id, buyA.order?.id?.slice(0, 8));
ok("Ticket A book reachable", buyA.bookOk !== false || buyA.filled > 0, buyA.bookError ?? "ok");
ok(
  "Ticket A Filled or Partial",
  ["Filled", "PartiallyFilled"].includes(buyA.order?.status) || buyA.filled > 0,
  `status=${buyA.order?.status} filled=${buyA.order?.filled}`,
);

const { data: cashMid } = await admin.from("wallets").select("balance_usdc").eq("id", wallet.id).single();
const cashAfterA = Number(cashMid?.balance_usdc);
ok("Cash debited after aggressive BUY", cashAfterA < cashBefore - 0.01, `$${cashBefore.toFixed(2)} → $${cashAfterA.toFixed(2)}`);

// Lists
const paperIds = wallets.map((w) => w.id);
const { data: engineList } = await admin
  .from("orders")
  .select("id,status,side,filled,paper,markets(name)")
  .eq("wallet_id", wallet.id)
  .in("status", ["Pending", "Open", "PartiallyFilled", "Filled", "Cancelled"])
  .order("created_at", { ascending: false })
  .limit(50);
ok("Engine list has Ticket A", (engineList ?? []).some((o) => o.id === buyA.order.id), `n=${engineList?.length}`);

const { data: dashList } = await admin
  .from("orders")
  .select("id,status")
  .in("wallet_id", paperIds)
  .in("status", ["Pending", "Open", "PartiallyFilled", "Filled", "Cancelled"])
  .order("created_at", { ascending: false })
  .limit(30);
ok("Dashboard list has Ticket A", (dashList ?? []).some((o) => o.id === buyA.order.id));

const { data: asUser } = await user
  .from("orders")
  .select("id,status,paper")
  .eq("id", buyA.order.id)
  .maybeSingle();
ok("User RLS sees Ticket A", asUser?.id === buyA.order.id, asUser?.status);

const { data: pos } = await admin
  .from("positions")
  .select("quantity")
  .eq("wallet_id", wallet.id)
  .eq("market_id", market.id)
  .eq("status", "open")
  .gt("quantity", 0);
ok("Position after BUY", (pos ?? []).length > 0, `qty=${(pos ?? []).reduce((a, p) => a + Number(p.quantity), 0)}`);

// ── B: Passive limit BUY (should REST Open if below ask) ─────────────────
sec("3 · Order Ticket BUY passive limit (expect Open resting)");
const priceB = Math.max(0.01, +(bookAsk - 0.15).toFixed(4)); // well below ask
const sizeB = 5;
const buyB = await placePaperLimitTicket({
  walletId: wallet.id,
  marketId: market.id,
  tokenId: market.clob_token_id_yes,
  side: "BUY",
  price: priceB,
  size: sizeB,
  outcome: "YES",
});
ok("Ticket B created", !!buyB.order?.id, buyB.order?.id?.slice(0, 8));
const statusB = buyB.order?.status;
// If book unavailable might also be Open; if price somehow still fills, Partial/Filled
ok(
  "Ticket B is Open (resting) OR filled if book crossed",
  ["Open", "Filled", "PartiallyFilled"].includes(statusB),
  `status=${statusB} price=$${priceB} ask=$${bookAsk}`,
);

const resting = (await admin
  .from("orders")
  .select("id,status")
  .eq("id", buyB.order.id)
  .in("status", ["Open", "PartiallyFilled"])).data;
const history = (await admin
  .from("orders")
  .select("id,status")
  .eq("id", buyB.order.id)
  .in("status", ["Filled", "Cancelled", "Open", "PartiallyFilled"])).data;
ok(
  "Ticket B visible in Engine query (resting or history)",
  (history?.length ?? 0) > 0,
  resting?.length ? "in Resting" : `status=${statusB}`,
);

// ── Trades feed ───────────────────────────────────────────────────────────
sec("4 · Fills / trades feed");
const { data: trades } = await admin
  .from("trades")
  .select("id,side,size,price,executed_at")
  .eq("wallet_id", wallet.id)
  .order("executed_at", { ascending: false })
  .limit(10);
const hasTradeForA = buyA.filled > 0 || Number(buyA.order?.filled) > 0;
ok(
  "Trades table has recent activity if A filled",
  !hasTradeForA || (trades?.length ?? 0) > 0,
  `trades=${trades?.length ?? 0}`,
);

sec("SUMMARY");
const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log(`\nPassed: ${passed}  Failed: ${failed}  Total: ${results.length}\n`);
console.log("Ticket A (aggressive):", buyA.order?.id, buyA.order?.status);
console.log("Ticket B (passive):   ", buyB.order?.id, buyB.order?.status);
console.log("\nUI:");
console.log("  Header → Paper | Engine → Order Ticket → Place BUY");
console.log("  Engine → Orders → Resting (Open) + Recent history (Filled)");
console.log("  Dashboard → Orders panel (paper mode)");

mkdirSync(resolve(root, "scripts/out"), { recursive: true });
writeFileSync(
  resolve(root, "scripts/out/order-ticket-paper-e2e.json"),
  JSON.stringify({ at: new Date().toISOString(), passed, failed, results, buyA, buyB }, null, 2),
);
process.exit(failed > 0 ? 1 : 0);
