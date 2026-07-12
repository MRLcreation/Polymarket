// Forensic ledger audit — reconstructs each paper wallet's cash flow from the
// immutable `trades` ledger and compares it with the wallet's actual state, so
// a broken reconciliation ("started $30k, equity $11.6k, realized +$109") can
// be pinned to a concrete category:
//   • cashDelta ≠ 0       → cash moved OUTSIDE the trade ledger (deployed-RPC
//                            drift, double debits) — DB-side fix.
//   • inventoryDelta ≠ 0  → positions vanished without sells — lifecycle fix.
//   • tradesPnlSum ≪ 0    → the money was genuinely lost by trades; if
//                            pnlAccumDelta ≠ 0 the dashboard's "Realized"
//                            accumulator hid it.
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

const PAGE = 1000;
const MAX_ROWS = 50_000;

export type WalletAudit = {
  walletId: string;
  label: string;
  startingBalance: number;
  actualCash: number;
  rewardsCredited: number;
  pnl24hAccumulator: number;
  tradeCount: number;
  truncated: boolean; // hit MAX_ROWS — deltas are lower bounds
  firstTradeAt: string | null;
  lastTradeAt: string | null;
  buyCost: number;
  sellProceeds: number;
  tradesPnlSum: number;
  openCostBasis: number;
  expectedCash: number;
  cashDelta: number; // actual − expected (≠0 → cash moved outside the ledger)
  // Cost basis that should still be open: Σbuys − Σ(cost of sold shares),
  // where cost-of-sold = proceeds − pnl (pnl = proceeds − avg×size).
  ledgerImpliedInventory: number;
  inventoryDelta: number; // actual open cost − ledger-implied
  pnlAccumDelta: number; // Σ trades.pnl − wallets.pnl_24h
  verdict: string;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

// Shared implementation — callable from the server fn (button) AND from the
// paper tick (one-shot auto-audit on boot so the results land in server logs).
export async function computeLedgerAudit(
  sb: SupabaseClient<Database>,
  userId: string,
): Promise<WalletAudit[]> {
    const { data: wallets, error: wErr } = await sb
      .from("wallets")
      .select("id,label,balance,balance_usdc,rewards_usdc,pnl_24h")
      .eq("user_id", userId)
      .eq("paper_mode", true)
      .order("created_at");
    if (wErr) throw new Error(wErr.message);

    const results: WalletAudit[] = [];
    for (const w of wallets ?? []) {
      let buyCost = 0;
      let sellProceeds = 0;
      let tradesPnlSum = 0;
      let tradeCount = 0;
      let firstTradeAt: string | null = null;
      let lastTradeAt: string | null = null;
      let truncated = false;

      // Page through the full trade ledger for this wallet (oldest first).
      for (let offset = 0; ; offset += PAGE) {
        if (offset >= MAX_ROWS) { truncated = true; break; }
        const { data: page, error } = await sb
          .from("trades")
          .select("side,price,size,fee_usdc,pnl,executed_at")
          .eq("wallet_id", w.id)
          .order("executed_at", { ascending: true })
          .range(offset, offset + PAGE - 1);
        if (error) throw new Error(error.message);
        const rows = page ?? [];
        for (const t of rows) {
          const notional = Number(t.price) * Number(t.size);
          const fee = Number(t.fee_usdc ?? 0);
          if (String(t.side).toUpperCase() === "BUY") buyCost += notional + fee;
          else sellProceeds += notional - fee;
          tradesPnlSum += Number(t.pnl ?? 0);
          tradeCount += 1;
          if (!firstTradeAt) firstTradeAt = t.executed_at;
          lastTradeAt = t.executed_at;
        }
        if (rows.length < PAGE) break;
      }

      const { data: positions } = await sb
        .from("positions")
        .select("quantity,avg_price")
        .eq("wallet_id", w.id)
        .eq("status", "open")
        .gt("quantity", 0);
      const openCostBasis = (positions ?? []).reduce(
        (a, p) => a + Number(p.quantity) * Number(p.avg_price), 0,
      );

      const starting = Number(w.balance ?? 0);
      const actualCash = Number(w.balance_usdc ?? 0);
      const rewardsCredited = Number(w.rewards_usdc ?? 0);
      const pnl24h = Number(w.pnl_24h ?? 0);

      // Cash (balance_usdc) moves only via trade settlement — NOT via rewards.
      // rewards_usdc is a separate bucket (estimated farming credit). Adding it
      // into expectedCash falsely reports "unaccounted" ≈ −rewards.
      const expectedCash = starting - buyCost + sellProceeds;
      const cashDelta = r2(actualCash - expectedCash);
      // Full book: cash + rewards + open inventory cost should track start + pnl
      // (open cost is checked separately via inventoryDelta).

      // Cost basis that should still be open per the ledger:
      // every buy adds cost; every sell removes (proceeds − pnl) of cost basis
      // (since pnl = proceeds − cost_of_sold_shares).
      const ledgerImpliedInventory = r2(buyCost - (sellProceeds - tradesPnlSum));
      const inventoryDelta = r2(openCostBasis - ledgerImpliedInventory);
      const pnlAccumDelta = r2(tradesPnlSum - pnl24h);

      let verdict: string;
      if (Math.abs(cashDelta) > 1) {
        verdict = `CASH LEAK: $${cashDelta.toFixed(2)} moved outside the trade ledger (deployed RPC drift or double debit). DB-side fix needed.`;
      } else if (Math.abs(inventoryDelta) > 1) {
        verdict = `INVENTORY LEAK: open positions differ from ledger by $${inventoryDelta.toFixed(2)} (positions closed/overwritten without sells).`;
      } else if (tradesPnlSum < -1) {
        verdict = `REAL TRADING LOSS: trades genuinely lost $${Math.abs(tradesPnlSum).toFixed(2)}${Math.abs(pnlAccumDelta) > 1 ? ` — the Realized accumulator missed $${pnlAccumDelta.toFixed(2)} of it (old RPC)` : ""}.`;
      } else {
        verdict = "OK — books balance.";
      }

      results.push({
        walletId: w.id,
        label: w.label,
        startingBalance: r2(starting),
        actualCash: r2(actualCash),
        rewardsCredited: r2(rewardsCredited),
        pnl24hAccumulator: r2(pnl24h),
        tradeCount,
        truncated,
        firstTradeAt,
        lastTradeAt,
        buyCost: r2(buyCost),
        sellProceeds: r2(sellProceeds),
        tradesPnlSum: r2(tradesPnlSum),
        openCostBasis: r2(openCostBasis),
        expectedCash: r2(expectedCash),
        cashDelta,
        ledgerImpliedInventory,
        inventoryDelta,
        pnlAccumDelta,
        verdict,
      });
    }

    return results;
}

export const auditPaperLedger = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    // Admin client: rewards_usdc is not granted to authenticated (column-level).
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const results = await computeLedgerAudit(supabaseAdmin, context.userId);
    console.log("[ledger-audit]", JSON.stringify(results, null, 2));
    return { wallets: results };
  });

