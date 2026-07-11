// Scheduled job: reconcile Pending / Open / PartiallyFilled CLOB orders.
// For each open order, use that wallet's live CLOB auth to query status and
// fills, then settle atomically via fill_trade_and_settle.
//
// FIX (BUG-02): The wallets join now includes funder_address + signature_type
// so deposit-wallet accounts (POLY_1271 / signature_type=3) use the correct
// CLOB identity when fetching fills. Without this the reconcile was building
// an EOA client for deposit-wallet orders and silently returning 0 fills.
import { createFileRoute } from "@tanstack/react-router";
import { timingSafeEqual } from "crypto";

function verifyEnvSecret(header: string | null, envName: string): boolean {
  const expected = process.env[envName];
  if (!expected || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const Route = createFileRoute("/api/public/reconcile-orders")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const cronOk = verifyEnvSecret(request.headers.get("x-cron-secret"), "CRON_SECRET");
        if (!cronOk) return new Response("Unauthorized", { status: 401 });

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { createLiveClobClient, reconcileLiveOrder, providerErrorMessage } = await import("@/lib/polymarket-live.server");

        // Active CLOB orders that may still change.
        // Include funder_address + signature_type so deposit-wallet accounts reconcile correctly.
        let openOrders: any[] | null = null;
        let error: { message: string } | null = null;
        {
          const res = await supabaseAdmin
            .from("orders")
            .select("id, wallet_id, market_id, external_id, side, price, size, filled, status, token_id, outcome, paper, wallets!inner(encrypted_private_key, funder_address, signature_type)")
            .eq("paper", false)
            .not("external_id", "is", null)
            .in("status", ["Pending", "Open", "PartiallyFilled"])
            .limit(200);
          if (res.error && /funder_address|signature_type|column/i.test(res.error.message)) {
            // Schema does not have those columns yet — fall back to key-only join
            const fb = await supabaseAdmin
              .from("orders")
              .select("id, wallet_id, market_id, external_id, side, price, size, filled, status, token_id, outcome, paper, wallets!inner(encrypted_private_key)")
              .eq("paper", false)
              .not("external_id", "is", null)
              .in("status", ["Pending", "Open", "PartiallyFilled"])
              .limit(200);
            openOrders = fb.data ?? null;
            error = fb.error;
          } else {
            openOrders = res.data ?? null;
            error = res.error;
          }
        }
        if (error) return Response.json({ ok: false, error: error.message }, { status: 500 });

        if (!openOrders || openOrders.length === 0) {
          return Response.json({ ok: true, checked: 0, settled: 0 });
        }

        let settled = 0;
        const errors: string[] = [];

        for (const o of openOrders) {
          const walletData = (o as any).wallets ?? {};
          const encryptedPrivateKey: string | undefined = walletData.encrypted_private_key;
          const funderAddress: string | null | undefined = walletData.funder_address ?? null;
          const signatureType: number | null | undefined =
            walletData.signature_type != null && Number.isFinite(Number(walletData.signature_type))
              ? Number(walletData.signature_type)
              : null;

          if (!o.external_id || !encryptedPrivateKey) continue;
          try {
            const { client } = await createLiveClobClient(encryptedPrivateKey, {
              funderAddress: funderAddress ?? undefined,
              signatureType: signatureType ?? undefined,
            });
            const result = await reconcileLiveOrder({ supabaseAdmin, client, order: o as any });
            settled += result.settled;
            for (const err of result.errors ?? []) errors.push(`settle ${o.external_id}: ${err}`);
          } catch (e) {
            errors.push(`reconcile ${o.external_id}: ${providerErrorMessage(e)}`);
          }
        }

        return Response.json({ ok: true, checked: openOrders.length, settled, errors: errors.slice(0, 10) });
      },
    },
  },
});
