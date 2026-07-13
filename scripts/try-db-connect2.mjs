import pg from "pg";

// User must set DB_PASSWORD env for success
const pw = process.env.DB_PASSWORD || process.argv[2] || "";
const ref = "alzgcwmsjgkzxnpwudvd";
const hosts = [
  `db.${ref}.supabase.co`,
  `aws-0-ap-southeast-1.pooler.supabase.com`,
  `aws-1-ap-southeast-1.pooler.supabase.com`,
  `aws-0-ap-southeast-1.pooler.supabase.com`,
];

if (!pw) {
  console.log("Usage: node scripts/try-db-connect2.mjs YOUR_DB_PASSWORD");
  console.log("Or: $env:DB_PASSWORD='...'; node scripts/try-db-connect2.mjs");
}

const passwords = pw
  ? [pw]
  : [
      // last known attempts (will fail if wrong)
    ];

if (!passwords.length) process.exit(2);

for (const host of hosts) {
  for (const user of host.includes("pooler")
    ? [`postgres.${ref}`, "postgres"]
    : ["postgres"]) {
    for (const port of host.includes("pooler") ? [6543, 5432] : [5432]) {
      for (const password of passwords) {
        const u = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/postgres`;
        const c = new pg.Client({
          connectionString: u,
          ssl: { rejectUnauthorized: false },
          connectionTimeoutMillis: 12000,
        });
        try {
          await c.connect();
          console.log("CONNECTED", u.replace(/:([^:@/]+)@/, ":***@"));
          const tables = await c.query(
            `select table_name from information_schema.tables where table_schema='public' order by 1`,
          );
          console.log("tables", tables.rows.map((r) => r.table_name));
          await c.end();
          process.exit(0);
        } catch (e) {
          console.log("fail", host, user, port, e.code || "", String(e.message).slice(0, 100));
        }
      }
    }
  }
}
process.exit(2);
