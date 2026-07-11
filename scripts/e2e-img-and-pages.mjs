/**
 * E2E: paper pages smoke + broken image check
 * Usage: node scripts/e2e-img-and-pages.mjs
 */
import "./net-compat.mjs";
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "fs";
import { resolve, dirname, join } from "path";
import { fileURLToPath } from "url";
import { chromium } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(join(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);
const APP = (process.env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
const results = [];
const ok = (n, p, d = "") => {
  results.push({ n, p: !!p, d: String(d) });
  console.log(`${p ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`);
};

// Source checks
const safe = readFileSync(join(root, "src/components/safe-image.tsx"), "utf8");
ok("SafeImage component", /export function SafeImage/.test(safe) && /normalizeImageUrl/.test(safe));
const authDir = join(root, "src/routes/_authenticated");
for (const f of readdirSync(authDir)) {
  if (!/\.(tsx|ts)$/.test(f)) continue;
  if (!/markets|event\.|market\.|reward-engine/.test(f)) continue;
  const t = readFileSync(join(authDir, f), "utf8");
  if (/SafeImage|safe-image/.test(t) || f.includes("reward")) {
    ok(`${f} SafeImage or skip`, true);
  }
}
ok("markets uses SafeImage", /SafeImage/.test(readFileSync(join(authDir, "markets.tsx"), "utf8")));
ok(
  "event uses SafeImage",
  /SafeImage/.test(readFileSync(join(authDir, "event.$slug.tsx"), "utf8")),
);
ok(
  "market detail uses SafeImage",
  /SafeImage/.test(readFileSync(join(authDir, "market.$id.tsx"), "utf8")),
);

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
const user = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY,
  { auth: { persistSession: false } },
);
const EMAIL = "learner@polyboot.test";
const PASS = "LearnPoly123!";
let userId = null;
for (let p = 1; p <= 8; p++) {
  const { data } = await admin.auth.admin.listUsers({ page: p, perPage: 200 });
  const f = (data?.users || []).find((u) => (u.email || "").toLowerCase() === EMAIL);
  if (f) {
    userId = f.id;
    break;
  }
  if ((data?.users || []).length < 200) break;
}
await admin.auth.admin.updateUserById(userId, { password: PASS, email_confirm: true });
const { data: login } = await user.auth.signInWithPassword({ email: EMAIL, password: PASS });
const session = login?.session;
ok("auth", !!session);

try {
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const projectRef = (env.SUPABASE_URL || "").replace(/^https?:\/\//, "").split(".")[0];
    await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.evaluate(
      ({ key, sess }) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            access_token: sess.access_token,
            refresh_token: sess.refresh_token,
            expires_at: sess.expires_at,
            expires_in: sess.expires_in,
            token_type: sess.token_type,
            user: sess.user,
          }),
        );
        localStorage.setItem("trading-mode-v2", "paper");
      },
      { key: `sb-${projectRef}-auth-token`, sess: session },
    );

    for (const path of ["/markets", "/", "/engine", "/wallets"]) {
      await page.goto(`${APP}${path}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForTimeout(path === "/markets" ? 4000 : 2200);
      const body = await page.locator("body").innerText();
      ok(`${path} no crash`, !/didn't load|Something went wrong/i.test(body));
      const broken = await page.evaluate(() =>
        [...document.querySelectorAll("img")]
          .filter((i) => i.src && i.complete && i.naturalWidth === 0)
          .map((i) => i.src.slice(0, 90)),
      );
      ok(`${path} no broken imgs`, broken.length === 0, broken.slice(0, 2).join(" | "));
    }

    await page.goto(`${APP}/markets`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(3500);
    const n = await page.locator("a[href*='/event/']").count();
    ok("markets event links", n > 0, `n=${n}`);
    if (n > 0) {
      await page.locator("a[href*='/event/']").first().click();
      await page.waitForTimeout(3000);
      const body = await page.locator("body").innerText();
      ok("event loads", !/didn't load/i.test(body) && body.length > 80);
      const broken = await page.evaluate(
        () =>
          [...document.querySelectorAll("img")].filter(
            (i) => i.src && i.complete && i.naturalWidth === 0,
          ).length,
      );
      ok("event no broken imgs", broken === 0, `broken=${broken}`);
      ok("event paper ticket UI", /Paper|Trade|Buy|Sell|cash/i.test(body));
    }

    mkdirSync(join(root, "scripts/out"), { recursive: true });
    await page
      .screenshot({ path: join(root, "scripts/out/e2e-img-check.png"), fullPage: true })
      .catch(() => {});
  } finally {
    await browser.close().catch(() => {});
  }
} catch (e) {
  ok("playwright", false, e.message);
}

const failed = results.filter((r) => !r.p).length;
console.log(`\nE2E: ${results.length - failed}/${results.length} passed`);
writeFileSync(join(root, "scripts/out/e2e-img-check.json"), JSON.stringify({ ok: failed === 0, results }, null, 2));
process.exit(failed ? 1 : 0);
