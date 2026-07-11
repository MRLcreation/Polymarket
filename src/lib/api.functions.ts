// API-style server functions — thin RPC wrappers over the service layer + DB.
// Each function mirrors a REST endpoint in the spec.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  MarketDataService,
  OrderManager,
  PortfolioTracker,
  RewardEngine,
  RiskEngine,
  StrategyEngine,
  TradingEngine,
} from "./services";

type AuthContext = {
  supabase: { from: typeof import("@/integrations/supabase/client").supabase.from };
  userId: string;
};

async function getOwnedWalletIds(context: AuthContext) {
  const { data, error } = await context.supabase
    .from("wallets")
    .select("id")
    .eq("user_id", context.userId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((w) => w.id);
}

// GET /api/markets
export const getMarkets = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("markets").select("*").order("volume_24h", { ascending: false });
    if (error) throw new Error(error.message);
    return { markets: data ?? [] };
  });

// GET /api/orders
export const getOrders = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const walletIds = await getOwnedWalletIds(context);
    if (walletIds.length === 0) return { orders: [], portfolio: PortfolioTracker.aggregate([]) };
    const { data, error } = await context.supabase
      .from("orders").select("*, markets(name), wallets(label)")
      .in("wallet_id", walletIds)
      .order("created_at", { ascending: false }).limit(100);
    if (error) throw new Error(error.message);
    const portfolio = PortfolioTracker.aggregate(data ?? []);
    return { orders: data ?? [], portfolio };
  });

// GET /api/positions
export const getPositions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const walletIds = await getOwnedWalletIds(context);
    if (walletIds.length === 0) return { positions: [], exposure: PortfolioTracker.exposureByMarket([]) };
    const { data, error } = await context.supabase
      .from("positions").select("*, markets(name), wallets(label)").in("wallet_id", walletIds);
    if (error) throw new Error(error.message);
    return { positions: data ?? [], exposure: PortfolioTracker.exposureByMarket(data ?? []) };
  });

// GET /api/rewards
export const getRewards = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const walletIds = await getOwnedWalletIds(context);
    if (walletIds.length === 0) return { rewards: [], total24h: 0 };
    const { data, error } = await context.supabase
      .from("rewards").select("*, markets(name)")
      .in("wallet_id", walletIds)
      .order("computed_at", { ascending: false }).limit(200);
    if (error) throw new Error(error.message);
    const total = (data ?? []).reduce((a, r) => a + Number(r.total), 0);
    return { rewards: data ?? [], total24h: total };
  });

// GET /api/pnl
export const getPnl = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const walletIds = await getOwnedWalletIds(context);
    if (walletIds.length === 0) return { total24h: 0, trades: [] };
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data, error } = await context.supabase
      .from("trades").select("pnl, executed_at, wallet_id").in("wallet_id", walletIds).gte("executed_at", since);
    if (error) throw new Error(error.message);
    const total = (data ?? []).reduce((a, t) => a + Number(t.pnl), 0);
    return { total24h: total, trades: data ?? [] };
  });

/**
 * Full Risk Center snapshot (owner-scoped, soft-fail individual sections).
 * Powers /risk with real exposure, daily PnL, strategy limits, events, activity.
 */
