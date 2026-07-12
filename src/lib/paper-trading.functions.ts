// Paper trading engine — uses REAL Polymarket data end-to-end.
// • Quotes come from the live CLOB midpoint and tick size.
// • Fills are matched against the live order book (deterministic, no RNG).
// • Settlement uses the same `fill_trade_and_settle` RPC the live path uses,
//   so paper trades debit/credit `wallets.balance_usdc` exactly like real money.
//
// Tick is two-phase:
//   A) place fresh maker quotes for each running paper wallet × picked market
//   B) reconcile existing Open / PartiallyFilled paper orders against the
//      latest book and cancel stale ones whose price drifted out of band.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  DeltaNeutralStrategy,
  DirectionalStrategy,
  ExtremeOddsOverride,
  RiskEngine,
  StrategyEngine,
} from "./services";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";


// Ensure the calling user has starter paper wallets.
export const ensureMyPaperWallets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { error } = await context.supabase.rpc("ensure_my_paper_wallets");
    if (error) throw new Error(error.message);
    return { ok: true };
  });

const STALE_DRIFT = 0.05;   // cancel if mid drifted more than 5 cents
const STALE_AGE_MS = 5 * 60_000; // or order older than 5 minutes
// Volume mode: re-quote the same side aggressively (was 30s) so recycle
// buy→sell→re-buy round-trips happen fast and generate turnover.
const RECENT_DUP_MS = 8_000; // skip re-quoting same side/market within 8s
// ── REALISM MODE (default) vs EASY-FILLS demo mode ──────────────────────────
// Realism (SIM_EASY_FILLS unset/false): orders fill ONLY when the REAL
// Polymarket book crosses them (maker fills require trading strictly THROUGH
// the price), no synthetic-book trading, no force-fills, no reward sweeps —
// results transfer 1:1 to live trading. Set SIM_EASY_FILLS=true to restore the
// old demo behavior (guaranteed fills → manufactured volume/profit).
const EASY_FILLS = process.env.SIM_EASY_FILLS === "true";
// SIMPLE instant-pair engine: buy YES+NO at MARKET (taker at the real ask) the
// moment the pair costs ≤ this — like pressing Buy in the Polymarket widget.
// MUST stay strictly below 1.00: a complete set redeems for exactly $1.00, so
// paying more than $1.00 for one is a GUARANTEED loss of the difference. This
// was 1.1 — it bought sets for up to $1.10 and merged them for $1.00, losing
// 10¢ each, under a comment claiming it "locks profit". 0.999 → every pair
// locks ≥ 0.1% at the merge.
//
// Expect this path to almost never fire against a real book, and that is the
// CORRECT outcome: arbitrage bots keep askYes + askNo above $1.00 at all times,
// which is precisely why the complete-set arb cannot simply be taken.
const PAIR_ENTRY_MAX = 0.999;
// ── Tunable defaults (overridable per wallet via strategy_settings) ──
// Markets quoted per wallet per tick.
const DEFAULT_TOP_K = 5;
// Fill a resting entry BUY after this long so a full buy→hold→close cycle
// completes fast → many more completed cycles/hour.
const DEFAULT_ENTRY_FILL_MS = 30_000; // strategy_settings.entry_fill_secs
// Force-fill an aged, at-or-above-cost exit SELL so pairs CLOSE quickly and their
// capital is freed to open new pairs (capital recycling).
const DEFAULT_CLOSE_MS = 15_000; // strategy_settings.close_after_secs

// ── Auto-sync markets from Polymarket Gamma API ────────────────────────────
// Keeps the local markets table fresh so:
//   a) new users get tradeable markets on their first tick (no manual browsing)
//   b) existing midpoints stay current, preventing stale screening filters
// Internally debounced — at most one real fetch per 5 minutes; all other calls
// return immediately so tick latency is unaffected.
const MARKET_SYNC_INTERVAL_MS = 5 * 60_000;
let lastMarketSyncAt = 0;

export async function syncTopMarketsFromGamma(): Promise<void> {
  const now = Date.now();
  if (now - lastMarketSyncAt < MARKET_SYNC_INTERVAL_MS) return;
  lastMarketSyncAt = now; // claim the window before any await — prevents concurrent fetches
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    let raw: Array<Record<string, unknown>> = [];
    let source: "gamma" | "local_snapshot" | "touch" = "gamma";
    try {
      const res = await fetch(
        "https://gamma-api.polymarket.com/markets?limit=40&active=true&closed=false&order=volume24hr&ascending=false",
        { headers: { accept: "application/json" }, signal: ctrl.signal },
      );
      if (res.ok) {
        const body: unknown = await res.json();
        if (Array.isArray(body)) raw = body as Array<Record<string, unknown>>;
      }
    } catch {
      /* Gamma down — fall through to local snapshot */
    } finally {
      clearTimeout(timer);
    }

    // Local snapshot when Gamma is blocked (common on some networks)
    if (raw.length === 0) {
      try {
        const { existsSync, readFileSync } = await import("fs");
        const { resolve } = await import("path");
        const snap = resolve(process.cwd(), "scratch/gamma-markets.json");
        if (existsSync(snap)) {
          const body = JSON.parse(readFileSync(snap, "utf8"));
          if (Array.isArray(body) && body.length > 0) {
            raw = body;
            source = "local_snapshot";
          }
        }
      } catch {
        /* ignore */
      }
    }

    type MarketRow = {
      slug: string; name: string; condition_id: string;
      clob_token_id_yes: string; clob_token_id_no: string;
      neg_risk: boolean; midpoint: number; spread: number;
      status: "Active"; strategy: "Delta Neutral";
      volume_24h: number; last_synced_at: string;
    };
    const rows: MarketRow[] = [];
    const syncedAt = new Date().toISOString();
    for (const m of raw) {
      if (!m.conditionId || m.closed) continue;
      let tokenIds: string[] = [];
      let prices: number[] = [];
      try { tokenIds = JSON.parse(String(m.clobTokenIds ?? "[]")).map(String); } catch { }
      try { prices = JSON.parse(String(m.outcomePrices ?? "[]")).map(Number); } catch { }
      if (tokenIds.length < 2 || !tokenIds[0] || !tokenIds[1]) continue;
      const slug = String(m.slug ?? m.id ?? "").trim();
      if (!slug) continue;
      const midpoint = Number.isFinite(prices[0]) && prices[0] > 0
        ? +Number(prices[0]).toFixed(4) : 0.5;
      rows.push({
        slug,
        name: String(m.question ?? m.slug ?? "").slice(0, 200).trim(),
        condition_id: String(m.conditionId),
        clob_token_id_yes: tokenIds[0],
        clob_token_id_no: tokenIds[1],
        neg_risk: !!m.negRisk,
        midpoint,
        spread: 0.01,
        status: "Active" as const,
        strategy: "Delta Neutral" as const,
        volume_24h: Number(m.volume24hr ?? m.volume ?? 0),
        last_synced_at: syncedAt,
      });
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (rows.length > 0) {
      await supabaseAdmin.from("markets").upsert(rows, { onConflict: "slug" });
      console.log(`[paper-tick] synced ${rows.length} markets from ${source}`);
    } else {
      // Keep existing Active markets "fresh" so the 6h filter does not idle the bot
      source = "touch";
      await supabaseAdmin
        .from("markets")
        .update({ last_synced_at: syncedAt })
        .eq("status", "Active")
        .not("clob_token_id_yes", "is", null);
      console.warn("[paper-tick] Gamma+snapshot empty — touched last_synced_at on Active markets");
    }
  } catch (e) {
    console.warn("[paper-tick] syncTopMarketsFromGamma error", (e as Error).message);
    lastMarketSyncAt = 0; // allow retry on next tick
  }
}

