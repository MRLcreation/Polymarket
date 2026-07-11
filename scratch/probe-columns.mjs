import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const pub = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Discover columns via admin select *
const { data: one } = await admin.from("wallets").select("*").limit(1).maybeSingle();
const cols = one ? Object.keys(one) : [];
console.log("admin columns:", cols.join(", "));

const { error: ae } = await pub.auth.signInWithPassword({
  email: "learner@polyboot.test",
  password: "LearnPoly123!",
});
if (ae) {
  console.log("signin fail", ae.message);
  process.exit(1);
}

for (const c of cols) {
  const { error } = await pub.from("wallets").select(c).limit(1);
  console.log(error ? `DENY ${c}: ${error.message}` : `OK   ${c}`);
}
