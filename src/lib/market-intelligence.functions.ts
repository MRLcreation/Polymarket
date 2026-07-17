// Market Intelligence — server functions.
//
// Thin transport over the engine's MarketScanner: auth in, analyzed markets
// out. The scanner itself owns caching (per configured interval), so UI
// polling at 5s costs one real scan per interval, not one per client.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { ScanIntervalSec } from "@/engine/market/config";
import type { MarketScanner } from "@/engine/market/scanner";

const scanners = new Map<ScanIntervalSec, MarketScanner>();

async function scannerFor(intervalSec: ScanIntervalSec): Promise<MarketScanner> {
  const hit = scanners.get(intervalSec);
  if (hit) return hit;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { createLiveMarketData, createMarketService } = await import("@/engine/container");
  const { createMarketScanner } = await import("@/engine/market/scanner");
  const data = createLiveMarketData();
  const markets = createMarketService(supabaseAdmin, data);
  const scanner = createMarketScanner({
    loadCandidates: (limit) => markets.loadCandidates(limit),
    data,
    config: { scanIntervalSec: intervalSec },
  });
  scanners.set(intervalSec, scanner);
  return scanner;
}

export const getMarketIntelligence = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        intervalSec: z
          .union([z.literal(5), z.literal(10), z.literal(30), z.literal(60)])
          .default(5),
      })
      .parse(d ?? {}),
  )
  .handler(async ({ data }) => {
    const scanner = await scannerFor(data.intervalSec as ScanIntervalSec);
    return scanner.fresh();
  });

// ── Active Liquidity — where we are ACTUALLY resting, and what it earns ──────
//
// Everything real, nothing estimated twice:
//   • which markets/wallets — from the `orders` table (our real resting orders)
//   • what they earn/day    — the OFFICIAL formula: our orders' Q_min vs the
//                             LIVE competing book, pro-rata of the market's pool
//   • what accrued today    — summed from the real `rewards` ledger rows
//   • delta-neutral check   — resting YES qty vs NO qty, straight from the rows

export type ActiveLiquidityRow = {
  marketId: string;
  marketName: string;
  walletId: string;
  walletLabel: string;
  yesResting: number;
  noResting: number;
  /** Real dollars locked in this market's order book (Σ remaining × price). */
  restingUsd: number;
  /** |YES − NO| resting shares. 0 = perfectly delta-neutral quotes. */
  imbalance: number;
  balanced: boolean;
  poolUsdPerDay: number;
  /** Our pro-rata share of the pool, 0..1, from live books right now. */
  share: number;
  /** Honest $/day these resting orders earn at this instant. */
  estDailyUsd: number;
  /** Under Polymarket's $1/day floor a day pays ZERO. */
  clearsFloor: boolean;
  /** Real accrued $ today from the rewards ledger (UTC day). */
  accruedTodayUsd: number;
  eligible: boolean;
  violations: string[];
};

export type ActiveLiquiditySummary = {
  rows: ActiveLiquidityRow[];
  marketsProviding: number;
  /** Total real dollars currently resting in order books across all markets. */
  totalRestingUsd: number;
  totalEstDailyUsd: number;
  totalAccruedTodayUsd: number;
  allBalanced: boolean;
  atMs: number;
};

