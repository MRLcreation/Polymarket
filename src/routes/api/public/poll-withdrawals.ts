import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "crypto";
import { type ChainKey } from "@/lib/chains";

/**
 * Public cron endpoint. Called once a minute. Requires HMAC-SHA256 signature
 * in `x-worker-signature` over the request body. Finds pending withdraw/reward
 * wallet_transactions and checks their on-chain receipt.
 */
function verifySignature(body: string, signature: string | null): boolean {
  const secret = process.env.POLYMARKET_WORKER_SECRET;
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const Route = createFileRoute("/api/public/poll-withdrawals")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = await request.text();
        if (!verifySignature(body, request.headers.get("x-worker-signature"))) {
          return new Response("Invalid signature", { status: 401 });
        }
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { getReceiptStatus } = await import("@/lib/onchain-signer.server");
        const { CHAINS } = await import("@/lib/chains");

        const { data: pending, error } = await supabaseAdmin
          .from("wallet_transactions")
          .select("id, tx_hash, chain, type, created_at")
          .eq("status", "pending")
          .in("type", ["withdraw", "reward"])
          .not("tx_hash", "is", null)
          .limit(200);
        if (error) return Response.json({ ok: false, error: error.message }, { status: 500 });
        if (!pending?.length) return Response.json({ ok: true, checked: 0 });

        let confirmed = 0, failed = 0, stillPending = 0;
        const errs: string[] = [];
        for (const tx of pending) {
          const chain = (tx.chain ?? "polygon") as ChainKey;
          const cfg = CHAINS[chain];
          if (!cfg) continue;
          try {
            const r = await getReceiptStatus({ chain, txHash: tx.tx_hash as `0x${string}` });
            if (r.status === "success" && r.confirmations >= cfg.confirmations) {
              await supabaseAdmin.rpc("confirm_wallet_tx", { _tx_id: tx.id, _tx_hash: tx.tx_hash });
              confirmed++;
            } else if (r.status === "reverted") {
              await supabaseAdmin.rpc("fail_wallet_tx", { _tx_id: tx.id, _reason: "reverted" });
              failed++;
            } else {
              stillPending++;
            }
          } catch (e) {
            errs.push(`${tx.id}: ${(e as Error).message}`);
          }
        }
        return Response.json({ ok: true, checked: pending.length, confirmed, failed, pending: stillPending, errors: errs });
      },
    },
  },
});
