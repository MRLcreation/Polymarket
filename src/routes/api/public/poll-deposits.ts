import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "crypto";

/**
 * Public cron endpoint. Called once a minute by pg_cron. Requires a valid
 * HMAC-SHA256 signature in `x-worker-signature` over the (possibly empty)
 * request body, OR the server-only x-cron-secret header.
 *
 * Iterates every EVM wallet and credits any new on-chain stablecoin transfers
 * received at the wallet address. Idempotent via
 * `wallet_tx_deposit_unique_per_tx` and the chain-state cursor.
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

function verifyEnvSecret(header: string | null, envName: string): boolean {
  const expected = process.env[envName];
  if (!expected || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const Route = createFileRoute("/api/public/poll-deposits")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = await request.text();
        const sigOk = verifySignature(body, request.headers.get("x-worker-signature"));
        const cronOk = verifyEnvSecret(request.headers.get("x-cron-secret"), "CRON_SECRET");
        if (!sigOk && !cronOk) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { CHAIN_LIST } = await import("@/lib/chains");
        const { getLatestBlock, getIncomingStableTransfers } = await import(
          "@/lib/deposit-poller.server"
        );
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        const { data: wallets } = await supabaseAdmin
          .from("wallets")
          .select("id,address,paper_mode");

        const evm = (wallets ?? []).filter(
          (w) => !w.paper_mode && w.address?.startsWith("0x"),
        );
        const LOOKBACK = 5000;

        let scanned = 0;
        let credited = 0;

        for (const cfg of CHAIN_LIST) {
          let latest: number;
          try {
            latest = await getLatestBlock(cfg);
          } catch {
            continue;
          }
          const safeHead = Math.max(0, latest - cfg.confirmations);

          for (const w of evm) {
            const { data: stateRow } = await supabaseAdmin
              .from("wallet_chain_state")
              .select("last_block")
              .eq("wallet_id", w.id)
              .eq("chain", cfg.key)
              .maybeSingle();

            const fromBlock = stateRow?.last_block
              ? Number(stateRow.last_block) + 1
              : Math.max(0, safeHead - LOOKBACK);
            if (fromBlock > safeHead) continue;

            let cursor = fromBlock;
            let highest = stateRow?.last_block ? Number(stateRow.last_block) : fromBlock - 1;

            while (cursor <= safeHead) {
              const to = Math.min(cursor + cfg.maxBlockRange - 1, safeHead);
              let transfers;
              try {
                transfers = await getIncomingStableTransfers(cfg.key, w.address!, cursor, to);
              } catch {
                break;
              }
              scanned += transfers.length;
              for (const t of transfers) {
                const sym = String(t.token || "").toUpperCase().replace(/\./g, "");
                // Only cash-like stables credit the ledger (pUSD is Polymarket CLOB V2 collateral)
                if (sym !== "PUSD" && sym !== "USDC" && sym !== "USDCE") continue;
                const token = sym === "PUSD" ? "pUSD" : "USDC";
                let { data: txId } = await supabaseAdmin.rpc("credit_onchain_deposit", {
                  _wallet_id: w.id,
                  _amount: Number(t.amount),
                  _token: token,
                  _chain: cfg.key,
                  _tx_hash: t.txHash,
                  _log_index: t.logIndex,
                });
                // Legacy DBs that only credit token=USDC
                if (!txId && token === "pUSD") {
                  const retry = await supabaseAdmin.rpc("credit_onchain_deposit", {
                    _wallet_id: w.id,
                    _amount: Number(t.amount),
                    _token: "USDC",
                    _chain: cfg.key,
                    _tx_hash: t.txHash,
                    _log_index: t.logIndex,
                  });
                  txId = retry.data;
                }
                if (txId) credited += 1;
              }
              highest = to;
              cursor = to + 1;
            }

            await supabaseAdmin
              .from("wallet_chain_state")
              .upsert({
                wallet_id: w.id,
                chain: cfg.key,
                last_block: highest,
                updated_at: new Date().toISOString(),
              });
          }
        }

        return Response.json({ ok: true, scanned, credited });
      },
    },
  },
});
