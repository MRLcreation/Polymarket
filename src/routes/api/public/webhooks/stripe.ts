import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "crypto";

/**
 * Stripe webhook → credits a wallet's pUSD cash ledger exactly once per Stripe
 * event. Idempotency is enforced by `credit_onchain_deposit`'s unique
 * (chain, tx_hash, log_index) constraint, with chain='stripe', tx_hash=event.id,
 * log_index=0. A redelivery of the same event returns 200 with credited:false.
 *
 * Required Stripe Checkout Session metadata:
 *   - wallet_id: uuid of the destination wallet
 *
 * Supported events: checkout.session.completed, payment_intent.succeeded.
 */
export const Route = createFileRoute("/api/public/webhooks/stripe")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = process.env.STRIPE_WEBHOOK_SECRET;
        if (!secret) {
          return new Response("Webhook secret not configured", { status: 500 });
        }

        const sigHeader = request.headers.get("stripe-signature") ?? "";
        const body = await request.text();

        if (!verifyStripeSignature(sigHeader, body, secret)) {
          return new Response("Invalid signature", { status: 401 });
        }

        let event: {
          id: string;
          type: string;
          data: { object: Record<string, unknown> };
        };
        try {
          event = JSON.parse(body);
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }

        if (
          event.type !== "checkout.session.completed" &&
          event.type !== "payment_intent.succeeded"
        ) {
          return Response.json({ ok: true, ignored: event.type });
        }

        const obj = event.data.object as {
          metadata?: Record<string, string>;
          amount_total?: number;
          amount_received?: number;
          currency?: string;
        };
        const walletId = obj.metadata?.wallet_id;
        const amountCents = obj.amount_total ?? obj.amount_received ?? 0;
        const amount = amountCents / 100;

        if (!walletId || !(amount > 0)) {
          return Response.json(
            { ok: false, error: "missing wallet_id or amount" },
            { status: 400 },
          );
        }

        const { supabaseAdmin } = await import(
          "@/integrations/supabase/client.server"
        );
        const { data: txId, error } = await supabaseAdmin.rpc(
          "credit_onchain_deposit",
          {
            _wallet_id: walletId,
            _amount: amount,
            _token: "pUSD",
            _chain: "stripe",
            _tx_hash: event.id,
            _log_index: 0,
          },
        );
        if (error) {
          return Response.json({ ok: false, error: error.message }, { status: 500 });
        }
        return Response.json({ ok: true, credited: !!txId, tx_id: txId ?? null });
      },
    },
  },
});

/** Validate Stripe's `t=...,v1=...` signature header. */
function verifyStripeSignature(header: string, body: string, secret: string): boolean {
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i), p.slice(i + 1)];
    }),
  );
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1) return false;
  // Timestamp freshness: reject events older than 5 minutes to block replay
  // of captured webhook deliveries (matches Stripe SDK behaviour).
  const ts = parseInt(t, 10);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  const a = Buffer.from(v1, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);

}
