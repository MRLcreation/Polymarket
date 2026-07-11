import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "crypto";

function verifySignature(message: string, signature: string | null): boolean {
  const secret = process.env.POLYMARKET_WORKER_SECRET;
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(message).digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const Route = createFileRoute("/api/public/strategy")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const address = url.searchParams.get("address");
        const ts = url.searchParams.get("ts");
        const sig = request.headers.get("x-worker-signature");

        if (!address || !ts) {
          return new Response("Missing address or ts", { status: 400 });
        }
        // Replay protection: ts within 5 min
        const age = Math.abs(Date.now() - Number(ts));
        if (!Number.isFinite(age) || age > 5 * 60 * 1000) {
          return new Response("Stale request", { status: 401 });
        }
        if (!verifySignature(`${address}:${ts}`, sig)) {
          return new Response("Invalid signature", { status: 401 });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data: wallet } = await supabaseAdmin
          .from("wallets")
          .select("id, label, address, role, balance, paper_mode, api_status, strategy_settings(*)")
          .eq("address", address)
          .maybeSingle();

        if (!wallet) {
          return new Response(JSON.stringify({ error: "Wallet not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }

        return new Response(JSON.stringify({ wallet }), {
          status: 200,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      },
    },
  },
});
