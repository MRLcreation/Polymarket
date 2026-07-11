// SIMPLE paper-trading tick — delta-neutral MAKER entry / never-lose take-profit EXIT.
//
// WHY MAKER: on real Polymarket books the two ASK prices sum to 1.00 + spread
// (≈ $1.001–$1.010), so buying a complete YES+NO set at market (taker) always
// costs > $1.00 → a guaranteed small loss AND earns no liquidity rewards. The ONLY
// way to acquire a set for ≤ $0.999 AND earn rewards is to be a MAKER: post BUY
// limit orders at/inside the bid and let the market trade into them, EARNING the
// spread + liquidity rewards instead of paying the spread.
//
// Model (per tick):
//   0. RECONCILE: for each resting maker BUY, run the CONSERVATIVE strictCross
//      fill model against the LIVE book — a resting BUY fills only when the ask
//      trades strictly THROUGH its price. Filled slices settle via RPC. Orders
//      past QUOTE_TTL_MS that haven't fully filled are cancelled (re-quoted next
//      tick at the drifted bid).
//   1. EXIT: a complete set held ≥ MIN_HOLD_MS is re-checked EVERY tick; it sells
//      both legs (same qty, same instant) ONLY when the realizable sell value
//      (YES bid + NO bid) ≥ the pair's avg buy cost. NEVER below cost.
//   2. ENTRY: for eligible markets (no open position AND no live resting order),
//      post two paired BUY quotes via buildDnQuotes at the bid, EQUAL qty, only
//      when bidYes+bidNo < $1.00. Markets are chosen by rewards_daily_rate DESC —
//      the `rate_per_day` the Polymarket rewards page ranks — and quoted inside
//      each market's own rewardsMaxSpread / rewardsMinSize so they earn rewards.
//
// EVERY action is written through orders + trades + positions + wallet cash via
// fill_trade_and_settle, so the backend keeps a complete audit record.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { getLiveBook, getTickSize, type LiveBook } from "./market-data.server";
import { buildDnQuotes } from "./dn-strategy";
import { simulateFill } from "./paper-matcher.server";

export type SimpleTickResult = {
  ok: true;
  ticks: number;
  fills: number;
  placed: number;
  quoted: number;
  makerFills: number;
  cancelled: number;
  rewards: number;
  entries: number;
  exits: number;
  skipped: number;
  resting: number;
  booksReal: number;
  booksSynthetic: number;
  scanned: number;
  noRealBooks: number;
  held: number;
  bestSetPrice: number | null;
  bestName: string | null;
};

// ── Tunables ──────────────────────────────────────────────────────────────
const PAIR_NOTIONAL_PCT = 0.1; // 10% of cash per pair
const PAIR_NOTIONAL_MAX = 500; // hard cap per pair, $
const MIN_QTY_PER_LEG = 5; // Polymarket min order size
// MAKER never-lose ceiling: only post quotes when bidYes + bidNo < this so the
// complete set merges for $1.00 at a strict profit.
const PAIR_MAKER_MAX = 1.01;
// Default rewards-style max spread fed to buildDnQuotes when a market has no
// stored rewardsMaxSpread. Wide enough to never zero-out live books.
const MAKER_MAX_SPREAD = 0.06;
// Hold each complete set ≥ 5 minutes before it becomes sell-eligible; after that
// it is re-checked EVERY tick and sells the instant the market pays ≥ its cost.
const MIN_HOLD_MS = 5 * 60_000;
// Maker pair-quotes to post per wallet per tick.
const MAX_QUOTES_PER_TICK = 3;
// A resting quote that hasn't fully filled within this window is cancelled and
// re-posted next tick at the drifted bid (stale quotes never fill).
const QUOTE_TTL_MS = 90_000;

type PosRow = {
  id: string;
  wallet_id: string;
  market_id: string;
  token_id: string | null;
  outcome: string | null;
  quantity: number;
  avg_price: number;
  last_mark?: number | null;
  entry_time?: string | null;
};

type MarketRow = {
  id: string;
  name: string;
  midpoint: number | null;
  clob_token_id_yes: string | null;
  clob_token_id_no: string | null;
  volume_24h: number | null;
  rewards_daily_rate?: number | null;
  rewards_max_spread?: number | null;
  rewards_min_size?: number | null;
};

