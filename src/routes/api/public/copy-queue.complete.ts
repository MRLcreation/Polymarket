// Worker reports completion (or failure) for a previously-claimed queue item.
import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";

const CompleteSchema = z.object({
  id: z.string().uuid(),
  worker: z.string().min(1).max(120),
  status: z.enum(["done", "failed"]),
  error: z.string().max(1000).optional(),
  payload: z.record(z.unknown()).optional(),
});

function verify(message: string, sig: string | null): boolean {
  const secret = process.env.POLYMARKET_WORKER_SECRET;
  if (!secret || !sig) return false;
  const expected = createHmac("sha256", secret).update(message).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const Route = createFileRoute("/api/public/copy-queue/complete")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = await request.text();
        if (!verify(body, request.headers.get("x-worker-signature"))) {
          return new Response("Invalid signature", { status: 401 });
        }
        let parsed: z.infer<typeof CompleteSchema>;
        try { parsed = CompleteSchema.parse(JSON.parse(body)); }
        catch (e) { return new Response(JSON.stringify({ error: String(e) }), { status: 400 }); }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { error } = await supabaseAdmin
          .from("copy_queue")
          .update({
            status: parsed.status,
            completed_at: new Date().toISOString(),
            error: parsed.error ?? null,
            payload: (parsed.payload ?? null) as never,
          })
          .eq("id", parsed.id)
          .eq("claimed_by", parsed.worker);
        if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });

        return Response.json({ ok: true });
      },
    },
  },
});
