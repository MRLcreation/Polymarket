/**
 * Backend smoke test for own Supabase.
 * Usage: node scripts/e2e-smoke.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(__dirname, "../.env");
const env = Object.fromEntries(
  readFileSync(envPath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

const url = env.SUPABASE_URL;
const pub = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY;
const sr = env.SUPABASE_SERVICE_ROLE_KEY;

const results = [];
function ok(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}

if (!url || !pub || !sr) {
  console.error("Missing SUPABASE_URL / PUBLISHABLE / SERVICE_ROLE in .env");
  process.exit(1);
}

const admin = createClient(url, sr, { auth: { persistSession: false, autoRefreshToken: false } });
const client = createClient(url, pub);

// 1) Admin key works
{
  const email = `smoke${Date.now()}@polyboot.test`;
  const password = "SmokeTest123456!";
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  ok("Service role + admin.createUser", !error, error?.message || data.user?.id);
  if (!error) {
    const { error: lErr, data: login } = await client.auth.signInWithPassword({ email, password });
    ok("Login with publishable key", !lErr && !!login.session, lErr?.message || "session ok");
  }
}

// 2) Tables
for (const table of ["profiles", "wallets", "markets", "orders", "strategy_settings"]) {
  const { error } = await admin.from(table).select("*").limit(1);
  if (!error) ok(`Table ${table}`, true, "exists");
  else if (/schema cache|does not exist/i.test(error.message))
    ok(`Table ${table}`, false, "MISSING — run scripts/schema-bundle.sql");
  else ok(`Table ${table}`, false, error.message);
}

// 3) Fixed learner account
{
  const email = "learner@polyboot.test";
  const password = "LearnPoly123!";
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 100 });
  const existing = list?.users?.find((u) => u.email === email);
  if (existing) await admin.auth.admin.deleteUser(existing.id);
  const { error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: "Learner" },
  });
  ok("Learner account ready", !error, error?.message || `${email} / ${password}`);
  if (!error) {
    const { error: lErr } = await client.auth.signInWithPassword({ email, password });
    ok("Learner login", !lErr, lErr?.message || "ok");
  }
}

const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log(`\n=== ${passed} passed, ${failed} failed ===`);
if (failed) {
  console.log("\nIf tables are missing:");
  console.log("  Supabase SQL Editor → paste scripts/schema-bundle.sql → Run");
  console.log("Then re-run: node scripts/e2e-smoke.mjs");
}
process.exit(failed ? 1 : 0);
