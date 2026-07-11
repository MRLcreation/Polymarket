import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { chromium } from "playwright";

const env = Object.fromEntries(
  readFileSync(".env", "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);
const APP = "http://localhost:8080";
const pub = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false },
});
const { data: login } = await pub.auth.signInWithPassword({
  email: "learner@polyboot.test",
  password: "LearnPoly123!",
});
const session = login.session;
const ref = (env.SUPABASE_URL || "").match(/https?:\/\/([^.]+)/)?.[1] || "supabase";
const storageKey = `sb-${ref}-auth-token`;

const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded" });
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
await page.goto(`${APP}/engine`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(4500);
await page.evaluate(() => {
  window.confirm = () => true;
});

const cancel = page.getByRole("button", { name: /Cancel orders|^Cancel$/i }).first();
const kill = page.getByRole("button", { name: /Kill switch|^Kill$/i }).first();
console.log("cancel", await cancel.count(), "enabled", await cancel.isEnabled().catch(() => false));
console.log("kill", await kill.count());
if (await cancel.count()) {
  await cancel.click();
  await page.waitForTimeout(1200);
  console.log("cancel click OK");
}
if (await kill.count()) {
  await kill.click();
  await page.waitForTimeout(1200);
  console.log("kill click OK");
}

await page.evaluate(() => localStorage.setItem("trading-mode-v2", "live"));
await page.goto(`${APP}/engine`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3500);
const ticket = page.getByRole("tab", { name: /Ticket/i }).first();
if (await ticket.count()) {
  await ticket.click();
  await page.waitForTimeout(2000);
}
const place = page.getByRole("button", { name: /Place/i }).first();
console.log("live place", await place.count(), "enabled", await place.isEnabled().catch(() => false));
const body = await page.locator("body").innerText();
console.log("live wallet text", /my wallet|Live only|No live/i.test(body));
await browser.close();
console.log("DONE");
