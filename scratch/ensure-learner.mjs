import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const service = env.SUPABASE_SERVICE_ROLE_KEY;
const anon = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY;
const email = "learner@polyboot.test";
const password = "LearnPoly123!";

if (!url || !service) {
  console.log(JSON.stringify({ ok: false, error: "missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY" }));
  process.exit(1);
}

const admin = createClient(url, service, {
  auth: { autoRefreshToken: false, persistSession: false },
});

let found = null;
for (let page = 1; page <= 10; page++) {
  const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
  if (error) {
    console.log(JSON.stringify({ ok: false, step: "listUsers", error: error.message }));
    process.exit(1);
  }
  found = (data.users || []).find((u) => (u.email || "").toLowerCase() === email);
  if (found || (data.users || []).length < 200) break;
}

if (found) {
  const { error } = await admin.auth.admin.updateUserById(found.id, {
    password,
    email_confirm: true,
  });
  if (error) {
    console.log(JSON.stringify({ ok: false, step: "update", error: error.message, userId: found.id }));
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, action: "password_reset", userId: found.id, email }));
} else {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) {
    console.log(JSON.stringify({ ok: false, step: "create", error: error.message }));
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, action: "created", userId: data.user?.id, email }));
}

const user = createClient(url, anon, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const { data: login, error: le } = await user.auth.signInWithPassword({ email, password });
console.log(
  JSON.stringify({
    loginOk: !le && !!login.session,
    loginError: le?.message || null,
  }),
);