// Rebuild the positions table from the immutable trades ledger — repairs the
// "vanishing position" bug (the RPC's dead INSERT branch dropped every
// first-time buy, so cash left but no inventory was recorded). For each
// (wallet, market, token): net qty = Σ buys − Σ sells; remaining cost basis =
// Σ buy notional − Σ (sell proceeds − pnl). Idempotent — safe to re-run.
export async function rebuildPositionsFromLedgerImpl(
  sb: SupabaseClient<Database>,
  userId: string,
): Promise<{ created: number; updated: number; restoredCost: number }> {
    const { data: wallets, error: wErr } = await sb
      .from("wallets").select("id,label").eq("user_id", userId).eq("paper_mode", true);
    if (wErr) throw new Error(wErr.message);

    let created = 0;
    let updated = 0;
    let restoredCost = 0;

    for (const w of wallets ?? []) {
      type Agg = {
        buyQty: number; buyNotional: number; sellQty: number;
        sellProceeds: number; pnlSum: number; firstBuyAt: string | null;
      };
      const byKey = new Map<string, Agg>(); // market_id|token_id

      for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
        const { data: page, error } = await sb
          .from("trades")
          .select("market_id,token_id,side,price,size,pnl,executed_at")
          .eq("wallet_id", w.id)
          .not("token_id", "is", null)
          .order("executed_at", { ascending: true })
          .range(offset, offset + PAGE - 1);
        if (error) throw new Error(error.message);
        for (const t of page ?? []) {
          const key = `${t.market_id}|${t.token_id}`;
          const a = byKey.get(key) ?? { buyQty: 0, buyNotional: 0, sellQty: 0, sellProceeds: 0, pnlSum: 0, firstBuyAt: null };
          const notional = Number(t.price) * Number(t.size);
          if (String(t.side).toUpperCase() === "BUY") {
            a.buyQty += Number(t.size); a.buyNotional += notional;
            if (!a.firstBuyAt) a.firstBuyAt = t.executed_at;
          } else {
            a.sellQty += Number(t.size); a.sellProceeds += notional;
          }
          a.pnlSum += Number(t.pnl ?? 0);
          byKey.set(key, a);
        }
        if ((page ?? []).length < PAGE) break;
      }
      if (byKey.size === 0) continue;

      // Outcome mapping (YES/NO) from the market's token ids.
      const marketIds = [...new Set([...byKey.keys()].map((k) => k.split("|")[0]))];
      const { data: mkts } = await sb.from("markets")
        .select("id,clob_token_id_yes,clob_token_id_no").in("id", marketIds);
      const outcomeOf = new Map<string, string>();
      for (const m of mkts ?? []) {
        if (m.clob_token_id_yes) outcomeOf.set(`${m.id}|${m.clob_token_id_yes}`, "YES");
        if (m.clob_token_id_no) outcomeOf.set(`${m.id}|${m.clob_token_id_no}`, "NO");
      }

      // Existing rows (any status) for upsert decisions.
      const { data: existing } = await sb.from("positions")
        .select("id,market_id,token_id,quantity,avg_price,status")
        .eq("wallet_id", w.id).eq("side", "BUY");
      const rowByKey = new Map((existing ?? []).map((p) => [`${p.market_id}|${p.token_id}`, p]));

      for (const [key, a] of byKey) {
        const [marketId, tokenId] = key.split("|");
        const netQty = r2(a.buyQty - a.sellQty);
        const remainingCost = a.buyNotional - (a.sellProceeds - a.pnlSum);
        const avg = netQty > 0.01 ? Math.max(0.0001, Math.min(0.9999, remainingCost / netQty)) : 0;
        const row = rowByKey.get(key);
        if (netQty > 0.01) {
          const patch = {
            quantity: netQty,
            avg_price: +avg.toFixed(4),
            status: "open" as const,
            closed_at: null as string | null,
            outcome: outcomeOf.get(key) ?? null,
          };
          if (row) {
            const drift = Math.abs(Number(row.quantity) - netQty);
            if (drift > 0.01 || row.status !== "open") {
              const { error } = await sb.from("positions").update(patch).eq("id", row.id);
              if (!error) { updated++; restoredCost += remainingCost - Number(row.quantity) * Number(row.avg_price); }
            }
          } else {
            const { error } = await sb.from("positions").insert({
              wallet_id: w.id, market_id: marketId, side: "BUY", token_id: tokenId,
              entry_time: a.firstBuyAt ?? new Date().toISOString(), strategy: "delta_neutral",
              ...patch,
            });
            if (!error) { created++; restoredCost += remainingCost; }
          }
        } else if (row && row.status === "open" && Number(row.quantity) > 0.01) {
          // Ledger says fully sold — close the stale row.
          const { error } = await sb.from("positions")
            .update({ quantity: Math.max(netQty, 0), status: "closed", closed_at: new Date().toISOString() })
            .eq("id", row.id);
          if (!error) updated++;
        }
      }
    }
    const summary = { created, updated, restoredCost: r2(restoredCost) };
    console.log("[ledger-rebuild]", JSON.stringify(summary));
    return summary;
}

