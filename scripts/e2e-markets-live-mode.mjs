/**
 * Markets page Live mode E2E — real wallet strip + live trade CTAs
 * Usage: node scripts/e2e-markets-live-mode.mjs
 */
import "./net-compat.mjs";
import { createClient } from "@supabase/supabase-js";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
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
const APP = (process.env.APP_HOST || "http://localhost:8080").replace(/\/$/, "");
const EMAIL = "learner@polyboot.test";
const PASS = "LearnPoly123!";
const results = [];
const ok = (n, p, d = "") => {
  results.push({ n, p: !!p, d });
  console.log(`${p ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`);
};

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
const user = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY,
  { auth: { persistSession: false } },
);

let userId = null;
for (let page = 1; page <= 8; page++) {
  const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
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
ok("Sign-in", !!session);

const src = readFileSync(join(root, "src/routes/_authenticated/markets.tsx"), "utf8");
ok("markets uses useTradingMode", /useTradingMode/.test(src));
ok("markets uses getMyTradingWallet", /getMyTradingWallet/.test(src));
ok("markets wallet query uses mode", /queryKey:\s*\["trading-wallet",\s*mode\]/.test(src));
ok("EventCard Live/Paper labels", /tradeLabel|isPaper/.test(src));

const msrc = readFileSync(join(root, "src/routes/_authenticated/market.$id.tsx"), "utf8");
ok("market detail placeLive when live", /if \(isPaper\)[\s\S]*placePaper[\s\S]*placeLive/.test(msrc));
ok("market detail blocks wrong mode wallet", /Header is Live/.test(msrc));
ok("market detail shows wallet strip", /Live wallet|Paper wallet/.test(msrc));

const esrc = readFileSync(join(root, "src/routes/_authenticated/event.$slug.tsx"), "utf8");
ok("event trade uses header isPaper", /isPaper\s*\?\s*await submitPaperTrade|const res = isPaper/.test(esrc));
ok("event mode wallets filter", /modeWallets|paper_mode === isPaper/.test(esrc));

try {
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const projectRef = (env.SUPABASE_URL || "").replace(/^https?:\/\//, "").split(".")[0];
    const storageKey = `sb-${projectRef}-auth-token`;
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
        localStorage.setItem("trading-mode-v2", "live");
      },
      { key: storageKey, sess: session },
    );
    await page.goto(`${APP}/markets`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(4000);
    const body = await page.locator("body").innerText();
    ok("Markets no crash", !/didn't load|Something went wrong/i.test(body));
    ok("Shows Live · header", /Live\s*·\s*header/i.test(body));
    ok("Shows live free cash or wallet", /Live free cash|my wallet|\$/i.test(body));
    ok("Shows Live Yes / Live trade", /Live Yes|Live No|Live outcomes/i.test(body));

    const link = page.locator("a[href*='/event/']").first();
    if ((await link.count()) > 0) {
      await link.click();
      await page.waitForTimeout(3000);
      const eb = await page.locator("body").innerText();
      ok("Event from markets Live mode", /Live · header|Live cash|real CLOB/i.test(eb));
    } else {
      ok("Event links present", false, "none");
    }
    mkdirSync(join(root, "scripts/out"), { recursive: true });
    await page.screenshot({ path: join(root, "scripts/out/markets-live-mode.png"), fullPage: true }).catch(() => {});
  } finally {
    await browser.close().catch(() => {});
  }
} catch (e) {
  ok("Playwright markets live", false, e.message);
}

const failed = results.filter((r) => !r.p).length;
console.log(`\nMarkets live E2E: ${results.length - failed}/${results.length} passed`);
writeFileSync(
  join(root, "scripts/out/markets-live-mode-e2e.json"),
  JSON.stringify({ ok: failed === 0, results }, null, 2),
);
process.exit(failed ? 1 : 0);