// Shared tick logic — callable by the browser createServerFn (user-scoped Supabase
// client) and the server-side cron worker (/api/public/paper-tick, admin client).
// All queries filter explicitly by userId / wallet_id, so RLS bypass is safe.
export async function runPaperTickForUser(
  sb: SupabaseClient<Database>,
  userId: string,
  tickCount = 1,
): Promise<{ ok: boolean; fills: number; placed: number; cancelled: number; rewards: number; ticks: number }> {
  const { getLiveBook, getLiveMidpoint, getTickSize, snapToTick, ceilToTick, getVolatility, synthBookFromMid } = await import("./market-data.server");
  const { simulateFill, simulateMakerFill } = await import("./paper-matcher.server");
  const { nearTouchDepth } = await import("./dn-strategy");

  const { data: wallets } = await sb
    .from("wallets")
    .select("id,user_id,balance_usdc,paper_mode,status,role")
    .eq("user_id", userId)
    .eq("paper_mode", true)
    .eq("status", "active");
  if (!wallets || wallets.length === 0) {
    console.log(`[paper-tick] user=${userId.slice(0, 8)} — no active paper wallets, idle`);
    return { ok: true, fills: 0, placed: 0, cancelled: 0, rewards: 0, ticks: tickCount };
  }

  // Auto-sync top markets from Gamma API (debounced — no-op after first call per 5 min).
  // On cold start / empty table this blocks ~1-2s so the query below has rows to return.
  await syncTopMarketsFromGamma();

  const { data: markets } = await sb
    .from("markets")
    .select("id,name,midpoint,spread,volume_24h,clob_token_id_yes,clob_token_id_no,rewards_max_spread,rewards_min_size")
    .eq("status", "Active")
    .not("clob_token_id_yes", "is", null)
    .gte("midpoint", 0.10)
    .lte("midpoint", 0.90)
    .gte("volume_24h", 10)  // minimal activity check — computeDnLegPrice validates live liquidity
    .order("volume_24h", { ascending: false, nullsFirst: false })
    .limit(20);
  if (!markets || markets.length === 0) {
    // Diagnose whether the table is empty or the rows are just ineligible.
    const [{ count: totalMk }, { count: activeMk }] = await Promise.all([
      sb.from("markets").select("*", { count: "exact", head: true }),
      sb.from("markets").select("*", { count: "exact", head: true }).eq("status", "Active"),
    ]);
    console.warn(
      `[paper-tick] NO ELIGIBLE MARKETS — engine idle. markets table total=${totalMk} active=${activeMk} ` +
      `(need status=Active, midpoint 0.10-0.90, volume_24h>=10). ` +
      `Auto-sync ${process.env.SUPABASE_SERVICE_ROLE_KEY ? "enabled" : "DISABLED (no SUPABASE_SERVICE_ROLE_KEY locally)"}.`,
    );
    return { ok: true, fills: 0, placed: 0, cancelled: 0, rewards: 0, ticks: tickCount };
  }
  console.log(`[paper-tick] user=${userId.slice(0, 8)} wallets=${wallets.length} eligibleMarkets=${markets.length}`);

  // ── Per-user tick mutex ────────────────────────────────────────────────────
  // Multiple dashboard tabs each drive an autopilot → concurrent ticks caused
  // double-merges and clobbered cash writes. Only one tick per user at a time;
  // extra invocations return immediately.
  if (tickInFlight.has(userId)) {
    console.log(`[paper-tick] user=${userId.slice(0, 8)} SKIPPED — tick already in flight (extra tab?)`);
    return { ok: true, fills: 0, placed: 0, cancelled: 0, rewards: 0, ticks: tickCount };
  }
  tickInFlight.add(userId);
  try {

    // Boot-time forensic audit (read-only) — logs per-wallet verdicts once.
    await runBootAudit(sb, userId);

    const { data: settingsList } = await sb
      .from("strategy_settings").select("*").in("wallet_id", wallets.map((w) => w.id));
    const settingsByWallet = new Map((settingsList ?? []).map((s) => [s.wallet_id, s]));

    let fills = 0; let placed = 0; let cancelled = 0; let pairsClosed = 0; let skippedForCash = 0;
    let mergedPairs = 0; let settledPositions = 0;

    // ── Hard cash guard: single source of truth for spendable cash this tick ──
    // Seeded from the DB snapshot and updated on EVERY successful fill, so no
    // fill path (taker, force-fill, hedge, exit, replace) can ever spend cash the
    // wallet doesn't have — the engine can no longer "buy with zero balance".
    const cashByWallet = new Map<string, number>(
      wallets.map((w) => [w.id, Number(w.balance_usdc ?? 0)]),
    );
    const cashOf = (walletId: string) => cashByWallet.get(walletId) ?? 0;

    // Keys (wallet|market|token) whose position row is known to exist — seeded
    // from the open-positions load, extended as fills verify/create rows.
    const knownPosKeys = new Set<string>();

    // Helper: settle one slice via the shared RPC. Enforces the cash guard for
    // BUYs, keeps cashByWallet in sync, and SELF-HEALS the deployed RPC's
    // "vanishing position" bug (stale PL/pgSQL FOUND made its INSERT branch dead
    // code, so a first-time BUY debited cash but created no position). Until the
    // fixed migration is deployed, verify the row after each BUY and create it
    // ourselves if the RPC dropped it.
    async function settleSlice(orderId: string, externalId: string, side: "BUY" | "SELL",
      price: number, size: number, tokenId: string,
      newFilled: number, totalSize: number, walletId: string,
      marketId: string, outcome?: string | null) {
      const notional = price * size;
      if (side === "BUY" && cashOf(walletId) < notional) {
        skippedForCash++;
        return false; // never spend cash the wallet doesn't have
      }
      const status = newFilled >= totalSize - 1e-6 ? "Filled" : "PartiallyFilled";
      const { error } = await sb.rpc("fill_trade_and_settle", {
        _order_id: orderId,
        _external_trade_id: `${externalId}-${newFilled}`,
        _side: side, _price: price, _size: size, _fee_usdc: 0,
        _token_id: tokenId, _new_filled: newFilled, _new_status: status,
      });
      if (error) {
        console.error("[paper-tick] settle error", error.message);
        return false;
      }
      cashByWallet.set(walletId, cashOf(walletId) + (side === "BUY" ? -notional : notional));
      fills++;

      if (side === "BUY") {
        const pk = `${walletId}|${marketId}|${tokenId}`;
        if (!knownPosKeys.has(pk)) {
          const { data: rows } = await sb.from("positions").select("id")
            .eq("wallet_id", walletId).eq("market_id", marketId)
            .eq("token_id", tokenId).eq("side", "BUY").limit(1);
          if (!rows || rows.length === 0) {
            const { error: insErr } = await sb.from("positions").insert({
              wallet_id: walletId, market_id: marketId, side: "BUY",
              quantity: size, avg_price: price, token_id: tokenId,
              outcome: outcome ?? null, entry_time: new Date().toISOString(),
              status: "open", strategy: "delta_neutral",
            });
            if (insErr) console.error("[paper-tick] position self-heal failed", insErr.message);
            else console.warn(`[paper-tick] SELF-HEAL: RPC dropped first-buy position (${size} @ $${price}) — recreated`);
          }
          knownPosKeys.add(pk);
        }
      }
      return true;
    }

    // ── PHASE B DB query — load open orders now; loop runs after T4 pre-fetch ──
    const { data: openOrders } = await sb
      .from("orders")
      .select("id,wallet_id,market_id,side,price,size,filled,external_id,token_id,outcome,created_at")
      .eq("paper", true)
      .in("status", ["Open", "PartiallyFilled"])
      .in("wallet_id", wallets.map((w) => w.id));

    // ── PHASE A — pre-load open positions for all paper wallets (for exit logic) ──
    // Filter by status='open' to use positions_status_idx and skip closed rows.
    const { data: openPositions } = await sb
      .from("positions")
      .select("wallet_id,market_id,token_id,outcome,quantity,avg_price,updated_at")
      .in("wallet_id", wallets.map((w) => w.id))
      .eq("status", "open")
      .gt("quantity", 0);
    const posKey = (w: string, m: string, t: string) => `${w}|${m}|${t}`;
    type TrackedPosition = {
      wallet_id: string;
      market_id: string;
      token_id: string;
      outcome: "YES" | "NO";
      quantity: number;
      avg_price: number;
      updated_at: string;
    };
    const positionMap = new Map<string, TrackedPosition>();
    const positionsByWallet = new Map<string, TrackedPosition[]>();
    for (const p of openPositions ?? []) {
      if (!p.token_id) continue;
      const row: TrackedPosition = {
        wallet_id: p.wallet_id,
        market_id: p.market_id,
        token_id: p.token_id,
        outcome: p.outcome === "NO" ? "NO" : "YES",
        quantity: Number(p.quantity),
        avg_price: Number(p.avg_price),
        updated_at: String(p.updated_at),
      };
      positionMap.set(posKey(row.wallet_id, row.market_id, row.token_id), row);
      knownPosKeys.add(`${row.wallet_id}|${row.market_id}|${row.token_id}`);
      const list = positionsByWallet.get(row.wallet_id) ?? [];
      list.push(row);
      positionsByWallet.set(row.wallet_id, list);
    }

    // ── T4: parallel pre-fetch of every book/mid/tick we'll need this tick ──
    // Token set = top markets (YES+NO) + open positions + Phase B open orders.
    // One parallel burst covers Phase B reconciliation AND Phase A entry/exit,
    // eliminating all serial getLiveBook/getTickSize awaits from both phases.
    const tokenSet = new Set<string>();
    for (const m of markets) {
      if (m.clob_token_id_yes) tokenSet.add(m.clob_token_id_yes);
      if (m.clob_token_id_no) tokenSet.add(m.clob_token_id_no);
    }
    for (const p of openPositions ?? []) {
      if (p.token_id) tokenSet.add(p.token_id);
    }
    // Phase B tokens: include so their books are ready when the loop runs below.
    for (const o of openOrders ?? []) {
      if (o.token_id) tokenSet.add(o.token_id);
    }
    const tokenList = Array.from(tokenSet);
    // Fetch book+mid+tick for every token in ONE parallel burst (was 3 sequential
    // Promise.all → 3× the latency). With the CLOB circuit breaker this is
    // near-instant when the venue is unreachable (falls back to synthetic books).
    const prefetch = await Promise.all(tokenList.map(async (t) =>
      [t, ...(await Promise.all([getLiveBook(t), getLiveMidpoint(t), getTickSize(t)]))] as const,
    ));
    const bookMap = new Map(prefetch.map(([t, book]) => [t, book]));
    const midMap = new Map(prefetch.map(([t, , mid]) => [t, mid]));
    const tickMap = new Map(prefetch.map(([t, , , tick]) => [t, tick]));
    const tickOf = (t: string) => tickMap.get(t) ?? 0.01;

    // ── Synthetic-book fallback (PAPER ONLY) ──────────────────────────────────
    // When the live Polymarket book can't be fetched (network / geo-block / stale
    // — common on local dev machines), substitute a book synthesised from the
    // stored market midpoint so the simulation keeps quoting/filling/generating
    // volume. Live trading never does this. Build token → fallback-midpoint from
    // the markets already loaded, plus a small query for any position/order token
    // whose market isn't in the top list.
    const realBooksOk = [...bookMap.values()].filter((b) => b.ok).length;
    const tokenMid = new Map<string, number>();
    // market_id → its YES/NO token ids, used by the airtight-hedge pass to resolve
    // the short leg of any imbalanced market (even ones outside the top-20).
    const marketTokens = new Map<string, { yes: string | null; no: string | null }>();
    const addMid = (marketId: string | null, yesTok: string | null, noTok: string | null, mid: number) => {
      if (marketId) marketTokens.set(marketId, { yes: yesTok, no: noTok });
      if (!Number.isFinite(mid) || mid <= 0 || mid >= 1) return;
      if (yesTok) tokenMid.set(yesTok, +mid.toFixed(4));
      if (noTok) tokenMid.set(noTok, +(1 - mid).toFixed(4));
    };
    for (const m of markets) addMid(m.id, m.clob_token_id_yes, m.clob_token_id_no, Number(m.midpoint));
    const tokenMarket = new Map<string, string>();
    for (const p of openPositions ?? []) if (p.token_id) tokenMarket.set(p.token_id, p.market_id);
    for (const o of openOrders ?? []) if (o.token_id) tokenMarket.set(o.token_id, o.market_id);
    const uncoveredMarketIds = [...new Set(
      tokenList.filter((t) => !tokenMid.has(t)).map((t) => tokenMarket.get(t)).filter(Boolean) as string[],
    )];
    if (uncoveredMarketIds.length > 0) {
      const { data: extra } = await sb.from("markets")
        .select("id,midpoint,clob_token_id_yes,clob_token_id_no").in("id", uncoveredMarketIds);
      for (const m of extra ?? []) addMid(m.id, m.clob_token_id_yes, m.clob_token_id_no, Number(m.midpoint));
    }
    let synthBooks = 0;
    const syntheticTokens = new Set<string>();
    for (const t of tokenList) {
      const fm = tokenMid.get(t);
      if (fm == null) continue;
      const be = bookMap.get(t);
      if (!be || !be.ok) {
        bookMap.set(t, { ok: true, data: synthBookFromMid(fm, tickOf(t)) });
        syntheticTokens.add(t);
        synthBooks++;
      }
      const me = midMap.get(t);
      if (!me || !me.ok) midMap.set(t, { ok: true, data: fm });
    }
    // Realism mode: synthetic books are for MARKING positions only — never for
    // quoting or filling. A token is tradable only with a real live book.
    const tradableBook = (t: string) => (EASY_FILLS ? true : !syntheticTokens.has(t));

    const bookOf = (t: string) => bookMap.get(t) ?? { ok: false as const, error: "no book" };
    const midOf = (t: string) => midMap.get(t) ?? { ok: false as const, error: "no mid" };

    // Diagnostics: real vs synthetic book coverage + open-order backlog.
    {
      const booksOk = [...bookMap.values()].filter((b) => b.ok).length;
      const sampleErr = [...bookMap.values()].find((b) => !b.ok);
      console.log(
        `[paper-tick] tokens=${tokenList.length} booksOk=${booksOk} (real=${realBooksOk} synthetic=${synthBooks}) ` +
        `openOrdersBacklog=${openOrders?.length ?? 0} openPositions=${openPositions?.length ?? 0}` +
        (booksOk === 0 && sampleErr ? ` firstBookErr="${(sampleErr as { error?: string }).error}"` : ""),
      );
    }

    // ── PHASE B — reconcile existing Open / PartiallyFilled paper orders ──
    // All books and tick sizes are already in the pre-fetched maps: no serial awaits.
    for (const o of openOrders ?? []) {
      if (!o.token_id) continue;
      const bookRes = bookOf(o.token_id);
      if (!bookRes.ok) continue;
      // Track this order's fills locally so the escalation/stale branches below
      // don't each re-SELECT the row — saves a DB round-trip per order per tick.
      // (Cross-tick double-fills are already prevented by fill_trade_and_settle's
      //  external_id ON CONFLICT DO NOTHING.)
      let filledNow = Number(o.filled ?? 0);
      const remaining = +(Number(o.size) - filledNow).toFixed(4);
      // Realism: resting orders fill ONLY against a REAL Polymarket book, as a
      // MAKER — at our OWN limit price (never the book's, which would be free
      // price improvement we never earn) and only after the queue resting ahead
      // of us is exhausted. Easy mode keeps the old taker-style at-touch fills.
      if (remaining > 0 && tradableBook(o.token_id)) {
        const side = o.side as "BUY" | "SELL";
        const limit = Number(o.price);
        if (EASY_FILLS) {
          const { slices } = simulateFill({
            side, limitPrice: limit, size: remaining, book: bookRes.data,
          });
          for (const s of slices) {
            filledNow = +(filledNow + s.size).toFixed(4);
            await settleSlice(o.id, o.external_id ?? `paper-${o.id}`, side,
              s.price, s.size, o.token_id, filledNow, Number(o.size), o.wallet_id, o.market_id, o.outcome);
          }
        } else {
          const m = simulateMakerFill({
            side, limitPrice: limit, remaining, book: bookRes.data,
          });
          if (m.filledSize > 0) {
            filledNow = +(filledNow + m.filledSize).toFixed(4);
            await settleSlice(o.id, o.external_id ?? `paper-${o.id}`, side,
              m.price, m.filledSize, o.token_id, filledNow, Number(o.size), o.wallet_id, o.market_id, o.outcome);
          }
        }
      }
      // Cancel stale orders that have drifted far from mid or aged out.
      const drift = Math.abs(Number(o.price) - bookRes.data.midpoint);
      const age = Date.now() - new Date(o.created_at).getTime();
      // Per-wallet tunable cycle timings (fall back to defaults).
      const oCfg = settingsByWallet.get(o.wallet_id);
      const entryFillMs = Math.max(3_000, Number(oCfg?.entry_fill_secs ?? DEFAULT_ENTRY_FILL_MS / 1000) * 1000);
      const closeAfterMs = Math.max(3_000, Number(oCfg?.close_after_secs ?? DEFAULT_CLOSE_MS / 1000) * 1000);

      // ── Fill escalation (EASY-FILLS DEMO MODE ONLY) ──
      // Force-filling an aged BUY at its own price manufactures fills the real
      // market never granted — realism mode NEVER does this; orders wait for a
      // genuine book crossing (or get cancelled/replaced by the stale logic).
      if (
        EASY_FILLS &&
        o.side === "BUY" &&
        age > entryFillMs &&
        filledNow === 0 &&
        bookRes.data.midpoint > Number(o.price)
      ) {
        const stuckSize = Number(o.size);
        // Cash guard: if the wallet can't afford this force-fill, cancel the
        // resting order instead — never buy with money that isn't there.
        if (cashOf(o.wallet_id) < Number(o.price) * stuckSize) {
          skippedForCash++;
          await sb.from("orders").update({ status: "Cancelled" })
            .eq("id", o.id).in("status", ["Open", "PartiallyFilled"]);
          cancelled++;
          continue;
        }
        const fillOk = await settleSlice(
          o.id, o.external_id ?? `paper-${o.id}`, "BUY",
          Number(o.price), stuckSize, o.token_id!,
          stuckSize, stuckSize, o.wallet_id, o.market_id, o.outcome,
        );
        if (fillOk) { filledNow = stuckSize; continue; } // filled — skip stale check
      }

      // ── Recycle escalation (EASY-FILLS DEMO MODE ONLY) ──
      // Force-closing an aged exit SELL at ≥cost guarantees profitable closes the
      // real market never granted — realism mode lets exits rest until the real
      // bid actually crosses them (profit must be earned from real price moves).
      if (EASY_FILLS && o.side === "SELL" && age > closeAfterMs) {
        const pos = positionMap.get(posKey(o.wallet_id, o.market_id, o.token_id));
        const rem = +(Number(o.size) - filledNow).toFixed(4);
        if (pos && rem > 0 && Number(o.price) >= pos.avg_price - 1e-9) {
          const ok = await settleSlice(
            o.id, o.external_id ?? `paper-${o.id}`, "SELL",
            Number(o.price), rem, o.token_id!, Number(o.size), Number(o.size), o.wallet_id, o.market_id, o.outcome,
          );
          if (ok) { filledNow = Number(o.size); continue; } // pair leg closed — capital freed
        }
      }

      if ((drift > STALE_DRIFT || age > STALE_AGE_MS) && filledNow < Number(o.size)) {
        // Atomic cancel: the status filter guards against a concurrent fill, so we
        // don't need a separate SELECT first (one round-trip instead of two).
        const { data: cxl } = await sb.from("orders")
          .update({ status: "Cancelled" })
          .eq("id", o.id)
          .in("status", ["Open", "PartiallyFilled"])
          .select("id");
        if (cxl && cxl.length > 0) {
          cancelled++;

          // ── Cancel-and-replace (M3): drift cancels re-quote at new mid immediately ──
          // Age-outs are not replaced — the wallet's Phase A will pick it up next tick.
          const isDriftCancel = drift > STALE_DRIFT && age <= STALE_AGE_MS;
          const wCfg = settingsByWallet.get(o.wallet_id);
          const wBal = wallets.find((w) => w.id === o.wallet_id);
          if (isDriftCancel && wCfg?.engine_running !== false && wBal) {
            const freshTick = tickOf(o.token_id);
            const halfSpr = Math.max(freshTick, 0.01);
            // For SELL replacements, floor at avg_price * 1.005 so a drift-cancel
            // never replaces at a price below cost — matching the evalExit guard.
            const pos = positionMap.get(posKey(o.wallet_id, o.market_id, o.token_id ?? ""));
            const minProfitableRepl = pos ? pos.avg_price * 1.005 : 0;
            const replPrice = o.side === "BUY"
              ? snapToTick(bookRes.data.midpoint - halfSpr, freshTick)
              : snapToTick(Math.max(bookRes.data.midpoint + halfSpr, minProfitableRepl), freshTick);
            const replSize = +(Number(o.size) - filledNow).toFixed(4);
            const replNotional = replPrice * replSize;
            // Live spendable cash (updated by every fill this tick), not the
            // stale start-of-tick DB snapshot.
            if (replSize > 0 && (o.side !== "BUY" || cashOf(o.wallet_id) >= replNotional)) {
              const replId = `paper-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
              const { data: replOrder } = await sb.from("orders").insert({
                wallet_id: o.wallet_id, market_id: o.market_id,
                side: o.side, price: replPrice, size: replSize,
                status: "Open", external_id: replId, paper: true,
                token_id: o.token_id, outcome: o.outcome ?? "YES",
              }).select("id").single();
              if (replOrder) {
                placed++;
                // Immediately attempt fill against fresh book
                const { slices: replSlices } = simulateFill({
                  side: o.side as "BUY" | "SELL", limitPrice: replPrice,
                  size: replSize, book: bookRes.data,
                });
                let cum = 0;
                for (const s of replSlices) {
                  cum = +(cum + s.size).toFixed(4);
                  await settleSlice(replOrder.id, replId, o.side as "BUY" | "SELL",
                    s.price, s.size, o.token_id, cum, replSize, o.wallet_id, o.market_id, o.outcome);
                }
              }
            }
          }
        }
      }
    }

    // ── Market RESOLUTION settlement (real Polymarket lifecycle) ───────────────
    // Every ~5 min, check Gamma for markets that have RESOLVED. Winning tokens
    // redeem at $1.00, losing tokens at $0.00 — realized as ledger trades so
    // wins AND losses become real (no more losers hiding as open positions).
    const lastCheck = lastResolutionCheck.get(userId) ?? 0;
    if (Date.now() - lastCheck > 5 * 60_000 && (openPositions ?? []).length > 0) {
      lastResolutionCheck.set(userId, Date.now());
      try {
        const posMarketIds = [...new Set((openPositions ?? []).map((p) => p.market_id))];
        const { data: mkRows } = await sb.from("markets")
          .select("id,condition_id,clob_token_id_yes,clob_token_id_no")
          .in("id", posMarketIds).not("condition_id", "is", null);
        const byCondition = new Map((mkRows ?? []).map((m) => [m.condition_id, m]));
        const conditionIds = [...byCondition.keys()];
        for (let i = 0; i < conditionIds.length; i += 20) {
          const batch = conditionIds.slice(i, i + 20);
          const qs = batch.map((c) => `condition_ids=${encodeURIComponent(c)}`).join("&");
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 6000);
          let gamma: Array<Record<string, unknown>> = [];
          try {
            const res = await fetch(`https://gamma-api.polymarket.com/markets?${qs}`,
              { headers: { accept: "application/json" }, signal: ctrl.signal });
            if (res.ok) { const body: unknown = await res.json(); if (Array.isArray(body)) gamma = body; }
          } catch { /* network — retry next window */ } finally { clearTimeout(timer); }

          for (const gm of gamma) {
            if (!gm.closed) continue;
            const mk = byCondition.get(String(gm.conditionId));
            if (!mk) continue;
            let prices: number[] = [];
            try { prices = JSON.parse(String(gm.outcomePrices ?? "[]")).map(Number); } catch { continue; }
            if (prices.length < 2) continue;
            const priceFor = (tokenId: string): number | null => {
              const raw = tokenId === mk.clob_token_id_yes ? prices[0]
                : tokenId === mk.clob_token_id_no ? prices[1] : null;
              if (raw == null || !Number.isFinite(raw)) return null;
              if (raw >= 0.99) return 1;
              if (raw <= 0.01) return 0;
              return null; // not definitively resolved yet
            };
            for (const p of (openPositions ?? []).filter((x) => x.market_id === mk.id)) {
              if (!p.token_id) continue;
              const settlePrice = priceFor(p.token_id);
              if (settlePrice == null) continue;
              // FRESH DB read + row-id update: never settle from a stale
              // tick-start snapshot (fills/merges may have changed quantities).
              const { data: freshRows } = await sb.from("positions")
                .select("id,quantity,avg_price")
                .eq("wallet_id", p.wallet_id).eq("market_id", p.market_id)
                .eq("token_id", p.token_id).eq("side", "BUY")
                .eq("status", "open").gt("quantity", 0).limit(1);
              const fresh = freshRows?.[0];
              if (!fresh) continue;
              const qty = Number(fresh.quantity);
              const avg = Number(fresh.avg_price);
              const pnl = +((settlePrice - avg) * qty).toFixed(6);
              // 1) Consume the inventory first (verified, by row id).
              const { data: upd, error: uErr } = await sb.from("positions").update({
                quantity: 0, status: "closed", closed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
              }).eq("id", fresh.id).gt("quantity", 0).select("id");
              if (uErr || !upd || upd.length === 0) continue; // concurrent change — retry next window
              // 2) Ledger trade, 3) cash credit.
              const { error: stErr } = await sb.from("trades").insert({
                wallet_id: p.wallet_id, market_id: p.market_id, side: "SELL" as const,
                price: settlePrice, size: qty, pnl, paper: true,
                external_id: `settle-${p.wallet_id}-${p.market_id}-${p.token_id}`,
                token_id: p.token_id, fee_usdc: 0,
              });
              if (stErr) console.error("[paper-tick] settlement trade failed", stErr.message);
              // Fresh-read + CAS cash credit (no stale absolute writes).
              const credit = qty * settlePrice;
              const { data: wRow } = await sb.from("wallets").select("balance_usdc,pnl_24h").eq("id", p.wallet_id).single();
              const freshCash = Number(wRow?.balance_usdc ?? 0);
              const { data: wUpd } = await sb.from("wallets").update({
                balance_usdc: +(freshCash + credit).toFixed(6),
                pnl_24h: +(Number(wRow?.pnl_24h ?? 0) + pnl).toFixed(6),
                updated_at: new Date().toISOString(),
              }).eq("id", p.wallet_id).eq("balance_usdc", wRow?.balance_usdc ?? 0).select("id");
              if (!wUpd || wUpd.length === 0) {
                const { data: w2 } = await sb.from("wallets").select("balance_usdc,pnl_24h").eq("id", p.wallet_id).single();
                await sb.from("wallets").update({
                  balance_usdc: +(Number(w2?.balance_usdc ?? 0) + credit).toFixed(6),
                  pnl_24h: +(Number(w2?.pnl_24h ?? 0) + pnl).toFixed(6),
                  updated_at: new Date().toISOString(),
                }).eq("id", p.wallet_id).eq("balance_usdc", w2?.balance_usdc ?? 0);
              }
              cashByWallet.set(p.wallet_id, freshCash + credit);
              const tracked = positionMap.get(posKey(p.wallet_id, p.market_id, p.token_id));
              if (tracked) tracked.quantity = 0;
              fills++; settledPositions++;
              console.log(`[paper-tick] RESOLVED: ${qty} @ $${settlePrice} (${settlePrice === 1 ? "WIN" : "LOSS"}) pnl ${pnl.toFixed(4)} market=${mk.id.slice(0, 8)}`);
            }
            resolvedMarketIds.add(mk.id);
          }
        }
      } catch (e) {
        console.warn("[paper-tick] resolution check failed", (e as Error)?.message ?? e);
      }
    }

    // T8: each wallet rotates through `topK` markets per tick (tunable per wallet).
    // Rotation seed still varies by wallet+bucket so wallets don't pile on same book.
    const bucket = Math.floor(Date.now() / (15 * 60_000));


    // ── Pre-load open orders for ALL wallets in one query (replaces N per-wallet queries) ──
    const walletIds = wallets.map((w) => w.id);
    const { data: allOpenOrders } = await sb
      .from("orders")
      .select("wallet_id,price,size,id,side,market_id,token_id,created_at")
      .in("wallet_id", walletIds)
      .in("status", ["Open", "PartiallyFilled"]);
    const openOrdersByWallet = new Map<string, NonNullable<typeof allOpenOrders>>();
    for (const wid of walletIds) openOrdersByWallet.set(wid, []);
    for (const o of allOpenOrders ?? []) openOrdersByWallet.get(o.wallet_id)?.push(o);

    // ── Pre-load today's realized PnL per wallet (replaces N×M per-market queries) ──
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const { data: allDayTrades } = await sb
      .from("trades")
      .select("wallet_id,pnl")
      .in("wallet_id", walletIds)
      .eq("paper", true)
      .gte("executed_at", todayStart.toISOString());
    const dailyPnlByWallet = new Map<string, number>();
    for (const t of allDayTrades ?? []) {
      dailyPnlByWallet.set(t.wallet_id, (dailyPnlByWallet.get(t.wallet_id) ?? 0) + Number(t.pnl ?? 0));
    }

    // Pair-scanner telemetry (shown on the dashboard's Simulation Fidelity card
    // so the trader can SEE what's being scanned and why nothing is bought).
    let scanTotal = 0;
    let scanNoBooks = 0;
    let scanHeld = 0;
    let scanBest: { sum: number; name: string } | null = null;

    for (const wallet of wallets) {
      const cfg = settingsByWallet.get(wallet.id);
      if (cfg && cfg.engine_running === false) continue;

      // ── Wallet-scoped state (loaded ONCE, mutated across TOP_K markets) ──
      // Spendable cash comes from the shared cash guard (already reflects Phase B
      // fills this tick), NOT the stale start-of-tick DB snapshot.
      const balance = cashOf(wallet.id);
      const exposureLimit = Number(cfg?.exposure_limit ?? 5000);
      const orderCap = Number(cfg?.order_cap ?? 200);
      // Use pre-loaded batch instead of a per-wallet DB query.
      const openMine = openOrdersByWallet.get(wallet.id) ?? [];
      let openCount = openMine.length;
      let exposureUsed = (openMine ?? [])
        .filter((o) => o.side === "BUY")
        .reduce((s, o) => s + Number(o.price) * Number(o.size), 0);

      const openSellSizeByToken = new Map<string, number>();
      for (const o of openMine ?? []) {
        if (o.side !== "SELL" || !o.token_id) continue;
        openSellSizeByToken.set(o.token_id, (openSellSizeByToken.get(o.token_id) ?? 0) + Number(o.size ?? 0));
      }

      // ── DN pair detection: markets where BOTH YES and NO legs are open ──
      // Paired positions exit as a unit; never one leg without the other.
      const walletPositions = positionsByWallet.get(wallet.id) ?? [];
      const dnPairedMarkets = new Set<string>();
      { // one unified strategy for every paper wallet
        const hasYes = new Set(walletPositions.filter((p) => p.outcome === "YES").map((p) => p.market_id));
        const hasNo = new Set(walletPositions.filter((p) => p.outcome === "NO").map((p) => p.market_id));
        for (const mid of hasYes) if (hasNo.has(mid)) dnPairedMarkets.add(mid);
      }

      // ── Complete-set MERGE (real Polymarket CTF mechanics) ────────────────────
      // Equal YES+NO quantities in one market form complete sets redeemable for
      // exactly $1.00 per pair, independent of price — this is how a real DN
      // book realizes its structural edge. Merge whenever the pair's combined
      // cost ≤ $1 (never realizes a loss); leftover unpaired shares stay for the
      // hedge/exit logic. Recorded as two ledger SELLs at $0.50 so cash, PnL and
      // the audit identities all stay exact.
      { // one unified strategy for every paper wallet
        for (const marketId of [...dnPairedMarkets]) {
          const yesPos = walletPositions.find((p) => p.market_id === marketId && p.outcome === "YES");
          const noPos = walletPositions.find((p) => p.market_id === marketId && p.outcome === "NO");
          if (!yesPos || !noPos) continue;
          // FRESH DB read (never trust tick-start snapshots — Phase B fills may
          // have changed quantities). Row ids let us update precisely even if
          // duplicate rows exist for the same (market, token) key.
          const { data: freshRows } = await sb.from("positions")
            .select("id,token_id,quantity,avg_price")
            .eq("wallet_id", wallet.id).eq("market_id", marketId)
            .eq("side", "BUY").eq("status", "open").gt("quantity", 0)
            .in("token_id", [yesPos.token_id, noPos.token_id]);
          const freshYes = (freshRows ?? []).find((r) => r.token_id === yesPos.token_id);
          const freshNo = (freshRows ?? []).find((r) => r.token_id === noPos.token_id);
          if (!freshYes || !freshNo) continue;
          const yAvg = Number(freshYes.avg_price);
          const nAvg = Number(freshNo.avg_price);
          const yesResting = openSellSizeByToken.get(yesPos.token_id) ?? 0;
          const noResting = openSellSizeByToken.get(noPos.token_id) ?? 0;
          const n = +Math.min(
            Number(freshYes.quantity) - yesResting,
            Number(freshNo.quantity) - noResting,
          ).toFixed(2);
          if (n < 1) continue;
          if (yAvg + nAvg > 1 + 1e-9) continue; // would realize a loss — hold to settlement instead

          // 1) Reduce BOTH legs first (by row id, verified) — money only moves
          //    after the inventory is actually consumed.
          let legsOk = true;
          for (const leg of [
            { row: freshYes, mem: yesPos },
            { row: freshNo, mem: noPos },
          ] as const) {
            const newQty = +(Number(leg.row.quantity) - n).toFixed(4);
            // Compare-and-swap: only reduce if the quantity is STILL what we
            // read — a concurrent consumer (another tab/process) makes this a
            // 0-row update and the merge aborts. Double-merges are impossible.
            const { data: upd, error: uErr } = await sb.from("positions").update({
              quantity: Math.max(newQty, 0),
              status: newQty <= 1e-6 ? "closed" : "open",
              closed_at: newQty <= 1e-6 ? new Date().toISOString() : null,
              updated_at: new Date().toISOString(),
            }).eq("id", leg.row.id).eq("quantity", leg.row.quantity).select("id");
            if (uErr || !upd || upd.length === 0) {
              console.warn("[paper-tick] merge leg CAS conflict — aborting merge", uErr?.message ?? "(concurrent change)");
              legsOk = false;
              break;
            }
            leg.mem.quantity = Math.max(newQty, 0); // keep in-memory state consistent
          }
          if (!legsOk) continue; // audit will flag any partial reduction

          // 2) Ledger trades (two SELLs at $0.50 keep cash/PnL identities exact).
          const pnlYes = +((0.5 - yAvg) * n).toFixed(6);
          const pnlNo = +((0.5 - nAvg) * n).toFixed(6);
          const ts = Date.now();
          const { error: tErr } = await sb.from("trades").insert([
            {
              wallet_id: wallet.id, market_id: marketId, side: "SELL" as const, price: 0.5, size: n,
              pnl: pnlYes, paper: true, external_id: `merge-${wallet.id}-${marketId}-${ts}-yes`,
              token_id: yesPos.token_id, fee_usdc: 0
            },
            {
              wallet_id: wallet.id, market_id: marketId, side: "SELL" as const, price: 0.5, size: n,
              pnl: pnlNo, paper: true, external_id: `merge-${wallet.id}-${marketId}-${ts}-no`,
              token_id: noPos.token_id, fee_usdc: 0
            },
          ]);
          if (tErr) { console.error("[paper-tick] merge trades insert failed", tErr.message); continue; }

          // 3) Credit the $1.00/set redemption — FRESH-READ + CAS on the cash so
          //    a concurrent writer can never be clobbered by a stale value.
          const { data: wRow } = await sb.from("wallets").select("balance_usdc,pnl_24h").eq("id", wallet.id).single();
          const freshCash = Number(wRow?.balance_usdc ?? 0);
          const { data: wUpd } = await sb.from("wallets").update({
            balance_usdc: +(freshCash + n).toFixed(6),
            pnl_24h: +(Number(wRow?.pnl_24h ?? 0) + pnlYes + pnlNo).toFixed(6),
            updated_at: new Date().toISOString(),
          }).eq("id", wallet.id).eq("balance_usdc", wRow?.balance_usdc ?? 0).select("id");
          if (!wUpd || wUpd.length === 0) {
            // CAS conflict — one retry with a re-read; if it fails again the
            // audit's cashΔ will surface it rather than silently corrupting.
            const { data: w2 } = await sb.from("wallets").select("balance_usdc,pnl_24h").eq("id", wallet.id).single();
            await sb.from("wallets").update({
              balance_usdc: +(Number(w2?.balance_usdc ?? 0) + n).toFixed(6),
              pnl_24h: +(Number(w2?.pnl_24h ?? 0) + pnlYes + pnlNo).toFixed(6),
              updated_at: new Date().toISOString(),
            }).eq("id", wallet.id).eq("balance_usdc", w2?.balance_usdc ?? 0);
          }
          cashByWallet.set(wallet.id, freshCash + n);
          fills += 2; pairsClosed++; mergedPairs++;
          console.log(`[paper-tick] MERGE: ${n} sets @ $1.00 → +$${n.toFixed(2)} cash, pnl ${(pnlYes + pnlNo).toFixed(4)} market=${marketId.slice(0, 8)} wallet=${wallet.id.slice(0, 8)}`);
          if (yesPos.quantity <= 1e-6 && noPos.quantity <= 1e-6) dnPairedMarkets.delete(marketId);
        }
      }

      // ── Capital-utilization control ─────────────────────────────────────────
      // Cap how much of the wallet is deployed so it never locks up (avoids the
      // "$9,500 invested / $500 cash" trap). While free cash is below the reserve,
      // the entry loop STOPS opening new pairs — the exit pass keeps closing pairs
      // to free capital, then opening resumes. Result: capital continuously
      // recycles (open → close → open) instead of piling into long-held positions.
      const walletInvested = walletPositions.reduce((a, p) => a + p.quantity * p.avg_price, 0);
      const walletTotalCapital = balance + walletInvested;
      const maxDeployFraction = Math.max(0.1, Math.min(0.95, Number(cfg?.deploy_fraction ?? 0.65)));
      const cashReserve = walletTotalCapital * (1 - maxDeployFraction);

      // ── SIMPLE INSTANT-PAIR ENGINE (delta-neutral) ─────────────────────────────
      // Exactly like the Polymarket trade widget with a Market order: each tick is
      // a price update; the moment YES ask + NO ask ≤ $0.999 on REAL books, BUY
      // BOTH legs instantly at the ask — same amount, same instant. One market is
      // entered ONCE (never re-entered while a position is held). The pair is
      // redeemed at $1.00 by the merge pass → locked profit, never a loss.
      { // one unified strategy for every paper wallet
        const heldMarkets = new Set(walletPositions.filter((p) => p.quantity > 0).map((p) => p.market_id));
        const orderMarkets = new Set((openMine ?? []).map((o) => o.market_id));
        const perSideNotional = Math.min(
          Math.max(20, Math.floor(exposureLimit / 30)),
          Math.min(500, Math.max(20, balance * 0.01)),
        );
        for (const m of markets) {
          if (cashOf(wallet.id) <= cashReserve) break; // utilization gate — recycle first
          if (openCount >= orderCap) break;
          if (resolvedMarketIds.has(m.id)) continue;
          const yesTok = m.clob_token_id_yes;
          const noTok = m.clob_token_id_no;
          if (!yesTok || !noTok) continue;
          scanTotal++;
          if (heldMarkets.has(m.id) || orderMarkets.has(m.id)) { scanHeld++; continue; } // one topic one time
          if (!tradableBook(yesTok) || !tradableBook(noTok)) { scanNoBooks++; continue; } // REAL books only
          const by = bookOf(yesTok);
          const bn = bookOf(noTok);
          if (!by.ok || !bn.ok) { scanNoBooks++; continue; }
          const askY = by.data.bestAsk;
          const askN = bn.data.bestAsk;
          const askSum = askY + askN;
          if (!scanBest || askSum < scanBest.sum) scanBest = { sum: +askSum.toFixed(4), name: (m.name ?? "").slice(0, 40) };
          if (askSum > PAIR_ENTRY_MAX) continue; // must lock profit at the $1.00 merge
          const minSizeM = Number(m.rewards_min_size ?? 5);
          // Thinner-leg rule at the TOP level only: at a bestAsk limit, only the
          // first ask level is fillable — capping there guarantees BOTH legs fill
          // completely in this instant (atomic pair, no resting remainder).
          const qty = Math.min(
            Math.floor(perSideNotional / askSum),
            Math.floor(Math.min(by.data.asks[0]?.size ?? 0, bn.data.asks[0]?.size ?? 0)),
          );
          if (qty < minSizeM) continue;
          const pairCost = qty * askSum;
          if (cashOf(wallet.id) < pairCost) continue;
          if (exposureUsed + pairCost > exposureLimit) continue;
          console.log(`[pair-buy] ${qty} YES @ $${askY} + ${qty} NO @ $${askN} (pair $${askSum.toFixed(3)}, locks +$${((1 - askSum) * qty).toFixed(2)}) — "${(m.name ?? "").slice(0, 44)}"`);
          const ts = Date.now();
          for (const leg of [
            { tok: yesTok, price: askY, book: by.data, outcome: "YES" as const, ext: `paper-mkt-${ts}-${wallet.id.slice(0, 8)}-yes` },
            { tok: noTok, price: askN, book: bn.data, outcome: "NO" as const, ext: `paper-mkt-${ts}-${wallet.id.slice(0, 8)}-no` },
          ]) {
            const { data: ord, error: insErr } = await sb.from("orders").insert({
              wallet_id: wallet.id, market_id: m.id, side: "BUY", price: leg.price, size: qty,
              status: "Open", external_id: leg.ext, paper: true, token_id: leg.tok, outcome: leg.outcome,
            }).select("id").single();
            if (insErr || !ord) { console.error("[pair-buy] order insert failed", insErr?.message); continue; }
            placed++; openCount++;
            const { slices } = simulateFill({ side: "BUY", limitPrice: leg.price, size: qty, book: leg.book });
            let cum = 0;
            for (const s of slices) {
              cum = +(cum + s.size).toFixed(4);
              const ok = await settleSlice(ord.id, leg.ext, "BUY", s.price, s.size, leg.tok, cum, qty, wallet.id, m.id, leg.outcome);
              if (!ok) break;
            }
            exposureUsed += leg.price * qty;
          }
          heldMarkets.add(m.id);
        }
      }

      // ── Airtight hedge: keep EVERY market's YES/NO inventory balanced (delta-
      //    neutral), not just the rotated TOP_K ones. For each imbalanced market,
      //    post a MAKER BUY on the SHORT leg just under its mid so the completed
      //    pair stays < $1 (never locks a loss). It fills over the tick window via
      //    cross/force-fill; combined with paired recycling this drives directional
      //    exposure → 0, so equity stops wobbling with price.
      { // one unified strategy for every paper wallet
        const legByMkt = new Map<string, { yesQty: number; noQty: number; yesAvg: number; noAvg: number }>();
        for (const pos of walletPositions) {
          const g = legByMkt.get(pos.market_id) ?? { yesQty: 0, noQty: 0, yesAvg: 0, noAvg: 0 };
          if (pos.outcome === "NO") { g.noQty += pos.quantity; g.noAvg = pos.avg_price; }
          else { g.yesQty += pos.quantity; g.yesAvg = pos.avg_price; }
          legByMkt.set(pos.market_id, g);
        }
        for (const [marketId, g] of legByMkt) {
          if (openCount >= orderCap) break;
          const reb = DeltaNeutralStrategy.rebalanceTrade(g.yesQty, g.noQty, 1);
          if (!reb) continue;
          const mt = marketTokens.get(marketId);
          const shortTokenId = reb.side === "YES" ? mt?.yes : mt?.no;
          if (!shortTokenId) continue;
          if ((openMine ?? []).some((o) => o.side === "BUY" && o.token_id === shortTokenId)) continue;
          // Realism: hedge only on markets with a REAL live book.
          if (!tradableBook(shortTokenId)) continue;
          const br = bookOf(shortTokenId);
          if (!br.ok) continue;
          const tick = tickOf(shortTokenId);
          const longAvg = reb.side === "YES" ? g.noAvg : g.yesAvg;
          // Maker price just under the short leg's mid → completed pair stays < $1.
          const price = snapToTick(Math.min(br.data.bestBid, br.data.midpoint - tick), tick);
          if (price <= 0 || price >= br.data.bestAsk) continue;
          if (longAvg + price >= 0.995) continue; // never lock a loss
          // Depth cap: a hedge can only be as big as the real liquidity on the
          // short leg — remainder waits for the next tick's book.
          const qty = +Math.min(reb.qty, Math.floor(nearTouchDepth(br.data))).toFixed(2);
          if (qty < 1) continue;
          const notional = price * qty;
          if (cashOf(wallet.id) < notional || exposureUsed + notional > exposureLimit) continue;
          const hedgeExtId = `paper-hedge-${typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.floor(Math.random() * 1e9)}`}`;
          const { data: hedgeOrder, error: hErr } = await sb.from("orders").insert({
            wallet_id: wallet.id, market_id: marketId, side: "BUY",
            price, size: qty, status: "Open", external_id: hedgeExtId, paper: true,
            token_id: shortTokenId, outcome: reb.side,
          }).select("id").single();
          if (hErr || !hedgeOrder) continue;
          placed++; openCount++; exposureUsed += notional;
          // Attempt an immediate fill in case the (real) book already crosses.
          const { slices } = simulateFill({ side: "BUY", limitPrice: price, size: qty, book: br.data });
          let cum = 0;
          for (const s of slices) {
            cum = +(cum + s.size).toFixed(4);
            const ok = await settleSlice(hedgeOrder.id, hedgeExtId, "BUY", s.price, s.size, shortTokenId, cum, qty, wallet.id, marketId, reb.side);
            if (!ok) break;
          }
        }
      }

      // (Directional maker loop removed — ALL paper wallets use the single
      //  instant-pair strategy above. One strategy, buy and sell alike.)
    }

    // ── T2: bulk mark-to-market write for every open position ──
    const marks: Array<{ wallet_id: string; market_id: string; token_id: string; mark: number }> = [];
    for (const p of openPositions ?? []) {
      if (!p.token_id) continue;
      const br = bookOf(p.token_id);
      if (!br.ok) continue;
      marks.push({ wallet_id: p.wallet_id, market_id: p.market_id, token_id: p.token_id, mark: +br.data.midpoint.toFixed(6) });
    }
    if (marks.length > 0) {
      try { await sb.rpc("mark_positions", { _marks: marks, _user_id: userId } as any); }
      catch (e) { console.warn("[paper-tick] mark_positions failed", e); }
    }


    // ── LP reward sweep (EASY/demo mode only) ──────────────────────────────────
    // The reward score is a local MODEL of Polymarket's LP program, not their
    // actual payouts — realism mode never converts it into spendable cash.
    let creditedRewards = 0;
    if (EASY_FILLS) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: credited } = await (sb as any).rpc("credit_unclaimed_rewards", { _user_id: userId });
        creditedRewards = Number(credited ?? 0);
      } catch (e) {
        console.warn("[paper-tick] credit_unclaimed_rewards failed", e);
      }
    }

    // Snapshot for the dashboard "Simulation Fidelity" card.
    lastFidelity = {
      at: Date.now(),
      easyFills: EASY_FILLS,
      booksReal: realBooksOk,
      booksSynthetic: synthBooks,
      midsLive: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
      placed, fills, mergedPairs, settledPositions,
      pairScan: {
        scanned: scanTotal,
        noRealBooks: scanNoBooks,
        held: scanHeld,
        bestSum: scanBest?.sum ?? null,
        bestName: scanBest?.name ?? null,
        entryMax: PAIR_ENTRY_MAX,
      },
    };

    console.log(
      `[paper-tick] user=${userId.slice(0, 8)} DONE mode=${EASY_FILLS ? "EASY" : "REALISM"} placed=${placed} fills=${fills} sellsClosed=${pairsClosed} merged=${mergedPairs} settled=${settledPositions} cancelled=${cancelled} skippedForCash=${skippedForCash}` +
      ` | scan: ${scanTotal} markets, ${scanNoBooks} no-real-books, ${scanHeld} held${scanBest ? `, best pair $${scanBest.sum} "${scanBest.name}"` : ""}`,
    );

    return { ok: true, fills, placed, cancelled, rewards: creditedRewards, ticks: tickCount };
  } finally {
    tickInFlight.delete(userId);
  }
}
const tickInFlight = new Set<string>();

// One-shot forensic audit + auto-repair per server boot. Runs BEFORE any
// trading (called at the top of the tick) so its ledger snapshot never races
// with the tick's own fills/merges/settlements.
async function runBootAudit(sb: SupabaseClient<Database>, userId: string): Promise<void> {
  if (auditLoggedUsers.has(userId)) return;
  auditLoggedUsers.add(userId);
  try {
    const { computeLedgerAudit } = await import("./audit.functions");
    const logAudit = (rows: Awaited<ReturnType<typeof computeLedgerAudit>>) => {
      for (const w of rows) {
        console.log(
          `[ledger-audit] ${w.label}: start=$${w.startingBalance} cash=$${w.actualCash} rewards=$${w.rewardsCredited} | ` +
          `buysΣ=$${w.buyCost} sellsΣ=$${w.sellProceeds} pnlΣ=$${w.tradesPnlSum} accum(pnl_24h)=$${w.pnl24hAccumulator} | ` +
          `expectedCash=$${w.expectedCash} cashΔ=$${w.cashDelta} | openCost=$${w.openCostBasis} ledgerInv=$${w.ledgerImpliedInventory} invΔ=$${w.inventoryDelta} | ` +
          `trades=${w.tradeCount}${w.truncated ? " (TRUNCATED)" : ""} → ${w.verdict}`,
        );
      }
    };
    const audit = await computeLedgerAudit(sb, userId);
    logAudit(audit);

    // READ-ONLY by design: the earlier auto-repair could race with concurrent
    // ticks (rebuild re-inflating rows that a merge was consuming → repeated
    // merges printing cash). Repairs are now MANUAL only — the "Rebuild
    // positions from ledger" button on Diagnostics, or a full paper reset.
    const totalInvDelta = audit.reduce((a, w) => a + w.inventoryDelta, 0);
    const totalCashDelta = audit.reduce((a, w) => a + w.cashDelta, 0);
    if (Math.abs(totalInvDelta) > 50 || Math.abs(totalCashDelta) > 50) {
      console.warn(
        `[ledger-audit] BOOKS OFF: invΔ=$${totalInvDelta.toFixed(2)} cashΔ=$${totalCashDelta.toFixed(2)} — ` +
        `use Diagnostics → "Rebuild positions from ledger", or (recommended) Strategy → "Reset paper to starting balance" for a clean benchmark.`,
      );
    }
  } catch (e) {
    auditLoggedUsers.delete(userId); // retry next tick
    console.warn("[ledger-audit] failed", (e as Error)?.message ?? e);
  }
}
const auditLoggedUsers = new Set<string>();
// Resolution-settlement debounce (per user) + markets known to be resolved
// (skipped by the entry loop so we never quote a finished market).
const lastResolutionCheck = new Map<string, number>();
const resolvedMarketIds = new Set<string>();

// ── Simulation-fidelity snapshot (read by the dashboard card) ──────────────
export type PaperFidelity = {
  at: number;
  easyFills: boolean;       // true = demo mode (forced fills); false = realism
  booksReal: number;        // tokens with a live Polymarket book this tick
  booksSynthetic: number;   // tokens marked from stored midpoints (not tradable in realism)
  midsLive: boolean;        // market midpoints being refreshed (needs service key)
  placed: number;
  fills: number;
  mergedPairs: number;
  settledPositions: number;
  // What the maker scanner saw last tick — answers "why isn't it buying?"
  pairScan?: {
    scanned: number;      // markets evaluated
    noRealBooks: number;  // skipped — no live Polymarket book on both legs
    held: number;         // skipped — already holding/quoting (one topic one time)
    bestSum: number | null;   // cheapest YES+NO set seen (real book bids)
    bestName: string | null;
    entryMax: number;     // quotes only when the set is below this
  };
  // Delta-neutral MAKER telemetry — resting quotes and honest fills last tick.
  maker?: {
    restingOrders: number;   // live resting quotes after the tick
    quotesPosted: number;    // new pair-quotes posted this tick
    makerFills: number;      // resting-order fills reconciled this tick
    cancelled: number;       // resting quotes expired (TTL) this tick
  };
};
let lastFidelity: PaperFidelity | null = null;
// Allow the active simple engine (different module) to publish its fidelity
// snapshot without a circular import — paperTradingTick calls this after the tick.
export function publishSimpleFidelity(f: PaperFidelity): void {
  lastFidelity = f;
}

export const getPaperFidelity = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => ({
    fidelity: lastFidelity,
    easyFills: process.env.SIM_EASY_FILLS === "true",
    midsLive: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
  }));

export const paperTradingTick = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z.object({ ticks: z.number().int().min(1).max(10).default(1) }).parse(data ?? {}),
  )
  .handler(async ({ data, context }) => {
    const ticks = data?.ticks ?? 1;
    const { runSimplePaperTick } = await import("./paper-tick-simple.server");
    let out = {
      ok: true as const, ticks, fills: 0, placed: 0, cancelled: 0, rewards: 0,
      entries: 0, exits: 0, skipped: 0
    };
    for (let i = 0; i < ticks; i++) {
      const r = await runSimplePaperTick(context.supabase, context.userId);
      out.fills += r.fills; out.placed += r.placed; out.cancelled += r.cancelled;
      out.entries += r.entries; out.exits += r.exits; out.skipped += r.skipped;

      // Publish the maker fidelity snapshot for the dashboard card. The active
      // engine is the simple maker tick, so this is the live source of truth.
      publishSimpleFidelity({
        at: Date.now(),
        easyFills: false,
        booksReal: r.booksReal,
        booksSynthetic: r.booksSynthetic,
        midsLive: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
        placed: r.placed,
        fills: r.fills,
        mergedPairs: r.exits,
        settledPositions: r.makerFills,
        pairScan: {
          scanned: r.scanned,
          noRealBooks: r.noRealBooks,
          held: r.held,
          bestSum: r.bestSetPrice,
          bestName: r.bestName,
          entryMax: 1.01,
        },
        maker: {
          restingOrders: r.resting,
          quotesPosted: r.quoted,
          makerFills: r.makerFills,
          cancelled: r.cancelled,
        },
      });
    }
    return out;
  });

// ── Starter paper wallets ────────────────────────────────────────────────────
// Seeded HERE, in TypeScript, rather than by leaning on the `ensure_my_paper_wallets`
// DB function.
//
// Why: older deployments of `seed_paper_wallets` guard with
//     select count(*) from wallets where user_id = _user_id;   -- ALL wallets
//     if w_count > 0 then return; end if;
// That counts LIVE wallets too. So on any account that has ever added a live
// wallet, the wipe would delete every paper wallet and then the reseed would
// silently do NOTHING — leaving the user with zero wallets and a broken app. The
// migration that fixed it (20260712000000) may or may not be applied to a given
// database, and a destructive "start fresh" must not depend on that.
//
// The old seeder also wrote only `balance` and not `balance_usdc` — and the
// engine spends `balance_usdc`. Wallets came back with no tradable cash.
const PAPER_STARTER_WALLETS = [
  { label: "Prime Maker", address: "0x7Aa10000000000000000000000000000000091Bd", balance: 10_000 },
  { label: "Edge Liquidity", address: "0x12F00000000000000000000000000000000044Ac", balance: 10_000 },
  { label: "Hedge Maker", address: "0x9Cd000000000000000000000000000000002Ef0", balance: 10_000 },
] as const;

/** Insert the three starter paper wallets + their DN settings. Service-role, and
 *  deliberately unconditional — the caller decides when to seed. */
async function seedStarterPaperWallets(
  sb: SupabaseClient<Database>,
  userId: string,
): Promise<number> {
  const suffix = userId.replace(/-/g, "").slice(0, 6);

  const { data, error } = await sb
    .from("wallets")
    .insert(
      PAPER_STARTER_WALLETS.map((w) => ({
        user_id: userId,
        label: w.label,
        address: `${w.address}${suffix}`,
        role: "Maker" as const,
        balance: w.balance,
        // The engine spends balance_usdc. Setting only `balance` leaves the
        // wallet visibly funded but unable to trade.
        balance_usdc: w.balance,
        balance_yes: 0,
        balance_no: 0,
        pnl_24h: 0,
        rewards_usdc: 0,
        paper_mode: true,
        api_status: "Healthy" as const,
        status: "active",
      })),
    )
    .select("id");

  if (error) throw new Error(`seed paper wallets: ${error.message}`);
  const ids = (data ?? []).map((r) => r.id);
  if (ids.length === 0) return 0;

  const { error: sErr } = await sb.from("strategy_settings").upsert(
    ids.map((wallet_id) => ({
      wallet_id,
      mode: "delta_neutral" as const,
      engine_running: false, // operator presses Start deliberately
      extreme_odds_override: true,
      exposure_limit: 5000,
      daily_loss_limit: 500,
      order_cap: 200,
      updated_at: new Date().toISOString(),
    })),
    { onConflict: "wallet_id" },
  );
  if (sErr) throw new Error(`seed strategy settings: ${sErr.message}`);

  return ids.length;
}

// Reset paper trading state for the calling user.
export const resetPaperState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const sb = supabaseAdmin;
    const { data: wallets, error: walletErr } = await sb
      .from("wallets")
      .select("id")
      .eq("user_id", context.userId)
      .eq("paper_mode", true);
    if (walletErr) throw new Error(walletErr.message);
    const ids = (wallets ?? []).map((w) => w.id);
    if (ids.length === 0) {
      const seeded = await seedStarterPaperWallets(sb, context.userId);
      return { ok: true, wallets: seeded };
    }

    const deletions = [
      sb.from("trades").delete().in("wallet_id", ids),
      sb.from("orders").delete().in("wallet_id", ids),
      sb.from("positions").delete().in("wallet_id", ids),
      sb.from("rewards").delete().in("wallet_id", ids),
      sb.from("risk_events").delete().in("wallet_id", ids),
      sb.from("wallet_activity").delete().in("wallet_id", ids),
      sb.from("wallet_transactions").delete().in("wallet_id", ids),
      sb.from("wallet_balances").delete().in("wallet_id", ids),
      sb.from("wallet_chain_state").delete().in("wallet_id", ids),
      sb.from("external_fills").delete().in("wallet_id", ids),
      // Queued copy-trade jobs are user-scoped, not wallet-scoped, so they
      // survived every previous reset — and then replayed onto the "clean"
      // wallets the moment the engine started.
      sb.from("copy_queue").delete().eq("user_id", context.userId),
    ];
    const results = await Promise.all(deletions);
    const firstError = results.find((r) => r.error)?.error;
    if (firstError) throw new Error(firstError.message);

    const { error: resetErr } = await sb
      .from("wallets")
      .update({
        balance: 10000,
        balance_usdc: 10000,
        // Outcome-token balances were NOT being cleared, so YES/NO inventory from
        // the previous run survived a "reset" while its positions rows were gone.
        balance_yes: 0,
        balance_no: 0,
        pnl_24h: 0,
        rewards_usdc: 0,
        api_status: "Healthy",
        status: "active",
      })
      .in("id", ids)
      .eq("user_id", context.userId)
      .eq("paper_mode", true);
    if (resetErr) throw new Error(resetErr.message);

    // Clean slate for a shared paper run: engines OFF, all wallets pure DN.
    // Operator must press Start deliberately — no auto-run chaos on reset/signup.
    const { error: settingsErr } = await sb
      .from("strategy_settings")
      .update({
        engine_running: false,
        mode: "delta_neutral",
        extreme_odds_override: true,
        updated_at: new Date().toISOString(),
      })
      .in("wallet_id", ids);
    if (settingsErr) throw new Error(settingsErr.message);

    return { ok: true, wallets: ids.length };
  });

// FULL account wipe: delete every paper-mode row this user owns, plus the
// user-scoped copy-trading tables, then re-seed 3 brand-new starter paper
// wallets. Live wallets and the auth account are untouched.
//
// This previously left the account in a BROKEN state rather than a fresh one:
//
//   1. It reseeded through the `ensure_my_paper_wallets` RPC, whose older guard
//      counts ALL of the user's wallets — live included — and returns early if
//      any exist. So on any account with a live wallet, the wipe deleted every
//      paper wallet and then seeded NOTHING. Zero wallets, not new ones.
//      We now seed directly and VERIFY, so a stale DB function cannot break it.
//
//   2. `copy_queue` and `copy_targets` are keyed by user_id, not wallet_id, so
//      they were never touched. Queued copy jobs outlived the wipe and replayed
//      onto the "fresh" wallets — data the user had explicitly asked to be gone.
export const wipeAndReseedAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    // Service role — client RLS can block deletes.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const sb = supabaseAdmin;

    const { data: wallets, error: wErr } = await sb
      .from("wallets")
      .select("id")
      .eq("user_id", context.userId)
      .eq("paper_mode", true);
    if (wErr) throw new Error(wErr.message);
    const ids = (wallets ?? []).map((w) => w.id);

    if (ids.length > 0) {
      const deletions = [
        sb.from("trades").delete().in("wallet_id", ids),
        sb.from("orders").delete().in("wallet_id", ids),
        sb.from("positions").delete().in("wallet_id", ids),
        sb.from("rewards").delete().in("wallet_id", ids),
        sb.from("risk_events").delete().in("wallet_id", ids),
        sb.from("wallet_activity").delete().in("wallet_id", ids),
        sb.from("wallet_transactions").delete().in("wallet_id", ids),
        sb.from("wallet_balances").delete().in("wallet_id", ids),
        sb.from("wallet_chain_state").delete().in("wallet_id", ids),
        sb.from("external_fills").delete().in("wallet_id", ids),
        sb.from("strategy_settings").delete().in("wallet_id", ids),
      ];
      const results = await Promise.all(deletions);
      const firstError = results.find((r) => r.error)?.error;
      if (firstError) throw new Error(firstError.message);

      const { error: delW } = await sb.from("wallets").delete().in("id", ids);
      if (delW) throw new Error(delW.message);

      // VERIFY the delete actually removed rows before seeding.
      //
      // A DELETE that matches nothing does NOT error — it just reports success
      // having removed zero rows. Under RLS that is exactly what happens when the
      // client is not really service-role, and it is why the old wipe could report
      // "done" while every wallet and balance survived untouched. Seeding on top of
      // that would then collide with the still-present wallets on the
      // (user_id, label) unique index and surface as a confusing "duplicate key"
      // error, instead of naming the real problem.
      const { count: leftover, error: lErr } = await sb
        .from("wallets")
        .select("id", { count: "exact", head: true })
        .eq("user_id", context.userId)
        .eq("paper_mode", true);
      if (lErr) throw new Error(lErr.message);
      if (leftover && leftover > 0) {
        throw new Error(
          `Wipe failed: ${leftover} paper wallet(s) survived the delete. The server's ` +
            `Supabase client is not bypassing RLS — check that SUPABASE_SERVICE_ROLE_KEY ` +
            `is the service-role (secret) key and not the publishable/anon key. ` +
            `Nothing was reseeded, so your data is intact.`,
        );
      }
    }

    // User-scoped tables — no wallet_id, so the deletes above never reached them.
    const userScoped = await Promise.all([
      sb.from("copy_queue").delete().eq("user_id", context.userId),
      sb.from("copy_targets").delete().eq("user_id", context.userId),
    ]);
    const userScopedErr = userScoped.find((r) => r.error)?.error;
    if (userScopedErr) throw new Error(userScopedErr.message);

    // Seed directly, in TS, so a stale `seed_paper_wallets` cannot no-op us into
    // an account with zero wallets.
    const seeded = await seedStarterPaperWallets(sb, context.userId);

    // A "start fresh" that leaves the user with no wallets is a failure, and it
    // must be loud rather than a green toast over a broken account.
    const { count, error: cErr } = await sb
      .from("wallets")
      .select("id", { count: "exact", head: true })
      .eq("user_id", context.userId)
      .eq("paper_mode", true);
    if (cErr) throw new Error(cErr.message);
    if (!count || count === 0) {
      throw new Error(
        "Wipe completed but no paper wallets were created — account would be left empty.",
      );
    }

    return { ok: true, wiped: ids.length, seeded, wallets: count };
  });

function hashId(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
  return h;
}

function normalizeRewardsSpread(raw: number | string | null | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0.02;
  // Polymarket rewards API values often arrive as percentage points: 4.5 = 4.5%.
  // Strategy math uses probability dollars: 0.045.
  if (n > 1) return Math.min(n / 100, 0.10);
  return Math.min(n, 0.10);
}
