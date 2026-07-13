import { readFileSync, existsSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import pg from "pg";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
function loadEnv() {
  const env = { ...process.env };
  for (const f of [".env"]) {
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
const c = new pg.Client({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await c.connect();
const r = await c.query("select pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='fill_trade_and_settle' limit 1");
const def = r.rows[0]?.def || "";
writeFileSync(join(root, "scripts/fill_trade_def.txt"), def);
const checks = {
  sell_pnl_avg: /avg_entry|avg entry|entry_price|avg_cost/i.test(def) && /SELL/i.test(def),
  reopen_open: /status\s*=\s*'open'/i.test(def) && /closed_at\s*=\s*NULL/i.test(def),
  prefer_open: /status\s*=\s*'open'|FOR UPDATE|prefer.*open|open row/i.test(def),
  close_qty0: /qty\s*=\s*0|quantity\s*=\s*0|size\s*=\s*0|closed/i.test(def),
};
console.log(JSON.stringify({ len: def.length, checks, sample: def.slice(0, 200) }, null, 2));
// wallet baseline
const w = await c.query(`select label, balance_usdc, paper_mode, status from wallets w join profiles p on p.id=w.user_id join auth.users u on u.id=p.id where u.email='chainforge.app@gmail.com' order by label`);
// try simpler
const w2 = await c.query(`select w.label, w.balance_usdc, w.paper_mode, w.status from wallets w where paper_mode=true order by label limit 10`);
console.log("wallets", w2.rows);
const audit = await c.query(`
  select count(*) as profiles from profiles;
`);
console.log("profiles", audit.rows);
await c.end();
