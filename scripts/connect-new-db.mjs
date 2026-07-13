import pg from "pg";
import { createClient } from "@supabase/supabase-js";

const ref = "nhmxkyucyaticfmqatnp";
const pw = process.env.DB_PASSWORD || "4p9L6xbYGGR9GpCv";
const urlApi = "https://nhmxkyucyaticfmqatnp.supabase.co";
const svc =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5obXhreXVjeWF0aWNmbXFhdG5wIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc4MzkxODk5NSwiZXhwIjoyMDk5NDk0OTk1fQ.51ffCxbTSW4MTMHGsGln44MEk206CnMdE9Qc9XRNVMI";
const pub = "sb_publishable_nRQzVe1r-qCwWTUih6Ljng_7iqh2SzY";
const secret = "sb_secret_Vom-HoPEaET6101wfI3JOg_rSUra0iQ";

console.log("=== API probe ===");
for (const [name, key] of [
  ["jwt_service", svc],
  ["sb_secret", secret],
  ["publishable", pub],
]) {
  try {
    const r = await fetch(urlApi + "/rest/v1/", {
      headers: { apikey: key, Authorization: "Bearer " + key },
    });
    const t = await r.text();
    console.log(name, "rest", r.status, t.slice(0, 80).replace(/\n/g, " "));
  } catch (e) {
    console.log(name, "rest ERR", e.message);
  }
}

const admin = createClient(urlApi, svc, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: users, error: uErr } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
console.log("listUsers jwt", uErr?.message || "ok count=" + (users?.users?.length ?? 0));

const admin2 = createClient(urlApi, secret, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: users2, error: uErr2 } = await admin2.auth.admin.listUsers({ page: 1, perPage: 1 });
console.log("listUsers secret", uErr2?.message || "ok count=" + (users2?.users?.length ?? 0));

console.log("=== PG probe ===");
const regions = [
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-northeast-1",
  "us-east-1",
  "us-west-1",
  "us-west-2",
  "eu-central-1",
  "eu-west-1",
  "eu-west-2",
  "sa-east-1",
];
const hosts = [
  `db.${ref}.supabase.co`,
  ...regions.flatMap((r) => [
    `aws-0-${r}.pooler.supabase.com`,
    `aws-1-${r}.pooler.supabase.com`,
  ]),
];

for (const host of hosts) {
  const usersList = host.includes("pooler")
    ? [`postgres.${ref}`, "postgres"]
    : ["postgres"];
  for (const user of usersList) {
    for (const port of host.includes("pooler") ? [6543, 5432] : [5432]) {
      const u = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(pw)}@${host}:${port}/postgres`;
      const c = new pg.Client({
        connectionString: u,
        ssl: { rejectUnauthorized: false },
        connectionTimeoutMillis: 6000,
      });
      try {
        await c.connect();
        console.log("CONNECTED", u.replace(/:([^:@/]+)@/, ":***@"));
        const r = await c.query("select current_database() db, current_user usr");
        console.log(r.rows[0]);
        await c.end();
        process.exit(0);
      } catch (e) {
        const msg = String(e.message);
        if (!msg.includes("ENOTFOUND") && !msg.includes("timeout") && !msg.includes("tenant")) {
          console.log("interesting", host, user, port, msg.slice(0, 100));
        }
      }
    }
  }
}
console.log("NO_PG");
process.exit(2);
