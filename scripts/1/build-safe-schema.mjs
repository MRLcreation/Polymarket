/**
 * Build scripts/schema-bundle-safe.sql for local Supabase free tier.
 * - Skips pg_cron / pg_net / cron.schedule (not required; app runs ticks itself)
 * - Makes realtime publication adds re-runnable
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migDir = path.join(root, "supabase", "migrations");

const skipFiles = new Set([
  "20260624055152_50cf3dc9-6a85-4cdf-bb90-9fb3ba40bc67.sql",
  "20260624060403_c708f543-13e5-42b5-87cd-b75820164824.sql",
  "20260624060431_80faf775-8398-4bfa-abaf-e396da4c825c.sql",
  "20260624155148_4374c1c9-a8b4-4039-860b-db5474c70f17.sql",
]);

const files = fs.readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
const out = [];
out.push("-- PolyBoot LOCAL schema v5 — no pg_cron / pg_net required");
out.push("-- Paper/live ticks run from the app (npm run dev), not database cron.");
out.push("-- Safe to re-run after a partial apply.");
out.push("");

function wrapAdd(table) {
  return [
    "DO $pub$ BEGIN",
    `  ALTER PUBLICATION supabase_realtime ADD TABLE ${table};`,
    "EXCEPTION WHEN duplicate_object THEN NULL; WHEN SQLSTATE '42710' THEN NULL; WHEN OTHERS THEN NULL;",
    "END $pub$;",
  ];
}
function wrapDrop(table) {
  return [
    "DO $pub$ BEGIN",
    `  ALTER PUBLICATION supabase_realtime DROP TABLE ${table};`,
    "EXCEPTION WHEN OTHERS THEN NULL;",
    "END $pub$;",
  ];
}

for (const f of files) {
  if (skipFiles.has(f)) {
    out.push(`-- SKIPPED cron-only: ${f}`);
    continue;
  }
  const raw = fs.readFileSync(path.join(migDir, f), "utf8");
  if (
    /cron\.schedule/i.test(raw) &&
    !/CREATE TABLE/i.test(raw) &&
    !/CREATE OR REPLACE FUNCTION/i.test(raw) &&
    !/ALTER TABLE/i.test(raw)
  ) {
    out.push(`-- SKIPPED cron-only content: ${f}`);
    continue;
  }

  out.push(`-- ========== ${f} ==========`);
  const lines = raw.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trim = line.trim();

    if (/^CREATE EXTENSION/i.test(trim) && /pg_cron|pg_net/i.test(trim)) {
      out.push(`-- skipped: ${trim}`);
      i++;
      continue;
    }

    // Skip DO $...$ blocks that only deal with cron
    if (/^DO\s*\$/i.test(trim)) {
      const block = [line];
      let j = i + 1;
      while (j < lines.length) {
        block.push(lines[j]);
        if (/^END\s*\$[^$]*\$\s*;\s*$/i.test(lines[j].trim())) break;
        j++;
      }
      const blockText = block.join("\n");
      if (/cron\.(schedule|unschedule)/i.test(blockText) && !/CREATE OR REPLACE FUNCTION/i.test(blockText)) {
        out.push(`-- skipped cron DO block (${f})`);
        i = j + 1;
        continue;
      }
      // rewrite bare publication lines inside non-cron DO blocks: keep as-is
      for (const b of block) out.push(b);
      i = j + 1;
      continue;
    }

    if (/^SELECT\s+cron\.schedule/i.test(trim)) {
      out.push("-- skipped SELECT cron.schedule(...)");
      while (i < lines.length) {
        if (/\)\s*;\s*$/.test(lines[i])) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    if (/^PERFORM\s+cron\./i.test(trim)) {
      out.push(`-- skipped: ${trim}`);
      i++;
      continue;
    }

    let m = trim.match(/^ALTER PUBLICATION supabase_realtime ADD TABLE (public\.\w+)\s*;$/i);
    if (m) {
      out.push(...wrapAdd(m[1]));
      i++;
      continue;
    }
    m = trim.match(/^ALTER PUBLICATION supabase_realtime DROP TABLE (public\.\w+)\s*;$/i);
    if (m) {
      out.push(...wrapDrop(m[1]));
      i++;
      continue;
    }

    // Comment out any remaining cron references in free lines
    if (/cron\.(schedule|unschedule)/i.test(line) && !/^\s*--/.test(line)) {
      out.push(`-- skipped cron ref: ${line}`);
      i++;
      continue;
    }

    out.push(line);
    i++;
  }
  out.push("");
}

const outPath = path.join(root, "scripts", "schema-bundle-safe.sql");
fs.writeFileSync(outPath, out.join("\n"), "utf8");
const text = fs.readFileSync(outPath, "utf8");
const cronLive = text
  .split("\n")
  .filter((l) => /cron\.schedule/i.test(l) && !/skipped/i.test(l) && !/^--/.test(l.trim()));
console.log("wrote", outPath);
console.log("bytes", text.length);
console.log("active cron.schedule lines", cronLive.length);
cronLive.slice(0, 5).forEach((l) => console.log(" ", l.slice(0, 120)));
