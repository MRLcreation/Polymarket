// Market diagnostics — live CLOB preflight metadata + local public.markets row.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Json } from "@/integrations/supabase/types";

const CLOB_HOST = "https://clob.polymarket.com";
const CLOB_TIMEOUT_MS = 12_000;

export type MarketDiagnostics = {
  condition_id: string;
  fee_rate_bps: number | null;
  minimum_tick_size: number | null;
  minimum_order_size: number | null;
  active: boolean | null;
  accepting_orders: boolean | null;
  neg_risk: boolean | null;
  // JSON-safe (not Record<string, unknown>) — unknown fails TanStack's server-fn
  // serializability check and collapses the fn's return type to {} for callers.
  clob: Record<string, Json> | null;
  clob_error: string | null;
  /** True when CLOB says active + accepting and no fetch error */
  tradable: boolean;
  local: {
    id: string;
    slug: string | null;
    name: string | null;
    status: string | null;
    spread: number | null;
    midpoint: number | null;
    last_synced_at: string | null;
    condition_id: string | null;
    neg_risk: boolean | null;
    clob_token_id_yes: string | null;
    clob_token_id_no: string | null;
  } | null;
};

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const bool = (v: unknown): boolean | null => {
  if (typeof v === "boolean") return v;
  if (v === "true" || v === 1 || v === "1") return true;
  if (v === "false" || v === 0 || v === "0") return false;
  return null;
};

function normalizeConditionId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  if (!t) return null;
  // Accept 0x… condition ids; strip accidental whitespace/newlines
  return t;
}

export const getMarketDiagnostics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({
        condition_id: z.string().min(1).optional(),
        market_id: z.string().uuid().optional(),
        slug: z.string().min(1).optional(),
      })
      .refine((d) => !!(d.condition_id?.trim() || d.market_id || d.slug?.trim()), {
        message: "Provide condition_id, market_id, or slug",
      })
      .parse(data),
  )
  .handler(async ({ data, context }): Promise<MarketDiagnostics> => {
    let local: MarketDiagnostics["local"] = null;
    let conditionId = normalizeConditionId(data.condition_id);

    // ALWAYS resolve local row when we have any key (bug fix: condition_id-only
    // previously skipped the local lookup entirely).
    const selectCols =
      "id, slug, name, status, spread, midpoint, condition_id, neg_risk, last_synced_at, clob_token_id_yes, clob_token_id_no";

    try {
      let row: Record<string, unknown> | null = null;

      if (data.market_id) {
        const { data: r, error } = await context.supabase
          .from("markets")
          .select(selectCols)
          .eq("id", data.market_id)
          .maybeSingle();
        if (error) throw new Error(`Local market lookup failed: ${error.message}`);
        row = r as Record<string, unknown> | null;
      } else if (data.slug?.trim()) {
        const slug = data.slug.trim();
        const { data: r, error } = await context.supabase
          .from("markets")
          .select(selectCols)
          .eq("slug", slug)
          .maybeSingle();
        if (error) throw new Error(`Local market lookup failed: ${error.message}`);
        row = r as Record<string, unknown> | null;
        // Fallback: case-insensitive / partial only if exact miss
        if (!row) {
          const { data: soft } = await context.supabase
            .from("markets")
            .select(selectCols)
            .ilike("slug", slug)
            .limit(1)
            .maybeSingle();
          row = soft as Record<string, unknown> | null;
        }
      } else if (conditionId) {
        const { data: r, error } = await context.supabase
          .from("markets")
          .select(selectCols)
          .eq("condition_id", conditionId)
          .maybeSingle();
        if (error) throw new Error(`Local market lookup failed: ${error.message}`);
        row = r as Record<string, unknown> | null;
      }

      if (row) {
        const rowCid = normalizeConditionId(
          typeof row.condition_id === "string" ? row.condition_id : null,
        );
        // Prefer explicit request condition_id; else take from local row
        conditionId = conditionId ?? rowCid;
        local = {
          id: String(row.id),
          slug: (row.slug as string) ?? null,
          name: (row.name as string) ?? null,
          status: (row.status as string) ?? null,
          spread: num(row.spread),
          midpoint: num(row.midpoint),
          last_synced_at: (row.last_synced_at as string) ?? null,
          condition_id: rowCid,
          neg_risk: bool(row.neg_risk),
          clob_token_id_yes: (row.clob_token_id_yes as string) ?? null,
          clob_token_id_no: (row.clob_token_id_no as string) ?? null,
        };
      }
    } catch (e) {
      // Surface DB errors as clob_error-compatible message only if we have nothing else
      const msg = e instanceof Error ? e.message : String(e);
      if (!conditionId) {
        return {
          condition_id: "",
          fee_rate_bps: null,
          minimum_tick_size: null,
          minimum_order_size: null,
          active: null,
          accepting_orders: null,
          neg_risk: null,
          clob: null,
          clob_error: msg,
          tradable: false,
          local: null,
        };
      }
      // keep going — still try CLOB
      console.warn("[diagnostics] local lookup:", msg);
    }

    let clob: Record<string, Json> | null = null;
    let clob_error: string | null = null;

    if (conditionId) {
      try {
        const r = await fetch(`${CLOB_HOST}/markets/${encodeURIComponent(conditionId)}`, {
          headers: {
            accept: "application/json",
            "user-agent": "polyboot-diagnostics/1.0",
          },
          signal: AbortSignal.timeout(CLOB_TIMEOUT_MS),
        });
        if (r.ok) {
          const body = (await r.json()) as unknown;
          // Some endpoints wrap; prefer object with condition_id / tokens
          if (body && typeof body === "object" && !Array.isArray(body)) {
            clob = body as Record<string, Json>;
          } else if (Array.isArray(body) && body[0] && typeof body[0] === "object") {
            clob = body[0] as Record<string, Json>;
          } else {
            clob_error = "Unexpected CLOB response shape";
          }
        } else {
          const text = await r.text().catch(() => "");
          clob_error = `CLOB ${r.status}${text ? `: ${text.slice(0, 120)}` : ""}`;
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : "CLOB fetch failed";
        clob_error = /aborted|timeout/i.test(msg) ? `CLOB timeout (${CLOB_TIMEOUT_MS}ms)` : msg;
      }
    } else {
      clob_error =
        "No condition_id available — provide a condition id, or a slug/market already synced to public.markets";
    }

    // Maker fee preferred (GTC limit = maker); fall through legacy field names
    const feeRate =
      num(clob?.maker_base_fee) ?? num(clob?.fee_rate_bps) ?? num(clob?.taker_base_fee);

    const active = bool(clob?.active);
    const accepting = bool(clob?.accepting_orders);
    const negRisk = bool(clob?.neg_risk) ?? local?.neg_risk ?? null;

    const tradable =
      !clob_error && active === true && accepting === true && !!conditionId;

    return {
      condition_id: conditionId ?? "",
      fee_rate_bps: feeRate,
      minimum_tick_size: num(clob?.minimum_tick_size),
      minimum_order_size: num(clob?.minimum_order_size),
      active,
      accepting_orders: accepting,
      neg_risk: negRisk,
      clob,
      clob_error,
      tradable,
      local,
    };
  });