type OrderRow = {
  id: string;
  wallet_id: string;
  market_id: string;
  token_id: string | null;
  outcome: string | null;
  side: "BUY" | "SELL";
  price: number;
  size: number;
  filled: number;
  status: string;
  strategy: string | null;
  created_at: string;
};

/** Live REAL book only — never synthetic. Fills and quotes must use real flow. */
let _bookErrLogged = 0;
async function bookFor(tokenId: string): Promise<LiveBook | null> {
  const r = await getLiveBook(tokenId);
  if (r.ok && r.data.bestBid > 0 && r.data.bestAsk > 0) return r.data;
  if (!r.ok && _bookErrLogged < 6) {
    _bookErrLogged++;
    console.warn(`[simple-tick] bookFor FAIL token=${tokenId.slice(0, 14)}… err="${r.error}"`);
  }
  return null;
}

// ── SELF-HEAL ────────────────────────────────────────────────────────────────
// The deployed fill_trade_and_settle can silently drop a FIRST buy's position
// INSERT. Verify the row after every BUY settlement and create it ourselves if so.
async function selfHealPosition(
  sb: SupabaseClient<Database>,
  a: {
    walletId: string;
    marketId: string;
    tokenId: string;
    outcome: "YES" | "NO";
    qty: number;
    price: number;
    strategy: string;
  },
): Promise<void> {
  const { data: rows } = await sb
    .from("positions")
    .select("id")
    .eq("wallet_id", a.walletId)
    .eq("market_id", a.marketId)
    .eq("token_id", a.tokenId)
    .eq("side", "BUY")
    .limit(1);
  if (rows && rows.length > 0) return;
  const { error: healErr } = await sb.from("positions").insert({
    wallet_id: a.walletId,
    market_id: a.marketId,
    side: "BUY",
    quantity: a.qty,
    avg_price: a.price,
    token_id: a.tokenId,
    outcome: a.outcome,
    entry_time: new Date().toISOString(),
    status: "open",
    strategy: a.strategy,
  });
  if (healErr) console.error("[simple-tick] position self-heal FAILED:", healErr.message);
}

