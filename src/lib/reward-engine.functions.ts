import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const TickSchema = z.object({
  wallet_id: z.string().uuid(),
  external_market_id: z.string().min(1).max(128),
  spread_score: z.number(),
  size_score: z.number(),
  mid_score: z.number(),
  inv_score: z.number(),
  lambda: z.number(),
  total: z.number(),
  objective: z.number(),
  loss: z.number(),
  midpoint: z.number(),
  mode: z.enum(["delta_neutral", "directional"]),
  paper: z.boolean().default(true),
});

/** Persist a single reward-engine tick for a user-owned wallet. */
export const logRewardTick = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => TickSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: wallet, error: wErr } = await supabaseAdmin
      .from("wallets")
      .select("id,user_id,paper_mode")
      .eq("id", data.wallet_id)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (wErr) throw new Error(wErr.message);
    if (!wallet) throw new Error("Wallet not found");

    // paper flag follows the wallet mode (never invent paper=true on live wallets)
    const paper = !!wallet.paper_mode;

    const { error } = await supabaseAdmin.from("rewards").insert({
      wallet_id: data.wallet_id,
      external_market_id: data.external_market_id,
      spread_score: data.spread_score,
      size_score: data.size_score,
      mid_score: data.mid_score,
      inv_score: data.inv_score,
      lambda: data.lambda,
      total: data.total,
      objective: data.objective,
      loss: data.loss,
      midpoint: data.midpoint,
      mode: data.mode,
      paper,
    });
    if (error) throw new Error(error.message);
    return { ok: true, paper };
  });

/** Read recent reward ticks for the signed-in user. */
export const listRecentRewards = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      wallet_id: z.string().uuid().optional(),
      limit: z.number().int().min(1).max(500).default(100),
    }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: ownedWallets, error: wErr } = await supabase
      .from("wallets").select("id").eq("user_id", userId);
    if (wErr) throw new Error(wErr.message);
    const ownedIds = (ownedWallets ?? []).map((w) => w.id);
    if (data.wallet_id && !ownedIds.includes(data.wallet_id)) throw new Error("Wallet not found");
    if (ownedIds.length === 0) return { rewards: [] };
    let q = supabase.from("rewards")
      .select("id,wallet_id,external_market_id,total,objective,loss,midpoint,mode,computed_at,paper")
      .order("computed_at", { ascending: false })
      .limit(data.limit);
    if (data.wallet_id) q = q.eq("wallet_id", data.wallet_id);
    else q = q.in("wallet_id", ownedIds);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return { rewards: rows ?? [] };
  });

/** Aggregate stats for the wallet (last N ticks). */
export const summarizeWalletRewards = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ wallet_id: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: wallet, error: wErr } = await context.supabase
      .from("wallets").select("id,rewards_usdc,paper_mode").eq("id", data.wallet_id).eq("user_id", context.userId).maybeSingle();
    if (wErr) throw new Error(wErr.message);
    if (!wallet) throw new Error("Wallet not found");
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data: rows, error } = await context.supabase
      .from("rewards")
      .select("total,objective,computed_at,claimed_at")
      .eq("wallet_id", data.wallet_id)
      .gte("computed_at", since);
    if (error) throw new Error(error.message);
    const total = (rows ?? []).reduce((s, r) => s + Number(r.total), 0);
    const obj = (rows ?? []).reduce((s, r) => s + Number(r.objective), 0);
    const unclaimed = (rows ?? [])
      .filter((r) => !r.claimed_at)
      .reduce((s, r) => s + Number(r.total), 0);
    return {
      ticks: rows?.length ?? 0,
      totalReward: total,
      totalObjective: obj,
      unclaimed24h: unclaimed,
      ledgerRewards: Number(wallet.rewards_usdc ?? 0) || 0,
      paper: !!wallet.paper_mode,
    };
  });

/**
 * Mode-scoped farming visibility (Paper OR Live) — same fields for both.
 * Used by dashboard Rewards panel and wallets strip.
 */
