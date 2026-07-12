/**
 * Auth helpers — auto-approve signup (no Gmail / email confirmation required).
 * Users go straight into the app after register.
 */
import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

function pubClient() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key =
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Missing SUPABASE_URL / publishable key");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Find auth user by email (small projects: scan first pages). */
async function findUserByEmail(admin: any, email: string) {
  const target = email.toLowerCase();
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(error.message);
    const users = data?.users ?? [];
    const hit = users.find((u: { email?: string | null }) => u.email?.toLowerCase() === target);
    if (hit) return hit;
    if (users.length < 200) break;
  }
  return null;
}

/**
 * Create account with email already confirmed (no confirm-email link).
 * If the user already exists but is unconfirmed, confirm them when password matches.
 */
export const registerDirect = createServerFn({ method: "POST" })
  .inputValidator((data) =>
    z
      .object({
        email: z.string().email().max(320),
        password: z.string().min(6).max(200),
        displayName: z.string().max(120).optional(),
      })
      .parse(data),
  )
  .handler(async ({ data }) => {
    const email = data.email.trim().toLowerCase();
    const displayName =
      (data.displayName && data.displayName.trim()) || email.split("@")[0] || "Trader";

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Fail fast if schema not migrated (empty new Supabase project)
    {
      const { error: probeErr } = await supabaseAdmin.from("profiles").select("id").limit(1);
      if (probeErr && /schema cache|does not exist|PGRST205|Could not find the table/i.test(probeErr.message)) {
        throw new Error(
          "Database is empty — tables not migrated yet. " +
            "Run scripts/POLYBOOT_FULL_MIGRATION_BUNDLE.sql in Supabase SQL Editor " +
            "(or: set DB_PASSWORD and run node scripts/bootstrap-new-db.mjs), then try Sign up again.",
        );
      }
    }

    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
      email,
      password: data.password,
      email_confirm: true, // ← no Gmail / confirm link
      user_metadata: { display_name: displayName },
    });

    if (!error && created?.user) {
      // Ensure profile + paper wallets even if DB trigger is missing/broken
      try {
        await supabaseAdmin.from("profiles").upsert({
          id: created.user.id,
          email,
          display_name: displayName,
        });
      } catch {
        /* optional */
      }
      try {
        await supabaseAdmin.rpc("seed_paper_wallets", { _user_id: created.user.id });
      } catch {
        try {
          await supabaseAdmin.rpc("ensure_my_paper_wallets");
        } catch {
          /* optional until schema ready */
        }
      }
      return { ok: true as const, userId: created.user.id, existing: false };
    }

    const msg = error?.message || "signup failed";

    // Already registered → ensure confirmed so they can sign in immediately
    if (/already|registered|exists|duplicate/i.test(msg)) {
      const user = await findUserByEmail(supabaseAdmin, email);
      if (!user) {
        throw new Error("An account with this email already exists. Use Sign in.");
      }

      // Verify password. "Email not confirmed" still means the password is correct.
      const pub = pubClient();
      const { error: signErr } = await pub.auth.signInWithPassword({
        email,
        password: data.password,
      });

      if (signErr && /invalid login|invalid credentials/i.test(signErr.message || "")) {
        throw new Error("An account with this email already exists. Sign in instead (wrong password).");
      }

      // Confirm email (no Gmail). Do not reset password here.
      if (!user.email_confirmed_at) {
        const { error: upErr } = await supabaseAdmin.auth.admin.updateUserById(user.id, {
          email_confirm: true,
        });
        if (upErr) throw new Error(upErr.message);
      }

      return { ok: true as const, userId: user.id, existing: true };
    }

    throw new Error(msg);
  });

/**
 * If login fails with "Email not confirmed", call this after password was accepted
 * by Supabase (client saw that exact error), then retry sign-in.
 * Re-checks password server-side before confirming.
 */
export const confirmEmailDirect = createServerFn({ method: "POST" })
  .inputValidator((data) =>
    z
      .object({
        email: z.string().email().max(320),
        password: z.string().min(6).max(200),
      })
      .parse(data),
  )
  .handler(async ({ data }) => {
    const email = data.email.trim().toLowerCase();
    const pub = pubClient();
    const { error: signErr } = await pub.auth.signInWithPassword({
      email,
      password: data.password,
    });

    // Password wrong → do not confirm
    if (signErr && /invalid login|invalid credentials/i.test(signErr.message || "")) {
      throw new Error("Wrong email or password.");
    }

    // Already fully signed in on server (confirmed) — nothing to do
    if (!signErr) {
      return { ok: true as const, already: true };
    }

    // Only auto-confirm when Supabase says email is unconfirmed (password was correct)
    if (!/email not confirmed/i.test(signErr.message || "")) {
      throw new Error(signErr.message || "Cannot confirm email");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const user = await findUserByEmail(supabaseAdmin, email);
    if (!user) throw new Error("User not found");

    const { error: upErr } = await supabaseAdmin.auth.admin.updateUserById(user.id, {
      email_confirm: true,
    });
    if (upErr) throw new Error(upErr.message);

    return { ok: true as const, already: false };
  });
