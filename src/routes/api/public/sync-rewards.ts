// Public endpoint to manually refresh the reward-market cache from the CLOB
// sampling-markets feed. Idempotent, non-destructive (upsert on markets.slug),
// and pulls fully public data — safe to expose. Debounced internally to one
// real fetch per 5 minutes by syncRewardMarketsFromClob().
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/sync-rewards")({
  server: {
    handlers: {
      GET: async () => {
        const { syncRewardMarketsFromClob } = await import(
          "@/lib/reward-markets.server"
        );
        await syncRewardMarketsFromClob();
        const { supabaseAdmin } = await import(
          "@/integrations/supabase/client.server"
        );
        const { data, error } = await supabaseAdmin
          .from("markets")
          .select("name, rewards_daily_rate")
          .eq("rewards_enabled", true)
          .order("rewards_daily_rate", { ascending: false })
          .limit(10);
        return Response.json({
          ok: !error,
          error: error?.message ?? null,
          top: data ?? [],
        });
      },
    },
  },
});
