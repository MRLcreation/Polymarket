import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";

const FillSchema = z.object({
  wallet_address: z.string().min(8).max(128),
  market_id: z.string().min(1).max(128),
  market_question: z.string().min(1).max(500).optional(),
  outcome: z.enum(["YES", "NO"]),
  side: z.enum(["BUY", "SELL"]),
  price: z.number().min(0).max(1),
  size: z.number().positive().max(1_000_000),
  fee: z.number().min(0).max(10_000).optional(),
  tx_hash: z.string().min(8).max(128).optional(),
  filled_at: z.string().datetime().optional(),
});

function verifySignature(body: string, signature: string | null): boolean {
  const secret = process.env.POLYMARKET_WORKER_SECRET;
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const Route = createFileRoute("/api/public/ingest-fill")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = await request.text();
        if (!verifySignature(body, request.headers.get("x-worker-signature"))) {
          return new Response("Invalid signature", { status: 401 });
        }

        let parsed: z.infer<typeof FillSchema>;
        try {
          parsed = FillSchema.parse(JSON.parse(body));
        } catch (e) {
          return new Response(
            JSON.stringify({ error: "Invalid payload", detail: String(e) }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          );
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // Resolve wallet by address
        const { data: wallet } = await supabaseAdmin
          .from("wallets")
          .select("id, user_id")
          .eq("address", parsed.wallet_address)
          .maybeSingle();

        if (!wallet) {
          return new Response(
            JSON.stringify({ error: "Wallet not registered", address: parsed.wallet_address }),
            { status: 404, headers: { "Content-Type": "application/json" } }
          );
        }

        const { error } = await supabaseAdmin.from("external_fills").insert({
          wallet_id: wallet.id,
          user_id: wallet.user_id,
          market_id: parsed.market_id,
          market_question: parsed.market_question ?? null,
          outcome: parsed.outcome,
          side: parsed.side,
          price: parsed.price,
          size: parsed.size,
          fee: parsed.fee ?? 0,
          tx_hash: parsed.tx_hash ?? null,
          filled_at: parsed.filled_at ?? new Date().toISOString(),
        });

        if (error) {
          return new Response(
            JSON.stringify({ error: "Insert failed", detail: error.message }),
            { status: 500, headers: { "Content-Type": "application/json" } }
          );
        }

        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  },
});
