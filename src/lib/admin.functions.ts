// Admin server functions. Every handler verifies admin role via has_role before
// returning data — an unauthenticated/non-admin call returns Forbidden.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logBotActivity } from "./bot-log.server";

async function assertAdmin(context: { supabase: any; userId: string }) {
  const { data, error } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden: admin role required");
}


export type AdminUser = {
  id: string;
  email: string | null;
  display_name: string | null;
  created_at: string;
  roles: string[];
  wallet_count: number;
};

export const listAdminUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AdminUser[]> => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const [{ data: profiles, error: pErr }, { data: roles, error: rErr }, { data: wallets, error: wErr }] =
      await Promise.all([
        supabaseAdmin
          .from("profiles")
          .select("id,email,display_name,created_at")
          .order("created_at", { ascending: false })
          .limit(500),
        supabaseAdmin.from("user_roles").select("user_id,role"),
        supabaseAdmin.from("wallets").select("user_id"),
      ]);
    if (pErr) throw new Error(pErr.message);
    if (rErr) throw new Error(rErr.message);
    if (wErr) throw new Error(wErr.message);

    const roleMap = new Map<string, string[]>();
    for (const r of roles ?? []) {
      const arr = roleMap.get(r.user_id) ?? [];
      arr.push(String(r.role));
      roleMap.set(r.user_id, arr);
    }
    const walletMap = new Map<string, number>();
    for (const w of wallets ?? []) {
      walletMap.set(w.user_id, (walletMap.get(w.user_id) ?? 0) + 1);
    }

    return (profiles ?? []).map((p) => ({
      id: p.id,
      email: p.email,
      display_name: p.display_name,
      created_at: p.created_at,
      roles: roleMap.get(p.id) ?? [],
      wallet_count: walletMap.get(p.id) ?? 0,
    }));
  });

export type AdminActivity = {
  id: string;
  kind: "wallet" | "system";
  user_id: string | null;
  user_email: string | null;
  action: string;
  details: string | null;
  created_at: string;
};

export const listAdminActivity = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({ userId: z.string().uuid().optional(), limit: z.number().int().min(1).max(500).default(100) })
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }): Promise<AdminActivity[]> => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let walletQ = supabaseAdmin
      .from("wallet_activity")
      .select("id,user_id,action,details,created_at")
      .order("created_at", { ascending: false })
      .limit(data.limit);
    if (data.userId) walletQ = walletQ.eq("user_id", data.userId);

    const sysQ = supabaseAdmin
      .from("system_logs")
      .select("id,component,message,metadata,level,created_at")
      .order("created_at", { ascending: false })
      .limit(data.limit);

    const [{ data: wa, error: waErr }, { data: sl, error: slErr }] = await Promise.all([
      walletQ,
      data.userId ? Promise.resolve({ data: [], error: null } as any) : sysQ,
    ]);
    if (waErr) throw new Error(waErr.message);
    if (slErr) throw new Error(slErr.message);

    const userIds = Array.from(
      new Set((wa ?? []).map((r) => r.user_id).filter((x): x is string => !!x)),
    );
    const emails = new Map<string, string>();
    if (userIds.length > 0) {
      const { data: profs } = await supabaseAdmin
        .from("profiles")
        .select("id,email")
        .in("id", userIds);
      for (const p of profs ?? []) emails.set(p.id, p.email ?? "");
    }

    const items: AdminActivity[] = [
      ...(wa ?? []).map((r) => ({
        id: r.id,
        kind: "wallet" as const,
        user_id: r.user_id,
        user_email: r.user_id ? emails.get(r.user_id) ?? null : null,
        action: r.action,
        details: r.details ? JSON.stringify(r.details) : null,
        created_at: r.created_at,
      })),
      ...(sl ?? []).map((r: any) => ({
        id: r.id,
        kind: "system" as const,
        user_id: null,
        user_email: null,
        action: `${r.component}: ${r.message}`,
        details: r.metadata ? JSON.stringify(r.metadata) : null,
        created_at: r.created_at,
      })),
    ];

    items.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return items.slice(0, data.limit);
  });

