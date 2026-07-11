/**
 * Mobile layout audit — 390×844 viewport
 * Flags horizontal overflow / cropped content on every main page.
 *
 * Usage: node scripts/e2e-mobile-layout.mjs
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { resolve, dirname } from "path";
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
const outDir = resolve(root, "scripts", "out", "mobile");
mkdirSync(outDir, { recursive: true });

const PAGES = [
  { path: "/", name: "dashboard" },
  { path: "/engine", name: "engine" },
  { path: "/markets", name: "markets" },
  { path: "/strategy", name: "strategy" },
  { path: "/risk", name: "risk" },
  { path: "/copy-trading", name: "copy-trading" },
  { path: "/reward-engine", name: "reward-engine" },
  { path: "/profile", name: "profile" },
  { path: "/wallets", name: "wallets" },
  { path: "/withdrawals", name: "withdrawals" },
  { path: "/rewards", name: "rewards" },
  { path: "/analytics", name: "analytics" },
  { path: "/diagnostics", name: "diagnostics" },
  { path: "/architecture", name: "architecture" },
  { path: "/modules", name: "modules" },
  { path: "/roadmap", name: "roadmap" },
];

const results = [];
function rec(name, pass, detail = "", extra = {}) {
  results.push({ name, pass: !!pass, detail: String(detail ?? ""), ...extra });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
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
  u = c.user;
} else {
  await admin.auth.admin.updateUserById(u.id, { password: PASS, email_confirm: true });
}
const { data: login, error: le } = await pub.auth.signInWithPassword({
  email: EMAIL,
  password: PASS,
});
if (le || !login.session) {
  console.error("login failed", le?.message);
  process.exit(1);
}
const session = login.session;
const ref = (env.SUPABASE_URL || "").match(/https?:\/\/([^.]+)/)?.[1] || "supabase";
const storageKey = `sb-${ref}-auth-token`;

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1",
});
const page = await context.newPage();

await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.evaluate(
  ({ storageKey, session }) => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_at: session.expires_at,
        expires_in: session.expires_in,
        token_type: "bearer",
        user: session.user,
      }),
    );
    localStorage.setItem("trading-mode-v2", "paper");
  },
  { storageKey, session },
);

for (const p of PAGES) {
  try {
    await page.goto(`${APP}${p.path}`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2200);

    const metrics = await page.evaluate(() => {
      const doc = document.documentElement;
      const body = document.body;
      const scrollW = Math.max(doc.scrollWidth, body?.scrollWidth ?? 0);
      const clientW = doc.clientWidth;
      const overflowX = scrollW - clientW;

      // Elements wider than viewport
      const offenders = [];
      const all = document.querySelectorAll("main *, header *, [data-slot]");
      const limit = Math.min(all.length, 800);
      for (let i = 0; i < limit; i++) {
        const el = all[i];
        if (!(el instanceof HTMLElement)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        // Cropped outside right edge significantly
        if (r.right > clientW + 2) {
          const tag = el.tagName.toLowerCase();
          const cls = (el.className && String(el.className).slice(0, 80)) || "";
          offenders.push({
            tag,
            cls,
            right: Math.round(r.right),
            width: Math.round(r.width),
            overflow: Math.round(r.right - clientW),
          });
        }
      }
      // Sort worst first, unique by tag+cls
      offenders.sort((a, b) => b.overflow - a.overflow);
      const seen = new Set();
      const top = [];
      for (const o of offenders) {
        const k = o.tag + o.cls;
        if (seen.has(k)) continue;
        seen.add(k);
        top.push(o);
        if (top.length >= 6) break;
      }

      return {
        clientW,
        scrollW,
        overflowX,
        offenders: top,
        hasHScroll: scrollW > clientW + 1,
      };
    });

    // Subpixel/blur decoration may add 1–3px; flag real layout bugs only
    const pass = metrics.overflowX <= 4;
    rec(
      p.name,
      pass,
      pass
        ? `ok vw=${metrics.clientW}`
        : `overflowX=${metrics.overflowX} scrollW=${metrics.scrollW}`,
      { path: p.path, metrics },
    );

    await page.screenshot({
      path: resolve(outDir, `${p.name}.png`),
      fullPage: true,
    });
  } catch (e) {
    rec(p.name, false, e.message, { path: p.path });
  }
}

await browser.close();

const fail = results.filter((r) => !r.pass);
const passN = results.filter((r) => r.pass).length;
console.log(`\nPASS=${passN} FAIL=${fail.length} TOTAL=${results.length}`);
console.log(
  fail.length === 0
    ? "\n>>> MOBILE LAYOUT: NO HORIZONTAL OVERFLOW DETECTED\n"
    : "\n>>> MOBILE LAYOUT: FIX OVERFLOW PAGES\n",
);
if (fail.length) {
  for (const r of fail) {
    console.log(`  · ${r.name}: ${r.detail}`);
    const offs = r.metrics?.offenders ?? [];
    for (const o of offs.slice(0, 3)) {
      console.log(`      <${o.tag} class="${o.cls}"> +${o.overflow}px`);
    }
  }
}

writeFileSync(
  resolve(outDir, "mobile-layout-report.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2),
);
console.log("Wrote scripts/out/mobile/mobile-layout-report.json");
process.exit(fail.length ? 1 : 0);