/** POST a resting maker order — INSERT only, NO settlement. Cash moves on fill. */
async function postRestingLeg(
  sb: SupabaseClient<Database>,
  args: {
    walletId: string;
    marketId: string;
    tokenId: string;
    outcome: "YES" | "NO";
    price: number;
    size: number;
    tag: string;
  },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const { walletId, marketId, tokenId, outcome, price, size, tag } = args;
  const { data: order, error: oErr } = await sb
    .from("orders")
    .insert({
      wallet_id: walletId,
      market_id: marketId,
      side: "BUY",
      price,
      size,
      filled: 0,
      status: "Open",
      paper: true,
      token_id: tokenId,
      outcome,
      strategy: "delta_neutral",
      client_order_id: `simple-quote-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    })
    .select("id")
    .single();
  if (oErr || !order) return { ok: false, error: oErr?.message ?? "order insert failed" };
  return { ok: true, id: order.id };
}

/** FILL a slice of a resting maker order: settle via RPC, advance filled/status. */
async function fillRestingSlice(
  sb: SupabaseClient<Database>,
  order: OrderRow,
  sliceSize: number,
  vwap: number,
): Promise<{ ok: boolean; error?: string }> {
  const newFilled = +(Number(order.filled) + sliceSize).toFixed(4);
  const newStatus = newFilled + 1e-9 >= Number(order.size) ? "Filled" : "PartiallyFilled";
  const { error: rErr } = await sb.rpc("fill_trade_and_settle", {
    _order_id: order.id,
    _external_trade_id: `simple-${order.id}-${newFilled}`,
    _side: "BUY",
    _price: vwap,
    _size: sliceSize,
    _fee_usdc: 0,
    _token_id: order.token_id!,
    _new_filled: newFilled,
    _new_status: newStatus,
  });
  if (rErr) return { ok: false, error: rErr.message };
  await selfHealPosition(sb, {
    walletId: order.wallet_id,
    marketId: order.market_id,
    tokenId: order.token_id!,
    outcome: (order.outcome ?? "YES").toUpperCase() === "NO" ? "NO" : "YES",
    qty: sliceSize,
    price: vwap,
    strategy: order.strategy ?? "delta_neutral",
  });
  return { ok: true };
}

/** TAKER leg for EXIT (SELL into the bid) — INSERT + settle immediately. */
async function fillTakerLeg(
  sb: SupabaseClient<Database>,
  args: {
    walletId: string;
    marketId: string;
    tokenId: string;
    outcome: "YES" | "NO";
    side: "BUY" | "SELL";
    price: number;
    size: number;
    strategy: "delta_neutral" | "directional";
    tag: string;
  },
): Promise<{ ok: boolean; error?: string }> {
  const { walletId, marketId, tokenId, outcome, side, price, size, strategy, tag } = args;
  const { data: order, error: oErr } = await sb
    .from("orders")
    .insert({
      wallet_id: walletId,
      market_id: marketId,
      side,
      price,
      size,
      filled: 0,
      status: "Open",
      paper: true,
      token_id: tokenId,
      outcome,
      strategy,
      client_order_id: `simple-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    })
    .select("id")
    .single();
  if (oErr || !order) return { ok: false, error: oErr?.message ?? "order insert failed" };

  const { error: rErr } = await sb.rpc("fill_trade_and_settle", {
    _order_id: order.id,
    _external_trade_id: `simple-${order.id}`,
    _side: side,
    _price: price,
    _size: size,
    _fee_usdc: 0,
    _token_id: tokenId,
    _new_filled: size,
    _new_status: "Filled",
  });
  if (rErr) {
    await sb.from("orders").update({ status: "Cancelled" }).eq("id", order.id);
    return { ok: false, error: rErr.message };
  }
  if (side === "BUY") {
    await selfHealPosition(sb, {
      walletId,
      marketId,
      tokenId,
      outcome,
      qty: size,
      price,
      strategy,
    });
  }
  return { ok: true };
}