export const getModeRewardsSummary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        paper_mode: z.boolean(),
        hours: z.number().int().min(1).max(168 * 2).default(24),
      })
      .parse(d ?? { paper_mode: true, hours: 24 }),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: wallets, error: wErr } = await supabaseAdmin
      .from("wallets")
      .select("id,label,rewards_usdc,paper_mode")
      .eq("user_id", context.userId)
      .eq("paper_mode", data.paper_mode)
      .eq("status", "active");
    if (wErr) throw new Error(wErr.message);
    const list = wallets ?? [];
    const ids = list.map((w) => w.id);
    const ledgerRewards = list.reduce((s, w) => s + (Number(w.rewards_usdc ?? 0) || 0), 0);
    if (ids.length === 0) {
      return {
        paper_mode: data.paper_mode,
        walletCount: 0,
        ledgerRewards: 0,
        earnedWindow: 0,
        unclaimedWindow: 0,
        ticks: 0,
        byWallet: [] as Array<{
          id: string;
          label: string;
          ledger: number;
          earned: number;
          ticks: number;
        }>,
        hours: data.hours,
      };
    }
    const since = new Date(Date.now() - data.hours * 3600_000).toISOString();
    const { data: rows, error } = await supabaseAdmin
      .from("rewards")
      .select("wallet_id,total,claimed_at,computed_at,paper")
      .in("wallet_id", ids)
      .eq("paper", data.paper_mode)
      .gte("computed_at", since);
    if (error) throw new Error(error.message);
    const ticks = rows ?? [];
    const earnedWindow = ticks.reduce((s, r) => s + Number(r.total ?? 0), 0);
    const unclaimedWindow = ticks
      .filter((r) => !r.claimed_at)
      .reduce((s, r) => s + Number(r.total ?? 0), 0);
    const byWallet = list.map((w) => {
      const mine = ticks.filter((r) => r.wallet_id === w.id);
      return {
        id: w.id,
        label: w.label ?? "Wallet",
        ledger: Number(w.rewards_usdc ?? 0) || 0,
        earned: mine.reduce((s, r) => s + Number(r.total ?? 0), 0),
        ticks: mine.length,
      };
    });
    return {
      paper_mode: data.paper_mode,
      walletCount: list.length,
      ledgerRewards,
      earnedWindow,
      unclaimedWindow,
      ticks: ticks.length,
      byWallet,
      hours: data.hours,
    };
  });

/**
 * Audit-log feed: reward ticks within an optional date window for a wallet,
 * joined with the wallet label. Scoped to the signed-in user via RLS + an
 * explicit owner check (defence in depth).
 */