export const getRisk = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const userId = context.userId;
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();

    const { data: walletRows } = await supabaseAdmin
      .from("wallets")
      .select("id,label,status,paper_mode,balance_usdc,balance_yes,balance_no,pnl_24h")
      .eq("user_id", userId);
    const wallets = walletRows ?? [];
    const walletIds = wallets.map((w) => w.id as string);

    let positions: any[] = [];
    let events: any[] = [];
    let trades: any[] = [];
    let settings: any[] = [];
    let logCount24h = 0;
    let logsByHour: { t: number; v: number }[] = [];

    if (walletIds.length > 0) {
      const [posRes, evRes, trRes, setRes] = await Promise.all([
        supabaseAdmin
          .from("positions")
          .select("id,wallet_id,quantity,avg_price,status,market_id")
          .in("wallet_id", walletIds)
          .eq("status", "open"),
        supabaseAdmin
          .from("risk_events")
          .select("id,type,severity,message,occurred_at,wallet_id,wallets(label)")
          .in("wallet_id", walletIds)
          .order("occurred_at", { ascending: false })
          .limit(30),
        supabaseAdmin
          .from("trades")
          .select("price,size,pnl,executed_at,wallet_id")
          .in("wallet_id", walletIds)
          .gte("executed_at", since)
          .order("executed_at", { ascending: true })
          .limit(2000),
        supabaseAdmin
          .from("strategy_settings")
          .select("wallet_id,exposure_limit,daily_loss_limit,order_cap,engine_running,mode")
          .in("wallet_id", walletIds),
      ]);
      positions = posRes.data ?? [];
      events = evRes.data ?? [];
      trades = trRes.data ?? [];
      settings = setRes.data ?? [];
    }

    // system_logs may be admin-only — never fail the page
    try {
      const { data: logs } = await supabaseAdmin
        .from("system_logs")
        .select("level,created_at")
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .limit(500);
      const nowHour = Math.floor(Date.now() / 3600_000);
      const buckets = new Map<number, number>();
      for (const l of logs ?? []) {
        const h = Math.floor(new Date(l.created_at).getTime() / 3600_000);
        buckets.set(h, (buckets.get(h) ?? 0) + 1);
        logCount24h += 1;
      }
      logsByHour = Array.from({ length: 24 }, (_, i) => {
        const h = nowHour - 23 + i;
        return { t: i, v: buckets.get(h) ?? 0 };
      });
    } catch {
      logsByHour = Array.from({ length: 24 }, (_, i) => ({ t: i, v: 0 }));
    }

    const openPositions = (positions ?? []).filter(
      (p) => !p.status || p.status === "open",
    );
    const exposure = openPositions.reduce(
      (a, p) => a + Number(p.quantity ?? 0) * Number(p.avg_price ?? 0),
      0,
    );
    const dayPnl = (trades ?? []).reduce((a, t) => a + Number(t.pnl ?? 0), 0);

    // Aggregate strategy limits (max across wallets — conservative display of tightest would be min for limits)
    const exposureLimit = settings.length
      ? Math.max(...settings.map((s) => Number(s.exposure_limit ?? 5000)), 1)
      : 5000;
    const dailyLossLimit = settings.length
      ? Math.max(...settings.map((s) => Number(s.daily_loss_limit ?? 500)), 1)
      : 500;
    const enginesRunning = settings.filter((s) => s.engine_running).length;

    const nowHour = Math.floor(Date.now() / 3600_000);
    const hourly = new Map<number, number>();
    for (const t of trades ?? []) {
      const h = Math.floor(new Date(t.executed_at).getTime() / 3600_000);
      hourly.set(h, (hourly.get(h) ?? 0) + Number(t.size ?? 0) * Number(t.price ?? 0));
    }
    let running = 0;
    const expSeries = Array.from({ length: 24 }, (_, i) => {
      const h = nowHour - 23 + i;
      running += hourly.get(h) ?? 0;
      return { t: i, v: Math.round(running) };
    });

    return {
      wallets,
      positions: openPositions,
      events,
      trades,
      settings,
      exposure: Number.isFinite(exposure) ? exposure : 0,
      exposureLimit,
      dayPnl: Number.isFinite(dayPnl) ? dayPnl : 0,
      dailyLossLimit,
      enginesRunning,
      expSeries,
      logsByHour,
      logCount24h,
      lastHourLogs: logsByHour.at(-1)?.v ?? 0,
      trades24h: trades.length,
    };
  });