export const checkAmAdmin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ isAdmin: boolean }> => {
    const { data, error } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    if (error) throw new Error(error.message);
    return { isAdmin: !!data };
  });


export type AdminStats = {
  total_users: number;
  total_admins: number;
  total_wallets: number;
  activity_24h: number;
  signups_7d: number;
  recent_signups: { id: string; email: string | null; display_name: string | null; created_at: string }[];
};

export const getAdminStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AdminStats> => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const since24 = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const since7 = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const [users, admins, wallets, activity, signups, recent] = await Promise.all([
      supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("user_roles").select("user_id", { count: "exact", head: true }).eq("role", "admin"),
      supabaseAdmin.from("wallets").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("wallet_activity").select("id", { count: "exact", head: true }).gte("created_at", since24),
      supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }).gte("created_at", since7),
      supabaseAdmin
        .from("profiles")
        .select("id,email,display_name,created_at")
        .order("created_at", { ascending: false })
        .limit(5),
    ]);

    return {
      total_users: users.count ?? 0,
      total_admins: admins.count ?? 0,
      total_wallets: wallets.count ?? 0,
      activity_24h: activity.count ?? 0,
      signups_7d: signups.count ?? 0,
      recent_signups: recent.data ?? [],
    };
  });

export const setUserAdminRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ userId: z.string().uuid(), grant: z.boolean() }).parse(d),
  )
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    await assertAdmin(context);
    if (data.userId === context.userId && !data.grant) {
      throw new Error("You can't remove your own admin role.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (data.grant) {
      const { error } = await supabaseAdmin
        .from("user_roles")
        .upsert({ user_id: data.userId, role: "admin" }, { onConflict: "user_id,role" });
      if (error) throw new Error(error.message);
    } else {
      const { error } = await supabaseAdmin
        .from("user_roles")
        .delete()
        .eq("user_id", data.userId)
        .eq("role", "admin");
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });

// ── Per-user account detail (live data) ─────────────────────────────────────
// Everything an admin needs to inspect one account: every wallet with live
// balances + engine state, aggregate PnL/rewards/exposure, and recent activity.
// Service-role reads bypass RLS so the admin sees exactly what the user sees.

export type AdminWalletDetail = {
  id: string;
  label: string;
  address: string | null;
  paper_mode: boolean;
  status: string;
  balance_usdc: number;
  balance_yes: number;
  balance_no: number;
  rewards_usdc: number;
  pnl_24h: number;
  engine_running: boolean;
  mode: string | null;
  open_orders: number;
  open_positions: number;
};

export type AdminUserDetail = {
  id: string;
  email: string | null;
  display_name: string | null;
  created_at: string;
  roles: string[];
  wallets: AdminWalletDetail[];
  totals: {
    wallets: number;
    paper_wallets: number;
    live_wallets: number;
    balance_usdc: number;
    rewards_usdc: number;
    pnl_24h: number;
    engines_running: number;
    open_orders: number;
    open_positions: number;
    trades_24h: number;
  };
  recent_trades: {
    id: string;
    side: string | null;
    price: number;
    size: number;
    pnl: number;
    executed_at: string;
    wallet_id: string;
    market: string | null;
  }[];
  recent_activity: {
    id: string;
    action: string;
    details: string | null;
    created_at: string;
  }[];
};

