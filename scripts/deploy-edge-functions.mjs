/**
 * Deploy all Supabase Edge Functions for project nhmxkyucyaticfmqatnp.
 *
 * Requires one of:
 *   - env SUPABASE_ACCESS_TOKEN (Dashboard → Account → Access Tokens)
 *   - or: npx supabase login
 *
 * Usage:
 *   set SUPABASE_ACCESS_TOKEN=sbp_...
 *   node scripts/deploy-edge-functions.mjs
 */
import { spawnSync } from "child_process";
import { readFileSync, existsSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT_REF = "nhmxkyucyaticfmqatnp";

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
const token = env.SUPABASE_ACCESS_TOKEN;
const functionsDir = join(root, "supabase", "functions");
const names = existsSync(functionsDir)
  ? readdirSync(functionsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name)
  : [];

console.log("project", PROJECT_REF);
console.log("functions", names.join(", ") || "(none)");

if (!token) {
  console.error(`
MISSING SUPABASE_ACCESS_TOKEN

Create one: https://supabase.com/dashboard/account/tokens
Then either:
  PowerShell:  $env:SUPABASE_ACCESS_TOKEN="sbp_..."
  or add to .env: SUPABASE_ACCESS_TOKEN=sbp_...

Then re-run: node scripts/deploy-edge-functions.mjs
`);
  process.exit(2);
}

// secrets for paper-tick edge fn
const appUrl = env.APP_HOST || env.APP_URL || "http://localhost:8080";
const cron = env.CRON_SECRET;
if (cron) {
  console.log("Setting function secrets APP_URL + CRON_SECRET ...");
  // APP_URL for edge should be public; localhost only works for local testing from edge if not
  const secrets = [`APP_URL=${appUrl}`, `CRON_SECRET=${cron}`];
  const sec = spawnSync(
    "npx",
    ["supabase", "secrets", "set", ...secrets, "--project-ref", PROJECT_REF],
    {
      cwd: root,
      env: { ...process.env, SUPABASE_ACCESS_TOKEN: token },
      encoding: "utf8",
      shell: true,
    },
  );
  console.log(sec.stdout || "");
  if (sec.stderr) console.error(sec.stderr);
  if (sec.status !== 0) {
    console.warn("secrets set exit", sec.status, "(continue deploy)");
  }
}

for (const name of names) {
  console.log(`\n=== deploy ${name} ===`);
  const r = spawnSync(
    "npx",
    [
      "supabase",
      "functions",
      "deploy",
      name,
      "--project-ref",
      PROJECT_REF,
      "--no-verify-jwt",
    ],
    {
      cwd: root,
      env: { ...process.env, SUPABASE_ACCESS_TOKEN: token },
      encoding: "utf8",
      shell: true,
    },
  );
  console.log(r.stdout || "");
  if (r.stderr) console.error(r.stderr);
  if (r.status !== 0) {
    console.error("DEPLOY FAILED", name, "exit", r.status);
    process.exit(r.status || 1);
  }
}

// probe
const url = env.SUPABASE_URL || `https://${PROJECT_REF}.supabase.co`;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
console.log("\n=== probe invoke paper-tick ===");
try {
  const res = await fetch(`${url}/functions/v1/paper-tick`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      apikey: key,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  const text = await res.text();
  console.log("status", res.status, text.slice(0, 500));
  if (res.status === 404) {
    console.error("Still NOT_FOUND after deploy");
    process.exit(1);
  }
} catch (e) {
  console.error("probe failed", e.message);
  process.exit(1);
}

console.log("\nOK: edge functions deployed for", PROJECT_REF);
