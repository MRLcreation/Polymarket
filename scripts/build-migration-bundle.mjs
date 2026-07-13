import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "supabase", "migrations");
const outDir = join(root, "scripts");
mkdirSync(outDir, { recursive: true });

const files = readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const parts = [
  "-- POLYBOOT FULL MIGRATION BUNDLE",
  `-- Generated ${new Date().toISOString()}`,
  `-- Files: ${files.length}`,
  "",
];

for (const f of files) {
  parts.push("", `-- ========== ${f} ==========`, "");
  parts.push(readFileSync(join(dir, f), "utf8").trimEnd(), "");
}

const out = parts.join("\n");
const outPath = join(outDir, "POLYBOOT_FULL_MIGRATION_BUNDLE.sql");
writeFileSync(outPath, out);
console.log(JSON.stringify({ ok: true, files: files.length, bytes: out.length, outPath }));
