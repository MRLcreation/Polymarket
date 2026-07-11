import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";

const HeartbeatSchema = z.object({
  wallet_address: z.string().min(8).max(128),
  version: z.string().min(1).max(64).optional(),
  host: z.string().min(1).max(128).optional(),
  orders_placed_1h: z.number().int().min(0).max(1_000_000).optional(),
  fills_1h: z.number().int().min(0).max(1_000_000).optional(),
  errors_1h: z.number().int().min(0).max(1_000_000).optional(),
  notes: z.string().max(500).optional(),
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

export const Route = createFileRoute("/api/public/heartbeat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = await request.text();
        if (!verifySignature(body, request.headers.get("x-worker-signature"))) {
          return new Response("Invalid signature", { status: 401 });
        }

        let parsed: z.infer<typeof HeartbeatSchema>;
        try {
          parsed = HeartbeatSchema.parse(JSON.parse(body));
        } catch (e) {
          return new Response(
            JSON.stringify({ error: "Invalid payload", detail: String(e) }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          );
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        const { data: wallet } = await supabaseAdmin
          .from("wallets")
          .select("id, user_id")
          .eq("address", parsed.wallet_address)
          .maybeSingle();

        if (!wallet) {
          return new Response(
            JSON.stringify({ error: "Wallet not registered" }),
            { status: 404, headers: { "Content-Type": "application/json" } }
          );
        }

        const { error } = await supabaseAdmin
          .from("worker_heartbeats")
          .upsert({
            wallet_id: wallet.id,
            user_id: wallet.user_id,
            last_seen: new Date().toISOString(),
            version: parsed.version ?? null,
            host: parsed.host ?? null,
            orders_placed_1h: parsed.orders_placed_1h ?? 0,
            fills_1h: parsed.fills_1h ?? 0,
            errors_1h: parsed.errors_1h ?? 0,
            notes: parsed.notes ?? null,
          }, { onConflict: "wallet_id" });

        if (error) {
          return new Response(
            JSON.stringify({ error: "Upsert failed", detail: error.message }),
            { status: 500, headers: { "Content-Type": "application/json" } }
          );
        }

        return new Response(JSON.stringify({ ok: true, ts: Date.now() }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  },
});
