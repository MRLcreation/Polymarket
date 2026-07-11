/**
 * Embed all guide screenshots as base64 data URIs so ONE HTML file
 * displays every image with no external folders or hosting.
 *
 * Usage: node scripts/embed-guide-images.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const screenDir = path.join(root, "scripts", "out", "guide-screens");

const sources = [
  path.join(root, "PolyBoot-Client-Operations-Guide.html"),
  path.join(root, "scripts", "out", "PolyBoot-Client-Operations-Guide.html"),
].filter((p) => fs.existsSync(p));

// Prefer regenerating from a clean template if only broken relative paths exist
let htmlPath = sources[0];
if (!htmlPath) {
  console.error("No HTML guide found. Run: node scripts/make-client-user-guide.mjs");
  process.exit(1);
}

let html = fs.readFileSync(htmlPath, "utf8");

// If already fully embedded, still re-run for any remaining file paths
const re = /src="(?:\.\/)?(?:scripts\/out\/)?guide-screens\/([a-z0-9-]+)\.png"/gi;

let count = 0;
let missing = 0;
html = html.replace(re, (_match, id) => {
  const file = path.join(screenDir, `${id}.png`);
  if (!fs.existsSync(file)) {
    console.warn("MISSING image:", id);
    missing++;
    return _match;
  }
  const b64 = fs.readFileSync(file).toString("base64");
  count++;
  console.log(`embed ${id}.png (${(b64.length / 1024).toFixed(0)} KB base64)`);
  return `src="data:image/png;base64,${b64}"`;
});

// Banner for recipients
if (!html.includes("Self-contained file:")) {
  html = html.replace(
    '<div class="wrap">',
    `<div class="wrap">
  <div class="ops" style="margin-bottom:16px"><b>Self-contained file:</b> All screenshots are embedded inside this HTML. Send this single file only — images display without folders, CDN, or internet hosting.</div>`,
  );
}

const outputs = [
  path.join(root, "PolyBoot-Client-Operations-Guide.html"),
  path.join(root, "PolyBoot-Client-Operations-Guide-SINGLE.html"),
  path.join(root, "scripts", "out", "PolyBoot-Client-Operations-Guide.html"),
];

for (const out of outputs) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html, "utf8");
}

const sz = fs.statSync(outputs[0]).size;
console.log("\nEmbedded:", count, "images | Missing:", missing);
console.log("Size:", (sz / 1024 / 1024).toFixed(2), "MB");
console.log("Send this ONE file to client:");
console.log(" ", outputs[0]);
console.log(" ", outputs[1], "(same content, clear name)");
