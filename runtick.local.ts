// READ-ONLY: decisive check with the CORRECT restart boundary (16:32:09 UTC).
import { readFileSync, existsSync } from "fs";
for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[k] == null) process.env[k] = v;
  }
}
const { supabaseAdmin: sb } = await import("./src/integrations/supabase/client.server");

const RESTART = "2026-07-20T16:32:09.000Z";
console.log(`\nrestart(UTC) = ${RESTART}   now(UTC) = ${new Date().toISOString()}`);

const bucket = async (label: string, like: string) => {
  const { data } = await sb
    .from("orders")
    .select("client_order_id,created_at")
    .eq("paper", true)
    .like("client_order_id", like)
    .order("created_at", { ascending: false })
    .limit(100);
  const after = (data ?? []).filter((o) => String(o.created_at) > RESTART);
  const before = (data ?? []).filter((o) => String(o.created_at) <= RESTART);
  console.log(`\n  ${label}`);
  console.log(`    total=${data?.length ?? 0}  before=${before.length}  AFTER=${after.length}`);
  for (const o of after.slice(0, 4)) console.log(`      AFTER: ${o.created_at}  ${o.client_order_id}`);
  if (before[0]) console.log(`      newest before: ${before[0].created_at}`);
};

await bucket("exit-broken* (the deleted flatten)", "%exit-broken%");
await bucket("merge-* (new path)", "%merge-%");
await bucket("flat-orphan-* (orphan stop, still legitimate)", "%flat-orphan%");
await bucket("exitY/exitN (set arb exit)", "%simple-exit%");

console.log("\n=== SELL trades since restart ===");
{
  const { data } = await sb
    .from("trades")
    .select("side,price,size,pnl,executed_at")
    .eq("paper", true)
    .eq("side", "SELL")
    .gt("executed_at", RESTART)
    .order("executed_at", { ascending: false });
  let mergePnl = 0;
  let sellLoss = 0;
  for (const t of data ?? []) {
    const isMerge = Math.abs(Number(t.price) - 0.5) < 1e-9;
    if (isMerge) mergePnl += Number(t.pnl ?? 0);
    else sellLoss += Math.min(0, Number(t.pnl ?? 0));
    console.log(
      `    ${isMerge ? "MERGE" : "SELL "} ${Number(t.size).toFixed(1)} @ $${Number(t.price).toFixed(3)} ` +
        `pnl ${Number(t.pnl ?? 0) >= 0 ? "+" : ""}$${Number(t.pnl ?? 0).toFixed(4)}  ${t.executed_at}`,
    );
  }
  console.log(`  merge pnl since restart: ${mergePnl >= 0 ? "+" : ""}$${mergePnl.toFixed(4)}`);
  console.log(`  non-merge sell losses:   $${sellLoss.toFixed(4)}`);
}
console.log("");
