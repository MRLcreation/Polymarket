import { createHmac } from "crypto";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };
for (const line of readFileSync(join(root, ".env"), "utf8").split(/\r?\n/)) {
  if (!line || line.startsWith("#") || !line.includes("=")) continue;
  const i = line.indexOf("=");
  const k = line.slice(0, i).trim();
  let v = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  if (env[k] == null) env[k] = v;
}
const app = "http://localhost:8080";

const r1 = await fetch(app + "/api/public/sync-rewards");
console.log("sync-rewards GET", r1.status, (await r1.text()).slice(0, 250));

const body = JSON.stringify({
  wallet_address: "0x0000000000000000000000000000000000000001",
  version: "e2e",
});
const sig = createHmac("sha256", env.POLYMARKET_WORKER_SECRET)
  .update(body)
  .digest("hex");
const r2 = await fetch(app + "/api/public/heartbeat", {
  method: "POST",
  headers: { "content-type": "application/json", "x-worker-signature": sig },
  body,
});
console.log("heartbeat signed", r2.status, (await r2.text()).slice(0, 250));
