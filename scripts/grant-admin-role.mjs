/**
 * Grants the admin role to the bootstrap user (default chainforge.app@gmail.com).
 * Usage: node scripts/grant-admin-role.mjs [email]
 */
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };
for (const f of [".env.local", ".env"]) {
  const p = join(root, f);
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const k = line.slice(0, i).trim();
    if (env[k] == null) env[k] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
}

const email = process.argv[2] || "chainforge.app@gmail.com";
const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let userId = null;
for (let page = 1; page <= 5 && !userId; page++) {
  const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
  if (error) { console.error("listUsers:", error.message); process.exit(1); }
  userId = (data?.users || []).find((u) => u.email?.toLowerCase() === email.toLowerCase())?.id ?? null;
  if ((data?.users || []).length < 200) break;
}
if (!userId) { console.error("user not found:", email); process.exit(1); }

const { error } = await admin
  .from("user_roles")
  .upsert({ user_id: userId, role: "admin" }, { onConflict: "user_id,role" });
if (error) { console.error("upsert:", error.message); process.exit(1); }

const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", userId);
console.log("ok — roles for", email, ":", (roles || []).map((r) => r.role).join(", "));
