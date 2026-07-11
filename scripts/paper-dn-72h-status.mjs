/**
 * Status snapshot for the 72h paper delta-neutral test.
 *   node scripts/paper-dn-72h-status.mjs
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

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

const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
const service = env.SUPABASE_SERVICE_ROLE_KEY;
const email = env.TEST_EMAIL || "learner@polyboot.test";
const runPath = resolve(root, "scripts/out/paper-dn-72h-run.json");
const run = existsSync(runPath) ? JSON.parse(readFileSync(runPath, "utf8")) : null;

const admin = createClient(url, service, {
  auth: { autoRefreshToken: false, persistSession: false },
});

let userId = run?.userId ?? null;
if (!userId) {
  for (let page = 1; page <= 15; page++) {
    const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    const found = (data.users || []).find((u) => (u.email || "").toLowerCase() === email.toLowerCase());
    if (found) {
      userId = found.id;
      break;
    }
    if ((data.users || []).length < 200) break;
  }
}

const { data: wallets } = await admin
  .from("wallets")
  .select("id,label,balance_usdc")
  .eq("user_id", userId)
  .eq("paper_mode", true)
  .eq("status", "active");
const ids = (wallets ?? []).map((w) => w.id);

const [{ data: settings }, { data: openOrders }, { data: recentFills }, { data: positions }] =
  await Promise.all([
    admin
      .from("strategy_settings")
      .select("wallet_id,mode,engine_running,entry_fill_secs,close_after_secs,updated_at")
      .in("wallet_id", ids),
    admin
      .from("orders")
      .select("id,status,side,outcome,price,size,created_at,strategy")
      .in("wallet_id", ids)
      .in("status", ["Pending", "Open", "PartiallyFilled"])
      .order("created_at", { ascending: false })
      .limit(20),
    admin
      .from("trades")
      .select("id,side,price,size,pnl,executed_at")
      .in("wallet_id", ids)
      .order("executed_at", { ascending: false })
      .limit(15),
    admin
      .from("positions")
      .select("id,quantity,avg_price,last_mark,outcome")
      .in("wallet_id", ids)
      .gt("quantity", 0),
  ]);

const cash = (wallets ?? []).reduce((a, w) => a + Number(w.balance_usdc ?? 0), 0);
const running = (settings ?? []).filter((s) => s.engine_running && s.mode === "delta_neutral").length;
const now = Date.now();
const endsAt = run?.endsAt ? new Date(run.endsAt).getTime() : null;
const startedAt = run?.startedAt ? new Date(run.startedAt).getTime() : null;
const hoursLeft = endsAt ? Math.max(0, (endsAt - now) / 3600_000) : null;
const hoursRun = startedAt ? Math.max(0, (now - startedAt) / 3600_000) : null;

const status = {
  ok: true,
  test: "paper-delta-neutral-72h",
  now: new Date().toISOString(),
  startedAt: run?.startedAt ?? null,
  endsAt: run?.endsAt ?? null,
  hoursRun: hoursRun != null ? +hoursRun.toFixed(2) : null,
  hoursLeft: hoursLeft != null ? +hoursLeft.toFixed(2) : null,
  enginesDnRunning: running,
  paperWallets: (wallets ?? []).map((w) => ({
    label: w.label,
    cash: Number(w.balance_usdc ?? 0),
    settings: (settings ?? []).find((s) => s.wallet_id === w.id) ?? null,
  })),
  cashTotal: cash,
  openOrders: (openOrders ?? []).length,
  openPositions: (positions ?? []).length,
  recentFills: (recentFills ?? []).slice(0, 8).map((t) => ({
    side: t.side,
    size: t.size,
    price: t.price,
    pnl: t.pnl,
    at: t.executed_at,
  })),
  tip:
    running === 0
      ? "No DN engines running — re-run paper-dn-72h-start.mjs or Start Bot on Dashboard (Paper)"
      : "Engines ON — keep worker-loop or browser paper autopilot alive for ticks",
};

console.log(JSON.stringify(status, null, 2));