export const rebuildPositionsFromLedger = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return rebuildPositionsFromLedgerImpl(supabaseAdmin, context.userId);
  });

// Repair the realized-PnL accumulator from the ledger (safe, idempotent):
// wallets.pnl_24h := Σ trades.pnl. Use after the audit shows pnlAccumDelta ≠ 0.
export const repairPnlAccumulator = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    // Service role: avoid RLS / column-grant surprises on wallet updates
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const sb = supabaseAdmin;
    const { data: wallets, error: wErr } = await sb
      .from("wallets")
      .select("id")
      .eq("user_id", context.userId)
      .eq("paper_mode", true);
    if (wErr) throw new Error(wErr.message);
    let repaired = 0;
    for (const w of wallets ?? []) {
      let pnlSum = 0;
      for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
        const { data: page, error: tErr } = await sb
          .from("trades")
          .select("pnl")
          .eq("wallet_id", w.id)
          .order("executed_at", { ascending: true })
          .range(offset, offset + PAGE - 1);
        if (tErr) throw new Error(tErr.message);
        for (const t of page ?? []) pnlSum += Number(t.pnl ?? 0);
        if ((page ?? []).length < PAGE) break;
      }
      const { error } = await sb
        .from("wallets")
        .update({ pnl_24h: r2(pnlSum) })
        .eq("id", w.id)
        .eq("user_id", context.userId);
      if (!error) repaired += 1;
    }
    return { repaired };
  });
