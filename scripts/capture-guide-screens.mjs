/**
 * Capture full-page screenshots for the Client Operations Guide.
 * Usage: node scripts/capture-guide-screens.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, mkdirSync, writeFileSync } from "fs";
import { resolve, dirname, join } from "path";
import { fileURLToPath } from "url";
import { chromium } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const APP = process.env.APP_HOST || "http://localhost:8080";
const EMAIL = "learner@polyboot.test";
const PASS = "LearnPoly123!";
const outDir = resolve(root, "scripts", "out", "guide-screens");
mkdirSync(outDir, { recursive: true });

const PAGES = [
  { id: "auth", path: "/auth", name: "Authentication", auth: false },
  { id: "dashboard", path: "/", name: "Bot Dashboard", auth: true },
  { id: "engine", path: "/engine", name: "Live Engine", auth: true },
  { id: "markets", path: "/markets", name: "Markets", auth: true },
  { id: "strategy", path: "/strategy", name: "Bot Rules / Strategy", auth: true },
  { id: "risk", path: "/risk", name: "Risk Controls", auth: true },
  { id: "copy", path: "/copy-trading", name: "Copy Trading", auth: true },
  { id: "reward-engine", path: "/reward-engine", name: "Reward Engine", auth: true },
  { id: "profile", path: "/profile", name: "Profile", auth: true },
  { id: "wallets", path: "/wallets", name: "Wallets", auth: true },
  { id: "withdrawals", path: "/withdrawals", name: "Withdrawals", auth: true },
  { id: "rewards", path: "/rewards", name: "Rewards Audit", auth: true },
  { id: "analytics", path: "/analytics", name: "Analytics", auth: true },
  { id: "diagnostics", path: "/diagnostics", name: "Diagnostics", auth: true },
  { id: "architecture", path: "/architecture", name: "Architecture", auth: true },
  { id: "modules", path: "/modules", name: "Module Map", auth: true },
  { id: "roadmap", path: "/roadmap", name: "Roadmap", auth: true },
  { id: "admin", path: "/admin", name: "Admin", auth: true },
];

// Wait for health
for (let i = 0; i < 40; i++) {
  try {
    const r = await fetch(`${APP}/api/public/health`, { signal: AbortSignal.timeout(3000) });
    if (r.ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 1500));
  if (i === 39) throw new Error("App not healthy at " + APP);
}

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const pub = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
let u = list?.users?.find((x) => x.email === EMAIL);
if (!u) {
  const { data: c } = await admin.auth.admin.createUser({
    email: EMAIL,
    password: PASS,
    email_confirm: true,
  });
  u = c?.user;
} else {
  await admin.auth.admin.updateUserById(u.id, { password: PASS, email_confirm: true });
}
// Ensure admin for admin page screenshot
await admin.from("user_roles").upsert({ user_id: u.id, role: "admin" }, { onConflict: "user_id,role" });

const { data: login, error: le } = await pub.auth.signInWithPassword({ email: EMAIL, password: PASS });
if (le || !login.session) throw new Error("login failed: " + (le?.message || "no session"));
const session = login.session;

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();

// Inject session before app routes
await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.evaluate(
  ({ access_token, refresh_token }) => {
    // Supabase stores session in localStorage under project-specific keys
    const keys = Object.keys(localStorage);
    // Set via supabase if available after load
    window.__GUIDE_SESSION__ = { access_token, refresh_token };
  },
  { access_token: session.access_token, refresh_token: session.refresh_token },
);

// Prefer official storage: set supabase auth token
const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL || "";
const ref = url.match(/https?:\/\/([^.]+)/)?.[1] || "supabase";
const storageKey = `sb-${ref}-auth-token`;
await page.evaluate(
  ({ storageKey, session }) => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_at: session.expires_at,
        expires_in: session.expires_in,
        token_type: session.token_type || "bearer",
        user: session.user,
      }),
    );
  },
  { storageKey, session },
);

const manifest = [];

for (const p of PAGES) {
  const file = join(outDir, `${p.id}.png`);
  try {
    if (!p.auth) {
      // clear session for auth page
      await context.clearCookies();
      await page.goto(`${APP}${p.path}`, { waitUntil: "networkidle", timeout: 60000 }).catch(() => {});
      await page.waitForTimeout(1200);
      await page.screenshot({ path: file, fullPage: true });
      // re-inject session for authenticated pages
      await page.evaluate(
        ({ storageKey, session }) => {
          localStorage.setItem(
            storageKey,
            JSON.stringify({
              access_token: session.access_token,
              refresh_token: session.refresh_token,
              expires_at: session.expires_at,
              expires_in: session.expires_in,
              token_type: session.token_type || "bearer",
              user: session.user,
            }),
          );
        },
        { storageKey, session },
      );
    } else {
      await page.goto(`${APP}${p.path}`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(2500);
      // dismiss toasts if any
      await page.screenshot({ path: file, fullPage: true });
    }
    console.log("OK", p.id, file);
    manifest.push({ ...p, file: `guide-screens/${p.id}.png`, ok: true });
  } catch (e) {
    console.log("FAIL", p.id, e.message);
    manifest.push({ ...p, file: null, ok: false, error: e.message });
  }
}

await browser.close();
writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log("Screens:", manifest.filter((m) => m.ok).length, "/", manifest.length);
console.log("Dir:", outDir);
