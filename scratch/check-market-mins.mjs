import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const { data, error } = await admin
  .from("markets")
  .select("name,midpoint,rewards_min_size,volume_24h,status,spread")
  .eq("status", "Active")
  .not("clob_token_id_yes", "is", null)
  .gte("midpoint", 0.01)
  .lte("midpoint", 0.95)
  .lte("spread", 0.05)
  .order("volume_24h", { ascending: false, nullsFirst: false })
  .limit(60);

if (error) {
  console.error(error);
  process.exit(1);
}

const rows = (data || [])
  .map((m) => {
    const min = Math.max(Number(m.rewards_min_size || 0), 5);
    const mid = Number(m.midpoint || 0.5) || 0.5;
    return {
      name: (m.name || "").slice(0, 48),
      mid,
      min,
      cost: min * mid,
      vol: Number(m.volume_24h || 0),
    };
  })
  .sort((a, b) => a.cost - b.cost);

console.log("cheapest 20 by min*mid among top-60 volume:");
for (const r of rows.slice(0, 20)) {
  console.log(
    `min=${String(r.min).padStart(5)} mid=${r.mid.toFixed(3)} cost=$${r.cost.toFixed(2).padStart(7)}  ${r.name}`,
  );
}
console.log(
  "count cost<=2:",
  rows.filter((r) => r.cost <= 2).length,
  "cost<=5:",
  rows.filter((r) => r.cost <= 5).length,
  "of",
  rows.length,
);
