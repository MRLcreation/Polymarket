import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
function loadEnv() {
  const env = { ...process.env };
  for (const f of [".env.local", ".env"]) {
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
const client = new pg.Client({
  connectionString: env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();
const cols = await client.query(
  `select column_name, data_type, udt_name from information_schema.columns where table_schema='public' and table_name='strategy_settings' order by ordinal_position`,
);
console.log("COLUMNS", JSON.stringify(cols.rows, null, 2));
const sample = await client.query("select * from strategy_settings limit 3");
console.log("SAMPLE", JSON.stringify(sample.rows, null, 2));

// Enums
const enums = await client.query(`
  select t.typname, e.enumlabel
  from pg_type t
  join pg_enum e on t.oid = e.enumtypid
  join pg_namespace n on n.oid = t.typnamespace
  where n.nspname = 'public'
  order by t.typname, e.enumsortorder
`);
console.log("ENUMS", JSON.stringify(enums.rows, null, 2));

// Count critical pieces again
const counts = await client.query(`
  select
    (select count(*) from wallets) as wallets,
    (select count(*) from profiles) as profiles,
    (select count(*) from strategy_settings) as strategy_settings,
    (select count(*) from user_roles) as user_roles
`);
console.log("COUNTS", counts.rows[0]);

const modes = await client.query(`select mode, engine_running, count(*) from strategy_settings group by 1,2`);
console.log("MODES", modes.rows);

await client.end();