export const getAdminUserDetail = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ userId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<AdminUserDetail> => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const since24 = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const [{ data: profile, error: pErr }, { data: roleRows, error: rErr }, { data: walletRows, error: wErr }] =
      await Promise.all([
        supabaseAdmin
          .from("profiles")
          .select("id,email,display_name,created_at")
          .eq("id", data.userId)
          .maybeSingle(),
        supabaseAdmin.from("user_roles").select("role").eq("user_id", data.userId),
        supabaseAdmin
          .from("wallets")
          .select(
            "id,label,address,paper_mode,status,balance_usdc,balance_yes,balance_no,rewards_usdc,pnl_24h",
          )
          .eq("user_id", data.userId)
          .order("created_at", { ascending: true }),
      ]);
    if (pErr) throw new Error(pErr.message);
    if (rErr) throw new Error(rErr.message);
    if (wErr) throw new Error(wErr.message);
    if (!profile) throw new Error("User not found");

    const wallets = walletRows ?? [];
    const walletIds = wallets.map((w) => w.id);

    let settings: { wallet_id: string; engine_running: boolean | null; mode: string | null }[] = [];
    let openOrders: { wallet_id: string }[] = [];
    let openPositions: { wallet_id: string }[] = [];
    let trades24: { wallet_id: string; pnl: number | null }[] = [];
    let recentTrades: AdminUserDetail["recent_trades"] = [];

    if (walletIds.length > 0) {
      const [setRes, ordRes, posRes, trRes, recentRes] = await Promise.all([
        supabaseAdmin
          .from("strategy_settings")
          .select("wallet_id,engine_running,mode")
          .in("wallet_id", walletIds),
        supabaseAdmin
          .from("orders")
          .select("wallet_id")
          .in("wallet_id", walletIds)
          .in("status", ["Open", "PartiallyFilled", "Pending"]),
        supabaseAdmin
          .from("positions")
          .select("wallet_id")
          .in("wallet_id", walletIds)
          .eq("status", "open"),
        supabaseAdmin
          .from("trades")
          .select("wallet_id,pnl")
          .in("wallet_id", walletIds)
          .gte("executed_at", since24),
        supabaseAdmin
          .from("trades")
          .select("id,side,price,size,pnl,executed_at,wallet_id,markets(name)")
          .in("wallet_id", walletIds)
          .order("executed_at", { ascending: false })
          .limit(12),
      ]);
      settings = (setRes.data ?? []) as typeof settings;
      openOrders = (ordRes.data ?? []) as typeof openOrders;
      openPositions = (posRes.data ?? []) as typeof openPositions;
      trades24 = (trRes.data ?? []) as typeof trades24;
      recentTrades = (recentRes.data ?? []).map((t: any) => ({
        id: t.id,
        side: t.side ?? null,
        price: Number(t.price ?? 0),
        size: Number(t.size ?? 0),
        pnl: Number(t.pnl ?? 0),
        executed_at: t.executed_at,
        wallet_id: t.wallet_id,
        market: t.markets?.name ?? null,
      }));
    }

    const settingsMap = new Map(settings.map((s) => [s.wallet_id, s]));
    const orderCount = new Map<string, number>();
    for (const o of openOrders) orderCount.set(o.wallet_id, (orderCount.get(o.wallet_id) ?? 0) + 1);
    const posCount = new Map<string, number>();
    for (const p of openPositions) posCount.set(p.wallet_id, (posCount.get(p.wallet_id) ?? 0) + 1);

    const walletDetails: AdminWalletDetail[] = wallets.map((w) => {
      const s = settingsMap.get(w.id);
      return {
        id: w.id,
        label: w.label,
        address: w.address ?? null,
        paper_mode: !!w.paper_mode,
        status: String(w.status ?? "active"),
        balance_usdc: Number(w.balance_usdc ?? 0),
        balance_yes: Number(w.balance_yes ?? 0),
        balance_no: Number(w.balance_no ?? 0),
        rewards_usdc: Number(w.rewards_usdc ?? 0),
        pnl_24h: Number(w.pnl_24h ?? 0),
        engine_running: s?.engine_running === true,
        mode: s?.mode ?? null,
        open_orders: orderCount.get(w.id) ?? 0,
        open_positions: posCount.get(w.id) ?? 0,
      };
    });

    const { data: activity } = await supabaseAdmin
      .from("wallet_activity")
      .select("id,action,details,created_at")
      .eq("user_id", data.userId)
      .order("created_at", { ascending: false })
      .limit(15);

    return {
      id: profile.id,
      email: profile.email,
      display_name: profile.display_name,
      created_at: profile.created_at,
      roles: (roleRows ?? []).map((r) => String(r.role)),
      wallets: walletDetails,
      totals: {
        wallets: walletDetails.length,
        paper_wallets: walletDetails.filter((w) => w.paper_mode).length,
        live_wallets: walletDetails.filter((w) => !w.paper_mode).length,
        balance_usdc: walletDetails.reduce((a, w) => a + w.balance_usdc, 0),
        rewards_usdc: walletDetails.reduce((a, w) => a + w.rewards_usdc, 0),
        pnl_24h: walletDetails.reduce((a, w) => a + w.pnl_24h, 0),
        engines_running: walletDetails.filter((w) => w.engine_running).length,
        open_orders: walletDetails.reduce((a, w) => a + w.open_orders, 0),
        open_positions: walletDetails.reduce((a, w) => a + w.open_positions, 0),
        trades_24h: trades24.length,
      },
      recent_trades: recentTrades,
      recent_activity: (activity ?? []).map((a) => ({
        id: a.id,
        action: a.action,
        details: a.details ? JSON.stringify(a.details) : null,
        created_at: a.created_at,
      })),
    };
  });

