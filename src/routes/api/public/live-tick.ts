// Server-side LIVE trading tick — keeps real CLOB quoting alive when no
// browser tab is open (mirror of paper-tick for live wallets).
//
// Auth: x-cron-secret header matching process.env.CRON_SECRET
// Also requires: SUPABASE_SERVICE_ROLE_KEY, WALLET_ENCRYPTION_KEY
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

export const Route = createFileRoute("/api/public/live-tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!verifyCronSecret(request.headers.get("x-cron-secret"))) {
          return new Response("Unauthorized", { status: 401 });
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // Optional body: { user_id } scopes the tick (browser/dev tests)
        let onlyUserId: string | null = null;
        try {
          const body = (await request.clone().json()) as { user_id?: string };
          if (body?.user_id && typeof body.user_id === "string") onlyUserId = body.user_id;
        } catch {
          /* no body */
        }

        // Prefer full wallet row (funder_address / signature_type when columns exist).
        // Fallback select without those columns for older schemas.
        let active: any[] | null = null;
        let error: { message: string } | null = null;
        {
          let q = supabaseAdmin
            .from("strategy_settings")
            .select(
              "wallet_id, engine_running, wallets!inner(id,user_id,paper_mode,status,balance_usdc,encrypted_private_key,label,funder_address,signature_type)",
            )
            .eq("engine_running", true)
            .eq("wallets.paper_mode", false)
            .eq("wallets.status", "active")
            .not("wallets.encrypted_private_key", "is", null);
          if (onlyUserId) q = q.eq("wallets.user_id", onlyUserId);
          const res = await q;
          if (res.error && /funder_address|signature_type|column/i.test(res.error.message)) {
            let q2 = supabaseAdmin
              .from("strategy_settings")
              .select(
                "wallet_id, engine_running, wallets!inner(id,user_id,paper_mode,status,balance_usdc,encrypted_private_key,label)",
              )
              .eq("engine_running", true)
              .eq("wallets.paper_mode", false)
              .eq("wallets.status", "active")
              .not("wallets.encrypted_private_key", "is", null);
            if (onlyUserId) q2 = q2.eq("wallets.user_id", onlyUserId);
            const res2 = await q2;
            active = res2.data;
            error = res2.error;
          } else {
            active = res.data;
            error = res.error;
          }
        }

        if (error) {
          console.error("[live-tick-cron] strategy_settings query failed:", error.message);
          return Response.json({ ok: false, error: error.message }, { status: 500 });
        }

        // Do NOT filter on ledger balance — CLOB pUSD is authoritative inside the tick.
        // (Old gate balance_usdc < 1 dropped funded wallets with ~$0.98 CLOB cash.)
        const wallets = (active ?? [])
          .map((row: any) => {
            const w = Array.isArray(row.wallets) ? row.wallets[0] : row.wallets;
            if (!w?.encrypted_private_key) return null;
            return {
              id: w.id as string,
              label: String(w.label ?? "wallet"),
              balance_usdc: w.balance_usdc as number | null,
              encrypted_private_key: w.encrypted_private_key as string,
              funder_address: (w.funder_address as string | null | undefined) ?? null,
              signature_type:
                w.signature_type != null && Number.isFinite(Number(w.signature_type))
                  ? Number(w.signature_type)
                  : null,
              strategy_settings: { engine_running: true as const },
            };
          })
          .filter((w): w is NonNullable<typeof w> => w != null);

        if (wallets.length === 0) {
          return Response.json({
            ok: true,
            eligible: 0,
            placed: 0,
            cancelled: 0,
            halted: 0,
            errors: [],
            message: "no live wallets running",
          });
        }

        const { runLiveTickForWallets } = await import("@/lib/live-trading.functions");
        try {
          const result = await runLiveTickForWallets(wallets, supabaseAdmin);
          return Response.json(result);
        } catch (e: any) {
          console.error("[live-tick-cron] failed:", e?.message ?? e);
          return Response.json({ ok: false, error: e?.message ?? String(e) }, { status: 500 });
        }
      },
    },
  },
});
