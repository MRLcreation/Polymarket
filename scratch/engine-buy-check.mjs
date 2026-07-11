import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { chromium } from "playwright";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = "C:/Users/mrlcr/Downloads/poly ( Last work )";
const APP = "http://localhost:8080";
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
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

const email = "learner@polyboot.test";
const password = "Learn123456!";

const { data: list } = await admin.auth.admin.listUsers({ perPage: 200 });
const u = list?.users?.find((x) => x.email === email);
if (!u) throw new Error("learner user not found");
await admin.auth.admin.updateUserById(u.id, { password });

const { data: walletsBefore } = await admin
  .from("wallets")
  .select("id,label,balance_usdc,paper_mode,status")
  .eq("user_id", u.id)
  .eq("paper_mode", true)
  .eq("status", "active")
  .order("balance_usdc", { ascending: false })
  .limit(1);
const paperWallet = walletsBefore?.[0];
if (!paperWallet) throw new Error("no active paper wallet for learner");
console.log("Paper wallet before:", paperWallet.label, "$" + Number(paperWallet.balance_usdc).toFixed(2));

const { data: logsBefore } = await admin
  .from("system_logs")
  .select("id, created_at")
  .order("created_at", { ascending: false })
  .limit(1);
const lastLogId = logsBefore?.[0]?.id ?? null;

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (err) => pageErrors.push(String(err?.message || err)));

await page.goto(`${APP}/auth`, { waitUntil: "domcontentloaded", timeout: 60_000 });
await page.waitForTimeout(600);
await page.locator('input[type="email"]').first().fill(email);
await page.locator('input[type="password"]').first().fill(password);
await page.locator('button[type="submit"]').first().click();
await page.waitForTimeout(2500);

await page.goto(`${APP}/engine`, { waitUntil: "domcontentloaded", timeout: 60_000 });
await page.waitForTimeout(2500);

const headerBalanceBefore = await page.locator("header, [class*='PageHeader'], body").first().innerText().catch(() => "");
const balMatch = (await page.locator("text=/\\$[0-9]/").first().innerText().catch(() => "")) || "";
console.log("Engine page loaded. Sample balance text near header:", balMatch);

await page.getByRole("tab", { name: /manual/i }).click().catch(() => {});
await page.waitForTimeout(800);

// Ensure BUY side + YES outcome selected (defaults), submit with default price/size
const placeBtn = page.getByRole("button", { name: /Place BUY order|Place SELL order/i });
await placeBtn.waitFor({ state: "visible", timeout: 15000 });
const enabled = await placeBtn.isEnabled();
console.log("Place order button enabled:", enabled);
if (enabled) {
  await placeBtn.click();
  await page.waitForTimeout(4000);
}

const toastText = await page.locator("[data-sonner-toast], [class*='toast']").first().innerText().catch(() => "(no toast captured)");
console.log("Toast after submit:", toastText);

await page.screenshot({ path: resolve(__dirname, "engine-after-buy.png"), fullPage: false }).catch(() => {});

await browser.close();

// Verify DB side effects
const { data: walletsAfter } = await admin
  .from("wallets")
  .select("id,label,balance_usdc")
  .eq("id", paperWallet.id)
  .single();
console.log("Paper wallet after:", walletsAfter?.label, "$" + Number(walletsAfter?.balance_usdc).toFixed(2));
console.log("Balance changed:", Number(walletsAfter?.balance_usdc) !== Number(paperWallet.balance_usdc));

const { data: newLogs } = await admin
  .from("system_logs")
  .select("id, component, level, message, created_at")
  .order("created_at", { ascending: false })
  .limit(5);
console.log("\nMost recent system_logs rows:");
for (const l of newLogs ?? []) console.log(` [${l.level}] ${l.component}: ${l.message}`);
console.log("\nNew log since before test:", (newLogs ?? []).some((l) => l.id !== lastLogId));

console.log("\nPage errors:", pageErrors);
