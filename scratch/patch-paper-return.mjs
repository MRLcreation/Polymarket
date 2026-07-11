import { readFileSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const p = join(root, "src/lib/trade.functions.ts");
let t = readFileSync(p, "utf8");
const marker = "    const avgPx = filled > 0 ? +(vwapNotional / filled).toFixed(4) : refPx;";
const idx = t.indexOf(marker);
if (idx < 0) {
  console.error("marker missing");
  process.exit(1);
}
const sliceEnd = t.indexOf("\n    return {\n      ok: true as const,", idx);
if (sliceEnd < 0) {
  console.error("return missing");
  process.exit(1);
}
const afterReturn = t.slice(sliceEnd);
const retClose = afterReturn.indexOf("\n    };") + 6;
const fullOld = t.slice(idx, sliceEnd + retClose);

const neu = `    const avgPx = filled > 0 ? +(vwapNotional / filled).toFixed(4) : refPx;
    const cost = +(avgPx * filled).toFixed(4);

    // Tag trades as paper (legacy RPC may insert paper=false)
    await supabaseAdmin.from("trades").update({ paper: true }).eq("order_id", order.id);

    const { data: walletAfter } = await supabaseAdmin
      .from("wallets")
      .select("balance_usdc,label")
      .eq("id", walletId)
      .single();
    const cashAfter = Number(walletAfter?.balance_usdc ?? wallet.balance_usdc ?? 0);
    const cashBefore = Number(wallet.balance_usdc ?? 0);

    try {
      await context.supabase.from("wallet_activity").insert({
        wallet_id: walletId,
        user_id: context.userId,
        actor_id: context.userId,
        action: data.side === "BUY" ? "trade.buy" : "trade.sell",
        details: {
          venue: fillVenue === "live-book" ? "paper-book" : "paper-sim-mid",
          market_id: data.market_id,
          market: data.market_question ?? null,
          outcome,
          token_id: data.token_id,
          price: avgPx,
          size,
          amount_usdc: data.amount_usdc,
          local_order_id: order.id,
          status: finalStatus,
          filled,
          cash_before: cashBefore,
          cash_after: cashAfter,
        },
      });
    } catch {
      /* activity is non-fatal */
    }

    await logBotActivity(supabaseAdmin, {
      component: "manual-trade",
      message: \`\${data.side} filled \${filled.toFixed(4)} shares of \${outcome} @ $\${avgPx.toFixed(3)} — \${data.market_question ?? data.market_id} (paper \${fillVenue}) · cash $\${cashBefore.toFixed(2)}→$\${cashAfter.toFixed(2)}\`,
      metadata: {
        market_id: data.market_id,
        side: data.side,
        price: avgPx,
        filled,
        wallet_id: walletId,
        cash_before: cashBefore,
        cash_after: cashAfter,
      },
    });

    return {
      ok: true as const,
      order_id: order.id as string,
      local_order_id: order.id as string,
      status: finalStatus,
      side: data.side,
      outcome,
      shares: filled,
      filled,
      price: avgPx,
      cost,
      paper: true as const,
      venue: fillVenue,
      cash_before: cashBefore,
      cash_after: cashAfter,
      wallet_id: walletId,
      wallet_label: String(walletAfter?.label ?? wallet.label ?? "Paper"),
      wallet_address: null as string | null,
    };`;

writeFileSync(p, t.slice(0, idx) + neu + t.slice(idx + fullOld.length));
console.log("ok", fullOld.length, "->", neu.length);
