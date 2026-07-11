// Resolve a Polymarket Gamma market into our local `markets` row, creating it
// on the fly when sync-markets hasn't picked it up yet. Returns the UUID the
// rest of the app (orders, positions, trades) keys off of.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const ensureMarket = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z.object({
      slug: z.string().min(1),
      name: z.string().optional().default(""),
      condition_id: z.string().min(1),
      clob_token_id_yes: z.string().min(1),
      clob_token_id_no: z.string().min(1),
      neg_risk: z.boolean().optional(),
      yes_price: z.number().min(0).max(1).optional(),
    }).transform((d) => ({ ...d, name: (d.name && d.name.trim()) || d.slug }))
      .parse(data),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const midpoint = Number.isFinite(data.yes_price ?? NaN) ? +Number(data.yes_price).toFixed(4) : 0.5;
    const { data: row, error } = await supabaseAdmin
      .from("markets")
      .upsert(
        {
          slug: data.slug,
          name: data.name.slice(0, 200),
          condition_id: data.condition_id,
          clob_token_id_yes: data.clob_token_id_yes,
          clob_token_id_no: data.clob_token_id_no,
          neg_risk: !!data.neg_risk,
          midpoint,
          spread: 0.01,
          status: "Active" as const,
          strategy: "Delta Neutral" as const,
          last_synced_at: new Date().toISOString(),
        },
        { onConflict: "slug" },
      )
      .select("id")
      .single();
    if (error) throw new Error(`Could not resolve market: ${error.message}`);
    return { market_id: row.id as string };
  });