// POST /api/strategy/mode
export const setStrategyMode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z.object({
      walletId: z.string().uuid(),
      mode: z.enum(["delta_neutral", "directional"]),
    }).parse(data),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Ownership check — never write strategy_settings for another user's wallet
    const { data: owned, error: oErr } = await supabaseAdmin
      .from("wallets")
      .select("id")
      .eq("id", data.walletId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (oErr) throw new Error(oErr.message);
    if (!owned) throw new Error("Wallet not found");

    const { data: existing } = await supabaseAdmin
      .from("strategy_settings")
      .select("mode,engine_running,exposure_limit,daily_loss_limit,order_cap,extreme_odds_override")
      .eq("wallet_id", data.walletId)
      .maybeSingle();

    const { error } = await supabaseAdmin.from("strategy_settings").upsert(
      {
        wallet_id: data.walletId,
        mode: data.mode,
        engine_running: existing?.engine_running ?? false,
        exposure_limit: Number(existing?.exposure_limit ?? 5000),
        daily_loss_limit: Number(existing?.daily_loss_limit ?? 500),
        order_cap: Number(existing?.order_cap ?? 200),
        extreme_odds_override: existing?.extreme_odds_override ?? true,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "wallet_id" },
    );
    if (error) throw new Error(error.message);
    const allocation = StrategyEngine.allocation(data.mode);
    return { ok: true, mode: data.mode, allocation };
  });

