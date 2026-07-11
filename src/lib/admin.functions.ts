// Admin server functions. Every handler verifies admin role via has_role before
// returning data — an unauthenticated/non-admin call returns Forbidden.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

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