// ── Turn a user's bot on/off ────────────────────────────────────────────────
// Mirrors the per-wallet engine toggle on the Bot Rules page, but any admin can
// flip it for any user. `scope` limits which wallets are affected; a single
// walletId targets exactly one. Wallets missing a strategy_settings row get a
// sensible Delta-Neutral default so "start" always works.
export const adminSetUserEngine = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        userId: z.string().uuid(),
        running: z.boolean(),
        walletId: z.string().uuid().optional(),
        scope: z.enum(["paper", "live", "all"]).default("paper"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<{ ok: true; affected: number }> => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let q = supabaseAdmin
      .from("wallets")
      .select("id,paper_mode")
      .eq("user_id", data.userId);
    if (data.walletId) q = q.eq("id", data.walletId);
    else if (data.scope === "paper") q = q.eq("paper_mode", true);
    else if (data.scope === "live") q = q.eq("paper_mode", false);
    const { data: walletRows, error: wErr } = await q;
    if (wErr) throw new Error(wErr.message);
    const targets = walletRows ?? [];
    if (targets.length === 0) return { ok: true, affected: 0 };

    const ids = targets.map((w) => w.id);
    const { data: existing } = await supabaseAdmin
      .from("strategy_settings")
      .select("wallet_id,mode,extreme_odds_override,exposure_limit,daily_loss_limit,order_cap")
      .in("wallet_id", ids);
    const exMap = new Map((existing ?? []).map((e) => [e.wallet_id, e]));

    const rows = targets.map((w) => {
      const ex = exMap.get(w.id);
      const paper = !!w.paper_mode;
      return {
        wallet_id: w.id,
        mode: (ex?.mode ?? "delta_neutral") as "delta_neutral" | "directional",
        engine_running: data.running,
        extreme_odds_override: ex?.extreme_odds_override ?? true,
        exposure_limit: Number(ex?.exposure_limit ?? (paper ? 5000 : 500)),
        daily_loss_limit: Number(ex?.daily_loss_limit ?? (paper ? 500 : 50)),
        order_cap: Number(ex?.order_cap ?? (paper ? 200 : 50)),
        updated_at: new Date().toISOString(),
      };
    });
    const { error } = await supabaseAdmin
      .from("strategy_settings")
      .upsert(rows, { onConflict: "wallet_id" });
    if (error) throw new Error(error.message);

    await logBotActivity(supabaseAdmin, {
      component: "admin",
      message: `Admin ${data.running ? "started" : "stopped"} ${rows.length} engine(s) for user ${data.userId}`,
      metadata: {
        admin_id: context.userId,
        target_user: data.userId,
        running: data.running,
        scope: data.walletId ? "wallet" : data.scope,
        wallet_ids: ids,
      },
    });

    return { ok: true, affected: rows.length };
  });