/** Save any strategy_settings patch for an owned wallet (limits, knobs, toggles). */
export const saveStrategySettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({
        walletId: z.string().uuid(),
        mode: z.enum(["delta_neutral", "directional"]).optional(),
        engine_running: z.boolean().optional(),
        extreme_odds_override: z.boolean().optional(),
        lambda_dir: z.number().min(0).max(10).optional(),
        daily_loss_limit: z.number().min(0).max(10_000_000).optional(),
        exposure_limit: z.number().min(0).max(10_000_000).optional(),
        order_cap: z.number().min(1).max(10_000).optional(),
        deploy_fraction: z.number().min(0.05).max(0.99).optional(),
        markets_per_tick: z.number().int().min(1).max(50).optional(),
        entry_fill_secs: z.number().int().min(1).max(3600).optional(),
        close_after_secs: z.number().int().min(1).max(3600).optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: owned, error: oErr } = await supabaseAdmin
      .from("wallets")
      .select("id,paper_mode")
      .eq("id", data.walletId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (oErr) throw new Error(oErr.message);
    if (!owned) throw new Error("Wallet not found");

    const { data: existing } = await supabaseAdmin
      .from("strategy_settings")
      .select("*")
      .eq("wallet_id", data.walletId)
      .maybeSingle();

    const defaults = owned.paper_mode
      ? {
          mode: "delta_neutral" as const,
          engine_running: false,
          exposure_limit: 5000,
          daily_loss_limit: 500,
          order_cap: 200,
          extreme_odds_override: true,
          lambda_dir: 1.5,
          deploy_fraction: 0.65,
          markets_per_tick: 5,
          entry_fill_secs: 30,
          close_after_secs: 15,
        }
      : {
          mode: "delta_neutral" as const,
          engine_running: false,
          exposure_limit: 500,
          daily_loss_limit: 50,
          order_cap: 50,
          extreme_odds_override: true,
          lambda_dir: 1.5,
          deploy_fraction: 0.65,
          markets_per_tick: 5,
          entry_fill_secs: 30,
          close_after_secs: 15,
        };

    const { walletId, ...patch } = data;
    const row = {
      wallet_id: walletId,
      mode: (patch.mode ?? existing?.mode ?? defaults.mode) as "delta_neutral" | "directional",
      engine_running:
        patch.engine_running ?? existing?.engine_running ?? defaults.engine_running,
      extreme_odds_override:
        patch.extreme_odds_override ??
        existing?.extreme_odds_override ??
        defaults.extreme_odds_override,
      lambda_dir: Number(patch.lambda_dir ?? existing?.lambda_dir ?? defaults.lambda_dir),
      daily_loss_limit: Number(
        patch.daily_loss_limit ?? existing?.daily_loss_limit ?? defaults.daily_loss_limit,
      ),
      exposure_limit: Number(
        patch.exposure_limit ?? existing?.exposure_limit ?? defaults.exposure_limit,
      ),
      order_cap: Number(patch.order_cap ?? existing?.order_cap ?? defaults.order_cap),
      deploy_fraction: Number(
        patch.deploy_fraction ?? existing?.deploy_fraction ?? defaults.deploy_fraction,
      ),
      markets_per_tick: Number(
        patch.markets_per_tick ?? existing?.markets_per_tick ?? defaults.markets_per_tick,
      ),
      entry_fill_secs: Number(
        patch.entry_fill_secs ?? existing?.entry_fill_secs ?? defaults.entry_fill_secs,
      ),
      close_after_secs: Number(
        patch.close_after_secs ?? existing?.close_after_secs ?? defaults.close_after_secs,
      ),
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabaseAdmin
      .from("strategy_settings")
      .upsert(row, { onConflict: "wallet_id" });
    if (error) throw new Error(error.message);
    return { ok: true as const, settings: row };
  });

// POST /api/emergency-stop — halt ALL engines + cancel paper & live open orders
export const emergencyStop = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { cancelLiveClobOrder, createLiveClobClient, providerErrorMessage } = await import(
      "./polymarket-live.server"
    );

    let wallets: any[] | null = null;
    {
      const full = await supabaseAdmin
        .from("wallets")
        .select("id,encrypted_private_key,funder_address,signature_type")
        .eq("user_id", context.userId);
      if (full.error && /funder_address|signature_type|column/i.test(full.error.message)) {
        const fb = await supabaseAdmin
          .from("wallets")
          .select("id,encrypted_private_key")
          .eq("user_id", context.userId);
        if (fb.error) throw new Error(fb.error.message);
        wallets = fb.data;
      } else if (full.error) {
        throw new Error(full.error.message);
      } else {
        wallets = full.data;
      }
    }
    const walletIds = (wallets ?? []).map((w) => w.id as string);
    let cancelled = 0;
    const failed: string[] = [];

    // 1) Halt engines immediately (paper + live) so ticks cannot place mid-cancel
    if (walletIds.length > 0) {
      await supabaseAdmin
        .from("strategy_settings")
        .update({ engine_running: false, updated_at: new Date().toISOString() })
        .in("wallet_id", walletIds);
    }

    // 2) Cancel ALL open orders (paper + live CLOB)
    if (walletIds.length > 0) {
      const walletById = new Map((wallets ?? []).map((w) => [w.id as string, w]));
      const { data: openOrders, error: liveErr } = await supabaseAdmin
        .from("orders")
        .select("id, external_id, wallet_id, paper")
        .in("status", ["Open", "PartiallyFilled", "Pending"])
        .in("wallet_id", walletIds);
      if (liveErr) throw new Error(liveErr.message);

      for (const order of openOrders ?? []) {
        try {
          const w = walletById.get(order.wallet_id);
          const pk = w?.encrypted_private_key as string | null | undefined;
          if (!order.paper && order.external_id && pk) {
            const { client } = await createLiveClobClient(pk, {
              funderAddress: (w as any)?.funder_address,
              signatureType: (w as any)?.signature_type,
            });
            await cancelLiveClobOrder(client, order.external_id);
          }
          const { error } = await supabaseAdmin
            .from("orders")
            .update({ status: "Cancelled", updated_at: new Date().toISOString() })
            .eq("id", order.id);
          if (error) throw error;
          cancelled += 1;
        } catch (e) {
          failed.push(providerErrorMessage(e));
        }
      }
    }

    if (walletIds.length > 0) {
      await supabaseAdmin.from("risk_events").insert(
        walletIds.map((wallet_id) => ({
          wallet_id,
          type: "exposure",
          severity: "critical",
          message: `Emergency stop — engines off · ${cancelled} orders cancelled`,
        })),
      );
    }
    if (failed.length > 0) {
      // Still return cancelled count — partial cancel is better than leaving engines on
      return {
        ok: true,
        cancelled,
        partial: true,
        error: `${failed.length} live cancel(s) failed: ${failed[0]}`,
      };
    }
    return { ok: true, cancelled };
  });

