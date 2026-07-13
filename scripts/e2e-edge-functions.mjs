/**
 * E2E check: edge functions on current .env project + local paper-tick path.
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync, readdirSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
function loadEnv() {
  const env = { ...process.env };
  for (const f of [".env.local", ".env"]) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
      if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
      const i = line.indexOf("=");
      const k = line.slice(0, i).trim();
      let v = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      if (env[k] == null) env[k] = v;
    }
  }
  return env;
}

const env = loadEnv();
const url = env.SUPABASE_URL;
const service = env.SUPABASE_SERVICE_ROLE_KEY;
const pub = env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY;
const cron = env.CRON_SECRET;
const app = env.APP_HOST || "http://localhost:8080";
const project = env.SUPABASE_PROJECT_ID || "nhmxkyucyaticfmqatnp";

const localFns = existsSync(join(root, "supabase/functions"))
  ? readdirSync(join(root, "supabase/functions"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name)
  : [];

const out = {
  ok: true,
  project,
  apiUrl: url,
  localFunctions: localFns,
  steps: [],
};
function step(name, pass, msg = "") {
  out.steps.push({ name, pass: !!pass, msg });
  if (!pass) out.ok = false;
  console.log(`${pass ? "PASS" : "FAIL"} | ${name}${msg ? " — " + msg : ""}`);
}

step("env url", !!url && url.includes(project), url || "missing");
step("env service role", !!service);
step("local functions present", localFns.length > 0, localFns.join(", ") || "none");

// Invoke each expected edge function
for (const name of localFns) {
  try {
    const res = await fetch(`${url}/functions/v1/${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${service}`,
        apikey: service,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 200) };
    }
    const notFound =
      res.status === 404 ||
      body?.code === "NOT_FOUND" ||
      /not found/i.test(text);
    if (notFound) {
      step(`edge deploy ${name}`, false, `HTTP ${res.status} NOT_FOUND — not deployed on ${project}`);
    } else if (res.status >= 500 && /Missing APP_URL|CRON_SECRET/i.test(text)) {
      step(
        `edge deploy ${name}`,
        true,
        `deployed but secrets missing: ${text.slice(0, 120)}`,
      );
      step(`edge secrets ${name}`, false, text.slice(0, 160));
    } else if (
      res.status >= 500 &&
      /localhost|connection refused|tcp connect|error sending request/i.test(text)
    ) {
      // Function is live; APP_URL points at localhost which cloud edge cannot reach.
      step(
        `edge deploy ${name}`,
        true,
        `ACTIVE (invoke ran; APP_URL not reachable from cloud: ${text.slice(0, 100)})`,
      );
      step(
        `edge APP_URL public`,
        false,
        "Set APP_URL to a public host (Railway/ngrok), not localhost",
      );
    } else {
      step(
        `edge deploy ${name}`,
        true,
        `HTTP ${res.status} ${text.slice(0, 160)}`,
      );
      step(`edge invoke ${name}`, res.ok || res.status < 500, `HTTP ${res.status}`);
    }
  } catch (e) {
    step(`edge deploy ${name}`, false, e.message);
  }
}

// Local app tick path (what the edge function calls)
try {
  const res = await fetch(`${app}/api/public/paper-tick`, {
    method: "POST",
    headers: {
      "x-cron-secret": cron || "",
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  const text = await res.text();
  step("local paper-tick", res.ok, `HTTP ${res.status} ${text.slice(0, 180)}`);
} catch (e) {
  step("local paper-tick", false, e.message);
}

// Auth login + wallets (DB side)
const sb = createClient(url, service, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: auth, error: ae } = await sb.auth.signInWithPassword({
  email: "chainforge.app@gmail.com",
  password: "chainforge.app@gmail.com",
});
step("auth login", !ae && !!auth?.user, ae?.message || auth?.user?.id || "");

if (auth?.user) {
  const userSb = createClient(url, pub, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${auth.session.access_token}` } },
  });
  const { data: w, error: we } = await userSb
    .from("wallets")
    .select("label,balance_usdc,paper_mode")
    .eq("user_id", auth.user.id);
  step(
    "user wallets",
    !we && (w?.length ?? 0) >= 3,
    we?.message || (w || []).map((x) => `${x.label}=${x.balance_usdc}`).join("; "),
  );
}

const pass = out.steps.filter((s) => s.pass).length;
const fail = out.steps.filter((s) => !s.pass).length;
out.summary = { pass, fail, total: out.steps.length };
console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(out.summary, null, 2));
console.log("project", project);
console.log("local functions:", localFns.join(", "));
if (fail) {
  console.log("\nNOTE: Edge deploy needs SUPABASE_ACCESS_TOKEN then:");
  console.log("  node scripts/deploy-edge-functions.mjs");
}

writeFileSync(
  join(root, "scripts/e2e-edge-functions-report.json"),
  JSON.stringify(out, null, 2),
);
process.exit(fail ? 1 : 0);