export const listRewardsAudit = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      wallet_id: z.string().uuid().optional(),
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional(),
      limit: z.number().int().min(1).max(1000).default(500),
      /** When set, only wallets (and ticks) for paper or live mode. */
      paper_mode: z.boolean().optional(),
    }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    let walletsQ = supabase
      .from("wallets")
      .select("id,label,paper_mode")
      .eq("user_id", userId);
    if (typeof data.paper_mode === "boolean") {
      walletsQ = walletsQ.eq("paper_mode", data.paper_mode);
    }
    const { data: ownedWallets, error: wErr } = await walletsQ;
    if (wErr) throw new Error(wErr.message);
    const ownedIds = new Set((ownedWallets ?? []).map((w) => w.id));
    const labelOf = new Map((ownedWallets ?? []).map((w) => [w.id, w.label]));

    if (data.wallet_id && !ownedIds.has(data.wallet_id)) {
      throw new Error("Wallet not found");
    }

    // No wallets in this mode → empty audit
    if (ownedIds.size === 0 && !data.wallet_id) {
      return {
        ticks: [] as Array<{
          id: string;
          wallet_id: string;
          external_market_id: string | null;
          total: number;
          objective: number;
          loss: number | null;
          midpoint: number | null;
          mode: string | null;
          computed_at: string;
          paper: boolean | null;
          wallet_label: string;
        }>,
        wallets: [] as Array<{ id: string; label: string; paper_mode?: boolean }>,
      };
    }

    let q = supabase.from("rewards")
      .select("id,wallet_id,external_market_id,total,objective,loss,midpoint,mode,computed_at,paper")
      .order("computed_at", { ascending: false })
      .limit(data.limit);
    if (data.wallet_id) q = q.eq("wallet_id", data.wallet_id);
    else if (ownedIds.size > 0) q = q.in("wallet_id", Array.from(ownedIds));
    if (data.from) q = q.gte("computed_at", data.from);
    if (data.to) q = q.lte("computed_at", data.to);
    // Prefer matching the rewards.paper flag to mode when filtering by mode
    if (typeof data.paper_mode === "boolean") {
      q = q.eq("paper", data.paper_mode);
    }

    let { data: rows, error } = await q;
    // If paper column filter fails (older DBs), retry without paper eq
    if (error && typeof data.paper_mode === "boolean" && /paper/i.test(error.message)) {
      let q2 = supabase.from("rewards")
        .select("id,wallet_id,external_market_id,total,objective,loss,midpoint,mode,computed_at,paper")
        .order("computed_at", { ascending: false })
        .limit(data.limit);
      if (data.wallet_id) q2 = q2.eq("wallet_id", data.wallet_id);
      else if (ownedIds.size > 0) q2 = q2.in("wallet_id", Array.from(ownedIds));
      if (data.from) q2 = q2.gte("computed_at", data.from);
      if (data.to) q2 = q2.lte("computed_at", data.to);
      const retry = await q2;
      rows = retry.data;
      error = retry.error;
    }
    if (error) throw new Error(error.message);

    const ticks = (rows ?? []).map((r) => ({
      ...r,
      wallet_label: labelOf.get(r.wallet_id) ?? "Unknown",
    }));
    return {
      ticks,
      wallets: (ownedWallets ?? []).map((w) => ({
        id: w.id,
        label: w.label,
        paper_mode: !!w.paper_mode,
      })),
    };
  });

// ── Strategy controls persistence ────────────────────────────────────────────

const StrategyRow = z.object({
  wallet_id: z.string().uuid(),
  mode: z.enum(["delta_neutral", "directional"]),
  lambda_dir: z.number().min(1).max(5),
  s_max: z.number().min(0).max(0.5),
  half_spread: z.number().min(0).max(0.5),
  q_min: z.number().min(0).max(1_000_000),
  q_bid: z.number().min(0).max(1_000_000),
  q_ask: z.number().min(0).max(1_000_000),
  w_yes: z.number().min(0).max(1),
});

export const getStrategySettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ wallet_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: wallet, error: wErr } = await context.supabase
      .from("wallets").select("id").eq("id", data.wallet_id).eq("user_id", context.userId).maybeSingle();
    if (wErr) throw new Error(wErr.message);
    if (!wallet) throw new Error("Wallet not found");
    const { data: row, error } = await context.supabase
      .from("strategy_settings")
      .select("wallet_id,mode,lambda_dir,s_max,half_spread,q_min,q_bid,q_ask,w_yes")
      .eq("wallet_id", data.wallet_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return { settings: row };
  });