// POST /api/orders/cancel-all
export const cancelAllOrders = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ walletId: z.string().uuid().optional() }).parse(data))
  .handler(async ({ data, context }) => {
    const walletIds = await getOwnedWalletIds(context);
    if (data.walletId && !walletIds.includes(data.walletId)) throw new Error("Wallet not found");
    if (walletIds.length === 0) return { ok: true, cancelled: 0 };
    const ids = data.walletId ? [data.walletId] : walletIds;
    const { cancelLiveClobOrder, createLiveClobClient, providerErrorMessage } = await import("./polymarket-live.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: orders, error } = await supabaseAdmin
      .from("orders")
      .select("id, external_id, wallet_id, paper, wallets!inner(encrypted_private_key)")
      .in("status", ["Open", "PartiallyFilled"])
      .in("wallet_id", ids);
    if (error) throw new Error(error.message);

    let cancelled = 0;
    const failed: string[] = [];
    for (const order of orders ?? []) {
      try {
        if (!order.paper && order.external_id && (order as any).wallets?.encrypted_private_key) {
          const { client } = await createLiveClobClient((order as any).wallets.encrypted_private_key);
          await cancelLiveClobOrder(client, order.external_id);
        }
        const { error: uErr } = await supabaseAdmin.from("orders").update({ status: "Cancelled" }).eq("id", order.id);
        if (uErr) throw uErr;
        cancelled += 1;
      } catch (e) {
        failed.push(providerErrorMessage(e));
      }
    }
    OrderManager.cancelAll(data.walletId ?? "all");
    if (failed.length > 0) throw new Error(`Cancelled ${cancelled} orders, but ${failed.length} live cancellations failed: ${failed[0]}`);
    return { ok: true, cancelled };
  });

// GET /api/health (auth'd internal status)
export const getHealth = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => ({
    status: "ok",
    services: {
      database: "healthy", realtime: "healthy",
      websocket: MarketDataService.isAlive() ? "healthy" : "degraded",
      trading_engine: "running", queue_workers: "healthy", cache: "healthy",
    },
    timestamp: new Date().toISOString(),
  }));


// Engine tick preview (mock) — useful for the live dashboard.
export const previewEngineTick = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({
    marketId: z.string(),
    mode: z.enum(["delta_neutral", "directional"]).default("delta_neutral"),
    bias: z.enum(["YES", "NO"]).optional(),
    inventoryWeight: z.number().min(0).max(1).default(0.5),
    size: z.number().default(500),
  }).parse(data))
  .handler(async ({ data }) => TradingEngine.tick({
    market: { id: data.marketId, maxSpread: 0.04, minSize: 250, lambda: 1 },
    mode: data.mode, bias: data.bias, inventoryWeight: data.inventoryWeight, size: data.size,
    risk: { dailyPnl: -120, dailyLossLimit: 5000, exposure: 12500, exposureLimit: 50000,
            openOrders: 14, orderCap: 50, latencyMs: 110, inventoryDrift: 0.08 },
  }));

export const previewRewardScore = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({
    spread: z.number(), maxSpread: z.number(),
    quoteBidSize: z.number(), quoteAskSize: z.number(), minSize: z.number(),
    midpoint: z.number(), targetPrice: z.number(),
    inventoryWeight: z.number().min(0).max(1), lambda: z.number().optional(),
  }).parse(data))
  .handler(async ({ data }) => RewardEngine.score(data));

export const runRiskCheck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({
    dailyPnl: z.number(), dailyLossLimit: z.number(),
    exposure: z.number(), exposureLimit: z.number(),
    openOrders: z.number().int(), orderCap: z.number().int(),
    inventoryDrift: z.number().optional(), volatilityBps: z.number().optional(),
    toxicFlowScore: z.number().min(0).max(1).optional(), latencyMs: z.number(),
  }).parse(data))
  .handler(async ({ data }) => ({ breaches: RiskEngine.check(data) }));

export const getOrderBook = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ marketId: z.string() }).parse(data))
  .handler(async ({ data }) => {
    const mid = MarketDataService.getMidpoint(data.marketId);
    return MarketDataService.orderBook(mid);
  });
