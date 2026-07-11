import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Ensure a profiles row (+ trader role) exists for the signed-in user.
 * Prefer user JWT + RLS for profiles so login still works when service_role
 * is missing/invalid. Roles may need service_role if the auth trigger is absent.
 */
export const ensureMyProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId, claims } = context as {
      supabase: any;
      userId: string;
      claims?: Record<string, unknown>;
    };

    const email =
      (typeof claims?.email === "string" ? claims.email : null) ??
      (await supabase.auth.getUser()).data?.user?.email ??
      null;
    const meta = (claims?.user_metadata ?? {}) as Record<string, unknown>;
    const displayName =
      (typeof meta.display_name === "string" && meta.display_name) ||
      email?.split("@")[0] ||
      "Trader";

    // 1) Profile via user client (RLS: insert/update own row)
    const { error: profileErr } = await supabase.from("profiles").upsert(
      { id: userId, email, display_name: displayName },
      { onConflict: "id" },
    );

    // 2) Role via admin if available (user JWT cannot insert user_roles)
    let roleOk = false;
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { error: roleErr } = await supabaseAdmin
        .from("user_roles")
        .upsert({ user_id: userId, role: "trader" }, { onConflict: "user_id,role" });
      roleOk = !roleErr;
      if (roleErr) {
        console.warn("[ensureMyProfile] role upsert:", roleErr.message);
      }
    } catch (e) {
      console.warn("[ensureMyProfile] admin unavailable:", (e as Error).message);
    }

    // Soft-fail profile if tables not migrated yet — login should still proceed
    if (profileErr) {
      const msg = profileErr.message || "profile upsert failed";
      // Missing table / schema not applied
      if (/relation|does not exist|schema cache/i.test(msg)) {
        return {
          ok: false as const,
          warning:
            "Database tables missing. Run scripts/schema-bundle.sql in Supabase SQL Editor.",
        };
      }
      // Service/RLS issues
      return { ok: false as const, warning: msg };
    }

    return { ok: true as const, roleOk };
  });