export const getActiveLiquidity = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ paper_mode: z.boolean().default(true) }).parse(d ?? {}),
  )
  .handler(async ({ data, context }): Promise<ActiveLiquiditySummary> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { getLiveBook } = await import("@/lib/market-data.server");
    const { adjustedMidpoint, competingQMin, computeQScores, qNormal, MIN_DAILY_PAYOUT_USD } =
      await import("@/lib/reward-engine");

    const { data: wallets } = await supabaseAdmin
      .from("wallets")
      .select("id,label")
      .eq("user_id", context.userId)
      .eq("paper_mode", data.paper_mode);
    const walletIds = (wallets ?? []).map((w) => w.id);
    const labelOf = new Map((wallets ?? []).map((w) => [w.id, w.label]));
    const empty: ActiveLiquiditySummary = {
      rows: [],
      marketsProviding: 0,
      totalRestingUsd: 0,
      totalEstDailyUsd: 0,
      totalAccruedTodayUsd: 0,
      allBalanced: true,
      atMs: Date.now(),
    };
    if (walletIds.length === 0) return empty;

    const { data: orders } = await supabaseAdmin
      .from("orders")
      .select("wallet_id,market_id,outcome,price,size,filled,status")
      .in("wallet_id", walletIds)
      .eq("paper", data.paper_mode)
      .eq("side", "BUY")
      .in("status", ["Open", "PartiallyFilled"]);
    if (!orders || orders.length === 0) return empty;

    type Group = {
      walletId: string;
      marketId: string;
      bidsYes: { price: number; size: number }[];
      bidsNo: { price: number; size: number }[];
    };
    const groups = new Map<string, Group>();
    for (const o of orders) {
      const rem = Number(o.size) - Number(o.filled);
      if (rem < 1e-6) continue;
      const key = `${o.wallet_id}|${o.market_id}`;
      const g =
        groups.get(key) ??
        ({ walletId: o.wallet_id, marketId: o.market_id, bidsYes: [], bidsNo: [] } as Group);
      const leg = { price: Number(o.price), size: rem };
      if ((o.outcome ?? "").toUpperCase() === "NO") g.bidsNo.push(leg);
      else g.bidsYes.push(leg);
      groups.set(key, g);
    }

    const marketIds = [...new Set([...groups.values()].map((g) => g.marketId))];
    const { data: mkts } = await supabaseAdmin
      .from("markets")
      .select(
        "id,name,clob_token_id_yes,clob_token_id_no,rewards_daily_rate,rewards_max_spread,rewards_min_size",
      )
      .in("id", marketIds);
    const mktOf = new Map((mkts ?? []).map((m) => [m.id, m]));

    // Real accruals today, from the ledger the accrual engine writes.
    const dayStart = new Date();
    dayStart.setUTCHours(0, 0, 0, 0);
    const { data: rewardRows } = await supabaseAdmin
      .from("rewards")
      .select("wallet_id,market_id,total")
      .in("wallet_id", walletIds)
      .gte("computed_at", dayStart.toISOString());
    const accrued = new Map<string, number>();
    for (const r of rewardRows ?? []) {
      const k = `${r.wallet_id}|${r.market_id}`;
      accrued.set(k, (accrued.get(k) ?? 0) + Number(r.total ?? 0));
    }

    const rows: ActiveLiquidityRow[] = [];
    for (const g of groups.values()) {
      const m = mktOf.get(g.marketId);
      if (!m?.clob_token_id_yes || !m.clob_token_id_no) continue;
      const [ry, rn] = await Promise.all([
        getLiveBook(m.clob_token_id_yes),
        getLiveBook(m.clob_token_id_no),
      ]);
      const bookY = ry.ok ? ry.data : null;
      const bookN = rn.ok ? rn.data : null;

      const yesResting = +g.bidsYes.reduce((a, l) => a + l.size, 0).toFixed(2);
      const noResting = +g.bidsNo.reduce((a, l) => a + l.size, 0).toFixed(2);
      const restingUsd = +[...g.bidsYes, ...g.bidsNo]
        .reduce((a, l) => a + l.size * l.price, 0)
        .toFixed(2);
      const imbalance = +Math.abs(yesResting - noResting).toFixed(2);
      const pool = Number(m.rewards_daily_rate ?? 0) || 0;

      let share = 0;
      let estDailyUsd = 0;
      let eligible = false;
      let violations: string[] = ["no live book"];
      if (bookY && bookN && pool > 0) {
        const band = Number(m.rewards_max_spread ?? 0) > 0 ? Number(m.rewards_max_spread) : 0.06;
        const minSize = Math.max(5, Number(m.rewards_min_size ?? 0) || 0);
        const mid = adjustedMidpoint(bookY.bids, bookY.asks, minSize) ?? bookY.midpoint;
        const params = { midYes: mid, maxSpread: band, minSize };
        const ours = computeQScores(
          { bidsYes: g.bidsYes, asksYes: [], bidsNo: g.bidsNo, asksNo: [] },
          params,
        );
        const competing = competingQMin(bookY, bookN, params);
        share = qNormal(ours.qMin, competing);
        estDailyUsd = +(pool * share).toFixed(4);
        eligible = ours.eligible;
        violations = ours.violations;
      }

      rows.push({
        marketId: g.marketId,
        marketName: String(m.name ?? "").slice(0, 60),
        walletId: g.walletId,
        walletLabel: labelOf.get(g.walletId) ?? "—",
        yesResting,
        noResting,
        restingUsd,
        imbalance,
        balanced: imbalance < 1e-6,
        poolUsdPerDay: pool,
        share: +share.toFixed(6),
        estDailyUsd,
        clearsFloor: estDailyUsd >= MIN_DAILY_PAYOUT_USD,
        accruedTodayUsd: +(accrued.get(`${g.walletId}|${g.marketId}`) ?? 0).toFixed(6),
        eligible,
        violations,
      });
    }

    rows.sort((a, b) => b.estDailyUsd - a.estDailyUsd);
    return {
      rows,
      marketsProviding: new Set(rows.map((r) => r.marketId)).size,
      totalRestingUsd: +rows.reduce((a, r) => a + r.restingUsd, 0).toFixed(2),
      totalEstDailyUsd: +rows.reduce((a, r) => a + r.estDailyUsd, 0).toFixed(4),
      totalAccruedTodayUsd: +rows.reduce((a, r) => a + r.accruedTodayUsd, 0).toFixed(6),
      allBalanced: rows.every((r) => r.balanced),
      atMs: Date.now(),
    };
  });
