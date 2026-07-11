import { chromium } from "playwright";
import { readFileSync, writeFileSync, copyFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const json = JSON.parse(
  readFileSync(resolve(root, "scripts/out/client-delivery-e2e.json"), "utf8"),
);
const md = readFileSync(
  resolve(root, "scripts/out/CLIENT-DELIVERY-VERIFICATION.md"),
  "utf8",
);

const pages = (json.pageReport || [])
  .map(
    (p) =>
      `<tr><td>${p.name}</td><td><code>${p.path}</code></td><td class="${p.pass ? "pass" : "fail"}">${p.pass ? "PASS" : "FAIL"}</td></tr>`,
  )
  .join("\n");

const fails = (json.results || [])
  .filter((r) => !r.pass)
  .map((r) => `<li><strong>${r.name}</strong>: ${r.detail}</li>`)
  .join("\n");

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>PolyBoot Client Delivery Verification</title>
<style>
  body { font-family: "Segoe UI", system-ui, sans-serif; font-size: 10.5pt; line-height: 1.45; color: #111; margin: 0; padding: 20px 24px; }
  h1 { font-size: 18pt; margin: 0 0 8px; border-bottom: 2px solid #0f172a; padding-bottom: 8px; }
  h2 { font-size: 12.5pt; margin: 18px 0 8px; color: #0f172a; border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; }
  .banner { background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 12px 14px; margin: 12px 0 16px; }
  .pass { color: #166534; font-weight: 700; }
  .fail { color: #b91c1c; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; font-size: 9pt; margin: 8px 0 14px; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 7px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; }
  code { background: #f1f5f9; padding: 1px 4px; border-radius: 3px; font-size: 8.5pt; }
  ul { margin: 6px 0; padding-left: 1.2em; }
  .muted { color: #64748b; font-size: 9pt; margin-top: 20px; }
</style>
</head>
<body>
  <h1>PolyBoot — Full Application Verification</h1>
  <div class="banner">
    <div class="pass">${json.verdict}</div>
    <div style="margin-top:6px">
      Automated checks: <strong>${json.summary.pass}/${json.summary.total}</strong> ·
      Pages: <strong>${json.summary.pagePass}/${json.summary.pagePass + json.summary.pageFail}</strong><br/>
      Generated: ${json.generatedAt}<br/>
      App: ${json.app} · Learner: ${json.learner}
    </div>
  </div>

  <h2>1. Page matrix (Playwright)</h2>
  <table>
    <thead><tr><th>Page</th><th>Path</th><th>Status</th></tr></thead>
    <tbody>${pages}</tbody>
  </table>

  <h2>2. Auth &amp; Admin</h2>
  <ul>
    <li>Auth page loads (email + password)</li>
    <li>Authenticated app routes load for learner session</li>
    <li>Admin dashboard / users / activity / settings load (admin role granted for test)</li>
    <li>Unauthenticated <code>/wallets</code> redirects to <code>/auth</code></li>
  </ul>

  <h2>3. Data plane</h2>
  <ul>
    <li>Wallets (paper + live key) present</li>
    <li>wallet_transactions + positions readable</li>
    <li>Encryption key configured</li>
    <li>Public health API healthy</li>
  </ul>

  <h2>4. Prior deep domain E2Es (available scripts)</h2>
  <ul>
    <li>Wallets full system + transactions</li>
    <li>Markets speed + cards + event trade UI</li>
    <li>Withdrawals realtime + wallet wiring</li>
    <li>Risk center + kill switch</li>
    <li>Market trade paper buy/sell</li>
  </ul>

  <h2>5. Known non-blockers (ops)</h2>
  <ul>
    ${(json.notes || []).map((n) => `<li>${n}</li>`).join("\n")}
  </ul>

  <h2>6. FAIL list</h2>
  ${fails ? `<ul>${fails}</ul>` : "<p class=\"pass\">None — all automated checks passed.</p>"}

  <h2>7. Client handoff</h2>
  <ol>
    <li>Deliver folder: <code>poly ( Last work )</code></li>
    <li>Do <strong>not</strong> ship live <code>.env</code> with service_role in public repos — use <code>.env.example</code></li>
    <li><code>npm install</code> → <code>npm run dev</code> → <code>http://localhost:8080</code></li>
    <li>Configure Supabase + <code>WALLET_ENCRYPTION_KEY</code> (backup offline)</li>
    <li>Run schema SQL if new environment</li>
  </ol>

  <p class="muted">PolyBoot / Polymarket Liquidity Suite · Client delivery verification · Full source automated QA</p>
</body>
</html>`;

const htmlPath = resolve(root, "scripts/out/client-delivery-report.html");
const pdfPath = resolve(root, "scripts/out/PolyBoot-Client-Delivery-Verification.pdf");
writeFileSync(htmlPath, html);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto("file:///" + htmlPath.replace(/\\/g, "/"), { waitUntil: "load" });
await page.pdf({
  path: pdfPath,
  format: "A4",
  printBackground: true,
  margin: { top: "12mm", bottom: "12mm", left: "12mm", right: "12mm" },
});
await browser.close();

copyFileSync(pdfPath, "C:/Users/mrlcr/Downloads/PolyBoot-Client-Delivery-Verification.pdf");
copyFileSync(
  resolve(root, "scripts/out/CLIENT-DELIVERY-VERIFICATION.md"),
  "C:/Users/mrlcr/Downloads/PolyBoot-CLIENT-DELIVERY-VERIFICATION.md",
);
console.log("Wrote", pdfPath);
console.log("Copied to Downloads");