export const saveStrategySettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StrategyRow.parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: wallet, error: wErr } = await supabaseAdmin
      .from("wallets")
      .select("id,paper_mode")
      .eq("id", data.wallet_id)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (wErr) throw new Error(wErr.message);
    if (!wallet) throw new Error("Wallet not found");

    // Merge so we never wipe engine_running / risk limits from the Reward Engine page
    const { data: existing } = await supabaseAdmin
      .from("strategy_settings")
      .select("*")
      .eq("wallet_id", data.wallet_id)
      .maybeSingle();

    const defaults = {
      engine_running: existing?.engine_running ?? false,
      extreme_odds_override: existing?.extreme_odds_override ?? true,
      exposure_limit: Number(existing?.exposure_limit ?? (wallet.paper_mode ? 5000 : 500)),
      daily_loss_limit: Number(existing?.daily_loss_limit ?? (wallet.paper_mode ? 500 : 50)),
      order_cap: Number(existing?.order_cap ?? (wallet.paper_mode ? 200 : 50)),
    };

    const { error } = await supabaseAdmin.from("strategy_settings").upsert(
      {
        wallet_id: data.wallet_id,
        mode: data.mode,
        lambda_dir: data.lambda_dir,
        s_max: data.s_max,
        half_spread: data.half_spread,
        q_min: data.q_min,
        q_bid: data.q_bid,
        q_ask: data.q_ask,
        w_yes: data.w_yes,
        engine_running: defaults.engine_running,
        extreme_odds_override: defaults.extreme_odds_override,
        exposure_limit: defaults.exposure_limit,
        daily_loss_limit: defaults.daily_loss_limit,
        order_cap: defaults.order_cap,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "wallet_id" },
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// ── Live market midpoint (server-side proxy to Polymarket gamma) ─────────────

export const getMarketMidpoint = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ external_market_id: z.string().min(1).max(128) }).parse(d),
  )
  .handler(async ({ data }) => {
    try {
      const r = await fetch(
        `https://gamma-api.polymarket.com/markets/${encodeURIComponent(data.external_market_id)}`,
        {
          headers: { accept: "application/json", "user-agent": "polyboot-reward-engine/1.0" },
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!r.ok) return { midpoint: null as number | null, error: `gamma ${r.status}` };
      const j = (await r.json()) as {
        outcomePrices?: string | number[];
        bestBid?: number | string;
        bestAsk?: number | string;
      };
      let prices: number[] = [];
      try {
        prices = Array.isArray(j.outcomePrices)
          ? (j.outcomePrices as number[]).map(Number)
          : (JSON.parse(String(j.outcomePrices ?? "[]")) as string[]).map(Number);
      } catch {
        /* ignore */
      }
      const yes = prices[0];
      if (Number.isFinite(yes) && yes > 0 && yes < 1) {
        return { midpoint: yes, error: null as string | null };
      }
      // Fallback mid from best bid/ask when outcomePrices missing
      const bb = Number(j.bestBid);
      const ba = Number(j.bestAsk);
      if (Number.isFinite(bb) && Number.isFinite(ba) && bb > 0 && ba > 0) {
        return { midpoint: (bb + ba) / 2, error: null as string | null };
      }
      return { midpoint: null as number | null, error: "no midpoint in gamma payload" };
    } catch (e) {
      return {
        midpoint: null as number | null,
        error: e instanceof Error ? e.message : "gamma fetch failed",
      };
    }
  });

// ── Recent cancel-and-replace activity for a wallet ──────────────────────────

export const listRecentCancelledOrders = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      wallet_id: z.string().uuid(),
      limit: z.number().int().min(1).max(50).default(8),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: wallet, error: wErr } = await context.supabase
      .from("wallets").select("id").eq("id", data.wallet_id).eq("user_id", context.userId).maybeSingle();
    if (wErr) throw new Error(wErr.message);
    if (!wallet) throw new Error("Wallet not found");
    const { data: rows, error } = await context.supabase
      .from("orders")
      .select("id,price,size,side,status,updated_at,outcome,market_id,markets(name)")
      .eq("wallet_id", data.wallet_id)
      .eq("status", "Cancelled")
      .order("updated_at", { ascending: false })
      .limit(data.limit);
    if (error) throw new Error(error.message);
    return {
      orders: (rows ?? []).map((r) => ({
        id: r.id,
        price: Number(r.price),
        size: Number(r.size),
        side: r.side as "BUY" | "SELL",
        outcome: r.outcome ?? null,
        updated_at: r.updated_at,
        market_name: (r as { markets?: { name?: string } }).markets?.name ?? "Market",
      })),
    };
  });