// ── Wipe & reseed any user's paper account ──────────────────────────────────
// The admin twin of wipeAndReseedAccount (paper-trading.functions.ts): deletes
// every paper-scoped row for the target user, VERIFIES zero survivors, reseeds
// three fresh $10k starter wallets with engines OFF. Live wallets untouched.
export const adminWipeUserAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ userId: z.string().uuid() }).parse(d))
  .handler(
    async ({
      data,
      context,
    }): Promise<{ ok: true; wiped: number; seeded: number; verified: true }> => {
      await assertAdmin(context);
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const sb = supabaseAdmin;
      const raw = sb as unknown as {
        from: (t: string) => {
          delete: () => { eq: (c: string, v: string) => PromiseLike<{ error: { message: string } | null }> };
        };
      };

      const { data: wallets, error: wErr } = await sb
        .from("wallets")
        .select("id")
        .eq("user_id", data.userId)
        .eq("paper_mode", true);
      if (wErr) throw new Error(wErr.message);
      const ids = (wallets ?? []).map((w) => w.id);

      const walletScoped = [
        "trades",
        "orders",
        "positions",
        "rewards",
        "risk_events",
        "wallet_activity",
        "wallet_transactions",
        "wallet_balances",
        "wallet_chain_state",
        "external_fills",
        "strategy_settings",
        "worker_heartbeats",
      ] as const;

      if (ids.length > 0) {
        const results = await Promise.all(
          walletScoped.map((t) => sb.from(t).delete().in("wallet_id", ids)),
        );
        const firstError = results.find((r) => r.error)?.error;
        if (firstError) throw new Error(firstError.message);
        const { error: delW } = await sb.from("wallets").delete().in("id", ids);
        if (delW) throw new Error(delW.message);
      }

      // User-scoped leftovers a fresh account must not inherit.
      await Promise.all([
        raw.from("copy_queue").delete().eq("user_id", data.userId),
        raw.from("copy_targets").delete().eq("user_id", data.userId),
        raw.from("tick_leases").delete().eq("user_id", data.userId),
      ]);

      // VERIFY: zero survivors in every wiped table, or throw loudly.
      if (ids.length > 0) {
        const leftovers: string[] = [];
        for (const t of walletScoped) {
          const { count } = await sb
            .from(t)
            .select("*", { count: "exact", head: true })
            .in("wallet_id", ids);
          if ((count ?? 0) > 0) leftovers.push(`${t}:${count}`);
        }
        const { count: wLeft } = await sb
          .from("wallets")
          .select("*", { count: "exact", head: true })
          .in("id", ids);
        if ((wLeft ?? 0) > 0) leftovers.push(`wallets:${wLeft}`);
        if (leftovers.length > 0) {
          throw new Error(`Wipe incomplete — rows survived in ${leftovers.join(", ")}`);
        }
      }

      // Seed for the TARGET user via service-role RPC (admin can't use auth.uid()).
      const { error: seedErr } = await sb.rpc("seed_paper_wallets", { _user_id: data.userId });
      if (seedErr) throw new Error(seedErr.message);
      const { data: seeded } = await sb
        .from("wallets")
        .select("id")
        .eq("user_id", data.userId)
        .eq("paper_mode", true);
      const seedIds = (seeded ?? []).map((w) => w.id);
      if (seedIds.length === 0) throw new Error("Reseed produced no paper wallets");

      const { error: zeroErr } = await sb
        .from("wallets")
        .update({
          balance: 10000,
          balance_usdc: 10000,
          balance_yes: 0,
          balance_no: 0,
          rewards_usdc: 0,
          pnl_24h: 0,
        })
        .in("id", seedIds);
      if (zeroErr) throw new Error(zeroErr.message);

      for (const wid of seedIds) {
        await sb.from("strategy_settings").upsert(
          {
            wallet_id: wid,
            mode: "delta_neutral",
            engine_running: false,
            extreme_odds_override: true,
            exposure_limit: 5000,
            daily_loss_limit: 500,
            order_cap: 200,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "wallet_id" },
        );
      }

      await logBotActivity(sb, {
        component: "admin",
        message: `Admin wiped & reseeded paper account for user ${data.userId} — ${ids.length} old wallet(s) removed, ${seedIds.length} fresh`,
        level: "warn",
        metadata: {
          admin_id: context.userId,
          target_user: data.userId,
          wiped: ids.length,
          seeded: seedIds.length,
        },
      });

      return { ok: true, wiped: ids.length, seeded: seedIds.length, verified: true };
    },
  );

