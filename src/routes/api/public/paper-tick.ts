// Server-side paper trading tick endpoint — called by the Supabase Edge Function
// on a cron schedule so the engine keeps running even when no browser is open.
//
// Authentication: x-cron-secret header (same pattern as sync-markets.ts).
// Environment variable required: CRON_SECRET
import { createFileRoute } from "@tanstack/react-router";
import { timingSafeEqual } from "crypto";

function verifyCronSecret(header: string | null): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const Route = createFileRoute("/api/public/paper-tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!verifyCronSecret(request.headers.get("x-cron-secret"))) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { runSimplePaperTick } = await import("@/lib/paper-tick-simple.server");

        // Find all users who have at least one paper wallet with engine_running = true.
        const { data: active, error } = await supabaseAdmin
          .from("strategy_settings")
          .select("wallet_id, wallets!inner(user_id, paper_mode, status)")
          .eq("engine_running", true)
          .eq("wallets.paper_mode", true)
          .eq("wallets.status", "active");

        if (error) {
          console.error("[paper-tick-cron] strategy_settings query failed:", error.message);
          return Response.json({ ok: false, error: error.message }, { status: 500 });
        }

        if (!active || active.length === 0) {
          return Response.json({ ok: true, ticked: 0, fills: 0, placed: 0 });
        }

        // Deduplicate by user_id — one tick per user per cron invocation.
        const seen = new Set<string>();
        const userIds: string[] = [];
        for (const row of active) {
          const uid = (row.wallets as { user_id: string } | null)?.user_id;
          if (uid && !seen.has(uid)) { seen.add(uid); userIds.push(uid); }
        }

        // Run all users' ticks concurrently — each user's data is isolated.
        const results = await Promise.allSettled(
          userIds.map((uid) => runSimplePaperTick(supabaseAdmin, uid)),
        );

        const ticked = results.filter((r) => r.status === "fulfilled").length;
        const totals = results
          .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof runSimplePaperTick>>> =>
            r.status === "fulfilled")
          .reduce(
            (acc, r) => ({
              fills: acc.fills + r.value.fills,
              placed: acc.placed + r.value.placed,
              entries: acc.entries + r.value.entries,
              exits: acc.exits + r.value.exits,
            }),
            { fills: 0, placed: 0, entries: 0, exits: 0 },
          );
        const errors = results
          .filter((r): r is PromiseRejectedResult => r.status === "rejected")
          .map((r) => String((r.reason as Error)?.message ?? r.reason));

        console.log(`[paper-tick-cron] users=${ticked} entries=${totals.entries} exits=${totals.exits} fills=${totals.fills}`);
        return Response.json({ ok: true, ticked, ...totals, ...(errors.length ? { errors } : {}) });
      },
    },
  },
});
