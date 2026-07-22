// Persistence + sampling for post-fill markouts (I/O layer over markout.ts).
//
// EVERY function here SWALLOWS its errors: this is telemetry, and telemetry must
// never break a trading tick or a fill. If the migration is not yet applied the
// inserts/selects fail and we log-and-continue — the bot keeps trading blind,
// exactly as it does today, and starts recording the moment the table exists.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { MARKOUT_HORIZONS_SEC, dueHorizons, signedMarkout } from "./markout";

type Sb = SupabaseClient<Database>;

// Untyped table handle. `fill_markouts` ships in migration
// 20260722000000_fill_markouts.sql; the generated Database types cannot be
// refreshed until it is applied, so we access it dynamically — the same pattern
// paper-tick-simple.server.ts already uses for the claim_tick_lease RPC.
const table = (sb: Sb) =>
  (sb.from as unknown as (t: string) => any)("fill_markouts");

const H = ["h1", "h2", "h3"] as const;

export type FillMarkoutInput = {
  walletId: string;
  marketId: string;
  tokenId: string;
  outcome: "YES" | "NO";
  side: "BUY" | "SELL";
  paper: boolean;
  fillPrice: number;
  fillSize: number;
  /** The filled token's midpoint at the instant of the fill — the reference. */
  midAtFill: number;
  /** Context for learning WHICH fills are toxic. All optional. */
  spreadAtFill?: number | null;
  sigmaAtFill?: number | null;
  bidAtFill?: number | null;
  askAtFill?: number | null;
  /** Sweep-vs-trend flow features (shadow mode — logged, not yet acted on). */
  flowPersistence?: number | null;
  flowAcceleration?: number | null;
  flowDrift?: number | null;
  adverseTrendScore?: number | null;
};

/** Insert one PENDING markout row at fill time. Fire-and-forget. */
export async function recordFillMarkout(sb: Sb, f: FillMarkoutInput): Promise<void> {
  try {
    if (!(f.midAtFill > 0)) return; // no honest reference mid → nothing to measure
    const { error } = await table(sb).insert({
      wallet_id: f.walletId,
      market_id: f.marketId,
      token_id: f.tokenId,
      outcome: f.outcome,
      side: f.side,
      paper: f.paper,
      fill_price: f.fillPrice,
      fill_size: f.fillSize,
      mid_at_fill: f.midAtFill,
      spread_at_fill: f.spreadAtFill ?? null,
      sigma_at_fill: f.sigmaAtFill ?? null,
      bid_at_fill: f.bidAtFill ?? null,
      ask_at_fill: f.askAtFill ?? null,
      flow_persistence: f.flowPersistence ?? null,
      flow_acceleration: f.flowAcceleration ?? null,
      flow_drift: f.flowDrift ?? null,
      adverse_trend_score: f.adverseTrendScore ?? null,
    });
    if (error) console.warn("[markout] record skipped:", error.message);
  } catch (e) {
    console.warn("[markout] record skipped:", (e as Error).message);
  }
}

/**
 * For every pending fill whose horizons have elapsed, sample the current mid and
 * write the signed markout. Sets `done` once all horizons are recorded. Mids are
 * cached per token so many fills on one market cost one lookup. Never throws.
 */
export async function samplePendingMarkouts(
  sb: Sb,
  getMid: (tokenId: string) => Promise<number | null>,
  nowMs = Date.now(),
): Promise<{ sampled: number; completed: number }> {
  let sampled = 0;
  let completed = 0;
  try {
    // Only rows old enough for the FIRST horizon can possibly need sampling.
    const oldestNeeded = nowMs - MARKOUT_HORIZONS_SEC[0] * 1000;
    const { data, error } = await table(sb)
      .select("*")
      .eq("done", false)
      .lte("fill_ts", new Date(oldestNeeded).toISOString())
      .order("fill_ts", { ascending: true })
      .limit(200);
    if (error || !data) {
      if (error) console.warn("[markout] sample skipped:", error.message);
      return { sampled, completed };
    }

    const midCache = new Map<string, number | null>();
    const midOf = async (t: string): Promise<number | null> => {
      if (!midCache.has(t)) midCache.set(t, await getMid(t));
      return midCache.get(t) ?? null;
    };

    for (const row of data as Array<Record<string, any>>) {
      const ageSec = (nowMs - new Date(row.fill_ts).getTime()) / 1000;
      const already = H.map((h) => row[`markout_${h}`] != null);
      const due = dueHorizons(ageSec, already);
      if (due.length === 0) continue;

      const midNow = await midOf(String(row.token_id));
      if (!(midNow != null && midNow > 0)) continue;

      const side = row.side === "SELL" ? "SELL" : "BUY";
      const patch: Record<string, number | boolean> = {};
      for (const i of due) {
        patch[`mid_${H[i]}`] = midNow;
        patch[`markout_${H[i]}`] = +signedMarkout({
          side,
          midAtFill: Number(row.mid_at_fill),
          midNow,
        }).toFixed(6);
        sampled++;
      }
      // Done when every horizon is either just-sampled or previously sampled.
      const nowDone = H.every((_, i) => due.includes(i) || already[i]);
      if (nowDone) {
        patch.done = true;
        completed++;
      }

      const { error: uErr } = await table(sb).update(patch).eq("id", row.id);
      if (uErr) console.warn("[markout] update skipped:", uErr.message);
    }
  } catch (e) {
    console.warn("[markout] sample skipped:", (e as Error).message);
  }
  return { sampled, completed };
}
