// Worker pulls pending copy-trade orders. HMAC-signed. Atomically claims
// up to `limit` rows by flipping status pending → claimed.
import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "crypto";

function verify(message: string, sig: string | null): boolean {
  const secret = process.env.POLYMARKET_WORKER_SECRET;
  if (!secret || !sig) return false;
  const expected = createHmac("sha256", secret).update(message).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const Route = createFileRoute("/api/public/copy-queue/claim")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const ts = url.searchParams.get("ts") ?? "";
        const worker = url.searchParams.get("worker") ?? "unknown";
        const limitRaw = Number(url.searchParams.get("limit") ?? "10");
        const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? limitRaw : 10, 1), 50);

        if (!verify(`${worker}:${ts}`, request.headers.get("x-worker-signature"))) {
          return new Response("Invalid signature", { status: 401 });
        }
        // Reject stale signatures (>5 min skew).
        if (Math.abs(Date.now() - Number(ts)) > 5 * 60_000) {
          return new Response("Stale timestamp", { status: 401 });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // Pull oldest pending, then claim them with a CAS-style update.
        const { data: pending, error: selErr } = await supabaseAdmin
          .from("copy_queue")
          .select("id")
          .eq("status", "pending")
          .order("created_at", { ascending: true })
          .limit(limit);
        if (selErr) {
          return new Response(JSON.stringify({ error: selErr.message }), { status: 500 });
        }
        const ids = (pending ?? []).map((r) => r.id);
        if (ids.length === 0) {
          return Response.json({ items: [] });
        }

        const nowIso = new Date().toISOString();
        const { data: claimed, error: updErr } = await supabaseAdmin
          .from("copy_queue")
          .update({ status: "claimed", claimed_by: worker, claimed_at: nowIso })
          .in("id", ids)
          .eq("status", "pending")
          .select("*");
        if (updErr) {
          return new Response(JSON.stringify({ error: updErr.message }), { status: 500 });
        }

        return Response.json({ items: claimed ?? [] });
      },
    },
  },
});
