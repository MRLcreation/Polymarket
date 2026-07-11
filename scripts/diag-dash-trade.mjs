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

const admin = createClient(env.SUPABASE_URL || env.VITE_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const email = "learner@polyboot.test";
let userId = null;
for (let page = 1; page <= 10; page++) {
  const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
  const found = (data.users || []).find((u) => (u.email || "").toLowerCase() === email);
  if (found) {
    userId = found.id;
    break;
  }
  if ((data.users || []).length < 200) break;
}

const { data: wallets, error: wErr } = await admin
  .from("wallets")
  .select("id,label,paper_mode,status,balance_usdc,encrypted_private_key")
  .eq("user_id", userId)
  .eq("status", "active");

const ids = (wallets || []).map((w) => w.id);
const { data: settings, error: sErr } = await admin
  .from("strategy_settings")
  .select("wallet_id,mode,engine_running")
  .in("wallet_id", ids);

const paper = (wallets || []).filter((w) => w.paper_mode);
const live = (wallets || []).filter((w) => !w.paper_mode);
const running = (settings || []).filter((s) => s.engine_running);

// health
let health = null;
try {
  const r = await fetch((env.APP_HOST || "http://localhost:8080").replace(/\/$/, "") + "/api/public/health");
  health = await r.json();
} catch (e) {
  health = { error: e.message };
}

console.log(
  JSON.stringify(
    {
      ok: !wErr && !sErr,
      userId,
      health,
      paperWallets: paper.map((w) => ({
        label: w.label,
        cash: Number(w.balance_usdc),
        hasKey: !!w.encrypted_private_key,
        engine: (settings || []).find((s) => s.wallet_id === w.id) || null,
      })),
      liveWallets: live.map((w) => ({
        label: w.label,
        cash: Number(w.balance_usdc),
        hasKey: !!w.encrypted_private_key,
        engine: (settings || []).find((s) => s.wallet_id === w.id) || null,
      })),
      enginesRunning: running.length,
      errors: { wallets: wErr?.message || null, settings: sErr?.message || null },
      tip:
        running.length === 0
          ? "No engines running — Dashboard Start Bot (Paper mode) or re-run paper-dn-72h-start.mjs"
          : "Engines ON — open Dashboard with header Paper mode; keep tab open for autopilot ticks",
    },
    null,
    2,
  ),
);