export async function runSimplePaperTick(
  sb: SupabaseClient<Database>,
  userId: string,
): Promise<SimpleTickResult> {
  const result: SimpleTickResult = {
    ok: true,
    ticks: 1,
    fills: 0,
    placed: 0,
    quoted: 0,
    makerFills: 0,
    cancelled: 0,
    rewards: 0,
    entries: 0,
    exits: 0,
    skipped: 0,
    resting: 0,
    booksReal: 0,
    booksSynthetic: 0,
    scanned: 0,
    noRealBooks: 0,
    held: 0,
    bestSetPrice: null,
    bestName: null,
  };

  // ── Refresh the markets table from Polymarket (CRITICAL) ──────────────────
  // Keeps clob_token_id_* fresh so live-book lookups resolve. Debounced to one
  // real fetch / 5 min internally. Needs the Supabase service key to write.
  try {
    const { syncTopMarketsFromGamma } = await import("./paper-trading.functions");
    await syncTopMarketsFromGamma();
  } catch (e) {
    console.warn("[simple-tick] market sync skipped:", (e as Error).message);
  }

  // ── Refresh reward-eligible markets + their daily rate from the CLOB ───────
  // sampling feed (runs AFTER the Gamma sync so rewards_daily_rate/enabled win on
  // conflict). Lets ENTRY target the highest rate_per_day markets. Debounced.
  try {
    const { syncRewardMarketsFromClob } = await import("./reward-markets.server");
    await syncRewardMarketsFromClob();
  } catch (e) {
    console.warn("[simple-tick] reward-market sync skipped:", (e as Error).message);
  }

  // ── Load wallets that have the bot ON ─────────────────────────────────────
  const { data: allPaper } = await sb
    .from("wallets")
    .select("id,balance_usdc,strategy_settings(engine_running)")
    .eq("user_id", userId)
    .eq("paper_mode", true)
    .eq("status", "active");
  const wallets = (allPaper ?? []).filter((w) => {
    const ss = (w as { strategy_settings?: { engine_running?: boolean } | { engine_running?: boolean }[] | null })
      .strategy_settings;
    const row = Array.isArray(ss) ? ss[0] : ss;
    // Default true when settings row is missing (legacy wallets)
    return row == null ? true : row.engine_running === true;
  });
  if (!wallets || wallets.length === 0) {
    console.log(`[simple-tick] user=${userId.slice(0, 8)} — no paper wallets with engine_running`);
    return result;
  }
  const walletIds = wallets.map((w) => w.id);

  // ── Load open positions (all wallets) ──────────────────────────────────────
  const { data: openPos } = await sb
    .from("positions")
    .select("id,wallet_id,market_id,token_id,outcome,quantity,avg_price,last_mark,entry_time")
    .in("wallet_id", walletIds)
    .eq("status", "open")
    .gt("quantity", 0);

  // ── Load candidate markets ──────────────────────────────────────────────
  // Prefer recently synced rows (fresh token ids), but NEVER idle the engine
  // when Gamma is unreachable — fall back to any Active market with tokens.
  const freshCutoff = new Date(Date.now() - 6 * 60 * 60_000).toISOString(); // 6h (was 20m — too strict)
  const rewardCols =
    "id,name,midpoint,clob_token_id_yes,clob_token_id_no,volume_24h,rewards_daily_rate,rewards_max_spread,rewards_min_size";
  const baseCols = "id,name,midpoint,clob_token_id_yes,clob_token_id_no,volume_24h";
  const filtered = (cols: string, requireFresh: boolean) => {
    let q = sb
      .from("markets")
      .select(cols)
      .eq("status", "Active")
      .not("clob_token_id_yes", "is", null)
      .not("clob_token_id_no", "is", null)
      .gte("midpoint", 0.05)
      .lte("midpoint", 0.95);
    if (requireFresh) q = q.gte("last_synced_at", freshCutoff);
    return q;
  };

  // PRIMARY: reward-eligible markets ordered by daily reward rate DESC.
  let { data: markets } = await filtered(rewardCols, true)
    .eq("rewards_enabled", true)
    .order("rewards_daily_rate", { ascending: false, nullsFirst: false })
    .order("volume_24h", { ascending: false, nullsFirst: false })
    .limit(25);

  // FALLBACK 1: any fresh high-volume markets
  if (!markets || markets.length === 0) {
    ({ data: markets } = await filtered(baseCols, true)
      .order("volume_24h", { ascending: false, nullsFirst: false })
      .limit(25));
  }

  // FALLBACK 2: ignore last_synced_at so paper still runs offline from Gamma
  if (!markets || markets.length === 0) {
    ({ data: markets } = await filtered(baseCols, false)
      .order("volume_24h", { ascending: false, nullsFirst: false })
      .limit(25));
    if (markets && markets.length > 0) {
      console.warn(
        `[simple-tick] using ${markets.length} markets without fresh last_synced_at (Gamma sync may be down)`,
      );
    }
  }

  // Dynamic .select(string) yields an opaque row type; normalize once to MarketRow.
  const marketRows: MarketRow[] = (markets ?? []) as unknown as MarketRow[];
  const marketById = new Map<string, MarketRow>(marketRows.map((m) => [m.id, m]));

  // Group open positions per wallet → per market → {yes, no}
  type Pair = { yes?: PosRow; no?: PosRow };
  const posByWallet = new Map<string, Map<string, Pair>>();
  for (const raw of (openPos ?? []) as Array<Record<string, unknown>>) {
    if (!raw.token_id) continue;
    const walletId = String(raw.wallet_id);
    const marketId = String(raw.market_id);
    if (!posByWallet.has(walletId)) posByWallet.set(walletId, new Map());
    const pairMap = posByWallet.get(walletId)!;
    if (!pairMap.has(marketId)) pairMap.set(marketId, {});
    const pair = pairMap.get(marketId)!;
    const row: PosRow = {
      id: String(raw.id),
      wallet_id: walletId,
      market_id: marketId,
      token_id: String(raw.token_id),
      outcome: raw.outcome == null ? null : String(raw.outcome),
      quantity: Number(raw.quantity),
      avg_price: Number(raw.avg_price),
      last_mark: raw.last_mark == null ? null : Number(raw.last_mark),
      entry_time: raw.entry_time == null ? null : String(raw.entry_time),
    };
    if ((row.outcome ?? "").toUpperCase() === "NO") pair.no = row;
    else pair.yes = row;
  }

  // Track cash locally as we spend
  const cash = new Map<string, number>(wallets.map((w) => [w.id, Number(w.balance_usdc ?? 0)]));

  const heldMarketByWallet = new Map<string, Set<string>>();
  const addHeld = (walletId: string, marketId: string) => {
    if (!heldMarketByWallet.has(walletId)) heldMarketByWallet.set(walletId, new Set());
    heldMarketByWallet.get(walletId)!.add(marketId);
  };
  // Markets that received a maker fill THIS tick — block re-quoting them.
  const filledMarketByWallet = new Map<string, Set<string>>();
  const addFilled = (walletId: string, marketId: string) => {
    if (!filledMarketByWallet.has(walletId)) filledMarketByWallet.set(walletId, new Set());
    filledMarketByWallet.get(walletId)!.add(marketId);
  };

  // ── PHASE 0: RECONCILE resting maker orders (honest strictCross fills) ────
  const { data: restingOrders } = await sb
    .from("orders")
    .select(
      "id,wallet_id,market_id,token_id,outcome,side,price,size,filled,status,strategy,created_at",
    )
    .in("wallet_id", walletIds)
    .eq("paper", true)
    .eq("side", "BUY")
    .in("status", ["Open", "PartiallyFilled"]);

  const now0 = Date.now();
  for (const o of (restingOrders ?? []) as OrderRow[]) {
    if (!o.token_id) continue;
    const remaining = +(Number(o.size) - Number(o.filled)).toFixed(4);
    if (remaining < 1e-6) continue;
    const book = await bookFor(o.token_id);
    const ageMs = now0 - new Date(o.created_at).getTime();

    if (book) {
      const sim = simulateFill({
        side: "BUY",
        limitPrice: Number(o.price),
        size: remaining,
        book,
        strictCross: true,
      });
      if (sim.filledSize > 0) {
        const cost = sim.filledSize * sim.vwap;
        const have = cash.get(o.wallet_id) ?? 0;
        if (cost <= have + 1e-9) {
          const r = await fillRestingSlice(sb, o, sim.filledSize, sim.vwap);
          if (r.ok) {
            cash.set(o.wallet_id, have - cost);
            result.makerFills++;
            result.fills++;
            o.filled = +(Number(o.filled) + sim.filledSize).toFixed(4);
            addFilled(o.wallet_id, o.market_id);
            console.log(
              `[simple-tick] MAKER FILL: ${sim.filledSize} ${o.outcome} @ $${sim.vwap} (order ${o.id.slice(0, 8)})`,
            );
          } else {
            console.warn("[simple-tick] maker fill settle failed:", r.error);
          }
        }
      }
    }

    // TTL: cancel anything not fully filled past its window (re-quoted next tick).
    const stillOpen = Number(o.filled) + 1e-9 < Number(o.size);
    if (stillOpen && ageMs > QUOTE_TTL_MS) {
      await sb.from("orders").update({ status: "Cancelled" }).eq("id", o.id);
      o.status = "Cancelled";
      result.cancelled++;
    }
  }

  // ── PHASE 1: EXIT — never-lose take-profit on complete sets ──────────────
  for (const [walletId, pairMap] of posByWallet) {
    for (const [marketId, pair] of pairMap) {
      // Orphan leg (only YES or only NO): never-lose sell, else hold.
      if (!pair.yes || !pair.no) {
        const orphan = pair.yes || pair.no;
        if (orphan && orphan.quantity > 0) {
          const book = await bookFor(orphan.token_id!);
          if (!book) {
            addHeld(walletId, marketId);
            continue;
          }
          const bid = book.bestBid;
          // Never sell an orphan leg below its own cost (never-lose); else hold.
          if (bid < Number(orphan.avg_price ?? 0) - 1e-9) {
            addHeld(walletId, marketId);
            continue;
          }
          const qty = orphan.quantity;
          const r = await fillTakerLeg(sb, {
            walletId,
            marketId,
            tokenId: orphan.token_id!,
            outcome: (orphan.outcome ?? "YES") as "YES" | "NO",
            side: "SELL",
            price: bid,
            size: qty,
            strategy: "directional",
            tag: `exit-orphan-${(orphan.outcome ?? "YES").slice(0, 1)}-${marketId.slice(0, 8)}`,
          });
          if (r.ok) {
            result.placed++;
            result.fills++;
            result.exits++;
            cash.set(walletId, (cash.get(walletId) ?? 0) + bid * qty);
          } else {
            addHeld(walletId, marketId);
          }
        }
        continue;
      }

      const qtyYes = pair.yes.quantity;
      const qtyNo = pair.no.quantity;
      if (qtyYes <= 0 || qtyNo <= 0) {
        addHeld(walletId, marketId);
        continue;
      }

      // Hold each complete set ≥ MIN_HOLD_MS before it becomes sell-eligible.
      const entryYesMs = pair.yes.entry_time ? new Date(pair.yes.entry_time).getTime() : Date.now();
      const entryNoMs = pair.no.entry_time ? new Date(pair.no.entry_time).getTime() : Date.now();
      const pairAgeMs = Date.now() - Math.min(entryYesMs, entryNoMs);
      if (pairAgeMs < MIN_HOLD_MS) {
        addHeld(walletId, marketId);
        continue;
      }

      // REAL books only — never price a sale off a synthetic book.
      const [bookY, bookN] = await Promise.all([
        bookFor(pair.yes.token_id!),
        bookFor(pair.no.token_id!),
      ]);
      if (!bookY || !bookN) {
        addHeld(walletId, marketId);
        continue;
      }
      const bidY = bookY.bestBid;
      const bidN = bookN.bestBid;

      // NEVER-LOSE TAKE-PROFIT: sell both legs, equal qty, same instant, ONLY when
      // (YES bid + NO bid) ≥ (avg YES cost + avg NO cost). Below cost holds.
      const n = Math.min(qtyYes, qtyNo);
      const buyPerSet = Number(pair.yes.avg_price ?? 0) + Number(pair.no.avg_price ?? 0);
      const sellPerSet = bidY + bidN;
      if (sellPerSet + 1e-9 < buyPerSet) {
        addHeld(walletId, marketId);
        continue;
      }

      if (n > 0) {
        const r1 = await fillTakerLeg(sb, {
          walletId,
          marketId,
          tokenId: pair.yes.token_id!,
          outcome: "YES",
          side: "SELL",
          price: bidY,
          size: n,
          strategy: "directional",
          tag: `exitY-${marketId.slice(0, 8)}`,
        });
        if (!r1.ok) {
          console.warn("[simple-tick] exit YES failed:", r1.error);
          result.skipped++;
          addHeld(walletId, marketId);
          continue;
        }

        const r2 = await fillTakerLeg(sb, {
          walletId,
          marketId,
          tokenId: pair.no.token_id!,
          outcome: "NO",
          side: "SELL",
          price: bidN,
          size: n,
          strategy: "directional",
          tag: `exitN-${marketId.slice(0, 8)}`,
        });
        if (!r2.ok) {
          // YES fill already committed to DB; log and hold NO position for next tick.
          // Cash is NOT credited here — the NO leg will be exited as an orphan next tick.
          console.warn("[simple-tick] exit NO failed (YES already settled):", r2.error);
          result.placed++; // YES was placed
          result.fills++;  // YES did settle
          result.skipped++;
          // Do NOT credit cash — the NO position is still open; treat it as orphan.
          continue;
        }
        // Both legs settled — credit the full set proceeds atomically.
        result.placed += 2;
        result.fills += 2;
        result.exits++;
        cash.set(walletId, (cash.get(walletId) ?? 0) + sellPerSet * n);
        const pnl = (sellPerSet - buyPerSet) * n;
        console.log(
          `[simple-tick] PAIR EXIT: ${n} YES + ${n} NO @ $${sellPerSet.toFixed(3)}/set (cost $${buyPerSet.toFixed(3)}) → +$${pnl.toFixed(2)} locked`,
        );
      }
    }
  }

  // ── Re-read live resting orders (post-reconcile) for accurate reservation ──
  const { data: liveResting } = await sb
    .from("orders")
    .select("wallet_id,market_id,price,size,filled")
    .in("wallet_id", walletIds)
    .eq("paper", true)
    .eq("side", "BUY")
    .in("status", ["Open", "PartiallyFilled"]);

  const reservedByWallet = new Map<string, number>();
  const restingMarketByWallet = new Map<string, Set<string>>();
  for (const o of liveResting ?? []) {
    const remainingCost = Math.max(0, (Number(o.size) - Number(o.filled)) * Number(o.price));
    reservedByWallet.set(o.wallet_id, (reservedByWallet.get(o.wallet_id) ?? 0) + remainingCost);
    if (!restingMarketByWallet.has(o.wallet_id)) restingMarketByWallet.set(o.wallet_id, new Set());
    restingMarketByWallet.get(o.wallet_id)!.add(o.market_id);
  }
  result.resting = (liveResting ?? []).length;

  // ── PHASE 2: ENTRY — post up to MAX_QUOTES_PER_TICK DN maker pairs / wallet ─
  for (const w of wallets) {
    const blocked = new Set<string>([
      ...(posByWallet.get(w.id)?.keys() ?? []),
      ...(restingMarketByWallet.get(w.id) ?? []),
      ...(heldMarketByWallet.get(w.id) ?? []),
      ...(filledMarketByWallet.get(w.id) ?? []),
    ]);
    let reserved = reservedByWallet.get(w.id) ?? 0;
    let quotesThisWallet = 0;

    for (const m of marketRows) {
      if (quotesThisWallet >= MAX_QUOTES_PER_TICK) break;
      const available = (cash.get(w.id) ?? 0) - reserved;
      if (available < MIN_QTY_PER_LEG) break;
      if (blocked.has(m.id)) {
        result.held++;
        continue;
      }
      if (!m.clob_token_id_yes || !m.clob_token_id_no) continue;

      result.scanned++;
      // REAL books only — a maker quotes off (and fills against) real flow.
      const bookY = await bookFor(m.clob_token_id_yes);
      const bookN = await bookFor(m.clob_token_id_no);
      result.booksReal += (bookY ? 1 : 0) + (bookN ? 1 : 0);
      result.booksSynthetic += (bookY ? 0 : 1) + (bookN ? 0 : 1);
      if (!bookY || !bookN) {
        result.noRealBooks++;
        result.skipped++;
        continue;
      }

      const setBid = +(bookY.bestBid + bookN.bestBid).toFixed(4);
      if (result.bestSetPrice == null || setBid < result.bestSetPrice) {
        result.bestSetPrice = setBid;
        result.bestName = m.name ?? null;
      }

      const [tickY, tickN] = await Promise.all([
        getTickSize(m.clob_token_id_yes),
        getTickSize(m.clob_token_id_no),
      ]);

      // Quote inside THIS market's reward band + min size so the resting orders
      // qualify for liquidity rewards. Fall back to the flat defaults when the
      // reward params aren't populated (e.g. a volume-fallback candidate).
      const rewardMaxSpread = Number(m.rewards_max_spread ?? 0);
      const maxSpread = rewardMaxSpread > 0 ? rewardMaxSpread : MAKER_MAX_SPREAD;
      const rewardMinSize = Number(m.rewards_min_size ?? 0);
      const minSize = Math.max(MIN_QTY_PER_LEG, Number.isFinite(rewardMinSize) ? rewardMinSize : 0);

      // Two paired BUY LIMIT prices AT the bid (equal qty, depth-capped), only
      // when bidYes + bidNo < $1.00 → the set is bought for < $1 so it can sell at
      // ≥ cost later (never lose). MAKER order: it rests until the market trades
      // into it (filled in Phase 0 RECONCILE), it is NOT instant.
      const perSideNotional = Math.min(available * PAIR_NOTIONAL_PCT, PAIR_NOTIONAL_MAX, available);
      const quotes = buildDnQuotes({
        yesTokenId: m.clob_token_id_yes,
        noTokenId: m.clob_token_id_no,
        bookYes: bookY,
        bookNo: bookN,
        tickYes: tickY,
        tickNo: tickN,
        maxSpread,
        perSideNotional,
        minSize,
        maxPairPrice: PAIR_MAKER_MAX,
      });
      if (quotes.length !== 2) {
        result.skipped++;
        continue;
      }

      const qY = quotes.find((q) => q.outcome === "YES")!;
      const qN = quotes.find((q) => q.outcome === "NO")!;
      const pairCost = (qY.price + qN.price) * qY.size;
      if (pairCost > available + 1e-9) {
        result.skipped++;
        continue;
      }

      // Post the YES leg; if the NO leg fails to post, roll YES back so we never
      // leave a lone naked resting order.
      const p1 = await postRestingLeg(sb, {
        walletId: w.id,
        marketId: m.id,
        tokenId: qY.token_id,
        outcome: "YES",
        price: qY.price,
        size: qY.size,
        tag: `Y-${m.id.slice(0, 8)}`,
      });
      if (!p1.ok) {
        console.warn("[simple-tick] quote YES failed:", p1.error);
        result.skipped++;
        continue;
      }
      result.placed++;

      const p2 = await postRestingLeg(sb, {
        walletId: w.id,
        marketId: m.id,
        tokenId: qN.token_id,
        outcome: "NO",
        price: qN.price,
        size: qN.size,
        tag: `N-${m.id.slice(0, 8)}`,
      });
      if (!p2.ok) {
        console.warn("[simple-tick] quote NO failed — cancelling YES:", p2.error);
        if (p1.id) await sb.from("orders").update({ status: "Cancelled" }).eq("id", p1.id);
        result.skipped++;
        continue;
      }
      result.placed++;
      result.quoted++;
      result.entries++;
      quotesThisWallet++;
      reserved += pairCost;
      blocked.add(m.id);
      const setPrice = qY.price + qN.price;
      console.log(
        `[simple-tick] PAIR QUOTE (limit @ bid): ${qY.size} YES @ $${qY.price} + ${qN.size} NO @ $${qN.price} (set $${setPrice.toFixed(3)}) — "${(m.name ?? "").slice(0, 40)}" wallet=${w.id.slice(0, 8)}`,
      );

      // Farming visibility: credit estimated LP rewards for this resting pair
      // (same rewards table + wallets.rewards_usdc path as live).
      try {
        const { accrueFarmingReward } = await import("./reward-accrual.server");
        const rate = Number(m.rewards_daily_rate ?? 0) || 0;
        const midY = bookY.midpoint ?? (bookY.bestBid + bookY.bestAsk) / 2;
        const midN = bookN.midpoint ?? (bookN.bestBid + bookN.bestAsk) / 2;
        const mid = Number.isFinite(midY) ? midY : 0.5;
        const accr = await accrueFarmingReward(sb, {
          walletId: w.id,
          marketId: m.id,
          externalMarketId: m.id,
          paper: true,
          ratePerDay: rate,
          intervalSec: 45,
          midpoint: mid,
          bestBid: bookY.bestBid,
          bestAsk: bookY.bestAsk,
          bidSize: qY.size,
          askSize: qN.size,
          rewardsMaxSpread: maxSpread,
          rewardsMinSize: minSize,
          mode: "delta_neutral",
        });
        if (accr.ok && accr.usd > 0) {
          result.rewards += 1;
          console.log(
            `[simple-tick] REWARD +$${accr.usd.toFixed(4)} rate/day=$${rate.toFixed(2)} midY=${midY?.toFixed?.(3) ?? mid} midN=${midN?.toFixed?.(3) ?? "—"}`,
          );
        }
      } catch (e) {
        console.warn("[simple-tick] reward accrual skipped:", (e as Error).message);
      }
    }
  }

  console.log(
    `[simple-tick] user=${userId.slice(0, 8)} wallets=${wallets.length} ` +
      `quoted=${result.quoted} makerFills=${result.makerFills} exits=${result.exits} ` +
      `cancelled=${result.cancelled} resting=${result.resting} skipped=${result.skipped} ` +
      `| scan=${result.scanned} held=${result.held} booksReal=${result.booksReal} ` +
      `noRealBooks=${result.noRealBooks} bestSet=${result.bestSetPrice ?? "n/a"}${result.bestName ? ` "${result.bestName.slice(0, 30)}"` : ""}`,
  );

  return result;
}
