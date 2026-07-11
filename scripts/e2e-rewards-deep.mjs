/**
 * Deep E2E: Polymarket Rewards page alignment + local Reward Engine
 *
 * Polymarket UI: https://polymarket.com/rewards?id=rate_per_day&desc=true
 * Authority feed: CLOB sampling-markets (rate_per_day / rewards_daily_rate)
 *
 * Usage: node scripts/e2e-rewards-deep.mjs
 */
import "./net-compat.mjs";
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createDecipheriv, createHash } from "crypto";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
// Load pure reward math via ts-node free path: reimplement minimal check + dynamic import of built dist if any
// Inline the formula from reward-engine.ts for verification parity
function computeReward(params) {
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const { p, b, a, q_b, q_a, w, s_max, q_min, lambda_dir, sigma = 0 } = params;
  const m = (a + b) / 2;
  const s = Math.max(0, a - b);
  const d = Math.abs(m - p);
  const S = Math.max(0, 1 - Math.pow(s / s_max, 2));
  const Q = Math.min(1, Math.min(q_b, q_a) / q_min);
  const M = Math.max(0, 1 - Math.pow(d / s_max, 2));
  const R_base = S * Q * M;
  const extremeOverride = p < 0.1 || p > 0.9;
  const effectiveMode = extremeOverride ? "delta_neutral" : params.mode;
  let I, lambda;
  if (extremeOverride) {
    I = 1;
    lambda = 1;
  } else if (effectiveMode === "delta_neutral") {
    I = 1 - Math.abs(w - 0.5) * 2;
    lambda = 1;
  } else {
    I = Math.max(0.5, 1 - Math.abs(w - 0.5) * 2);
    lambda = lambda_dir;
  }
  I = clamp(I, 0, 1);
  const R = R_base * I * lambda;
  const q = (q_b + q_a) / 2;
  const L = sigma * q * d;
  const violations = [];
  if (s > s_max) violations.push("spread");
  if (q_b < q_min) violations.push("bid size");
  if (q_a < q_min) violations.push("ask size");
  const eligible = violations.length === 0;
  return {
    eligible,
    R: eligible ? R : 0,
    objective: (eligible ? R : 0) - L,
    S,
    Q,
    M,
    I,
    violations,
    extremeOverride,
  };
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const APP = process.env.APP_HOST || "http://localhost:8080";
const env = Object.fromEntries(
  readFileSync(resolve(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);

const results = [];
function sec(t) {
  console.log(`\n${"═".repeat(70)}\n  ${t}\n${"═".repeat(70)}`);
}
function ok(name, pass, detail = "") {
  results.push({ name, pass: !!pass, detail: String(detail ?? "") });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
}
function info(name, detail) {
  console.log(`ℹ ${name} — ${detail}`);
}

const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const user = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ═══════════════════════════════════════════════════════════════════════════
sec("0 · Polymarket Rewards page data sources");
// ═══════════════════════════════════════════════════════════════════════════
// UI sorts by rate_per_day DESC — same field we map from CLOB sampling-markets
let clobTop = [];
{
  try {
    const r = await fetch("https://clob.polymarket.com/sampling-markets", {
      headers: { accept: "application/json", "user-agent": "polyboot-rewards-e2e/1" },
      signal: AbortSignal.timeout(12000),
    });
    const j = await r.json();
    const rows = Array.isArray(j.data) ? j.data : [];
    ok("CLOB sampling-markets fetch", r.ok && rows.length > 0, `HTTP ${r.status} n=${rows.length}`);

    clobTop = rows
      .map((m) => {
        const rates = m.rewards?.rates ?? [];
        const rate = Math.max(0, ...rates.map((x) => Number(x.rewards_daily_rate ?? x.rate_per_day) || 0));
        if (!rate || m.closed || m.archived) return null;
        const tokens = m.tokens ?? [];
        if (tokens.length < 2) return null;
        return {
          question: String(m.question ?? m.market_slug ?? "").slice(0, 80),
          slug: m.market_slug,
          rate,
          min_size: Number(m.rewards?.min_size ?? 0),
          max_spread_cents: Number(m.rewards?.max_spread ?? 0),
          max_spread: Number(m.rewards?.max_spread ?? 0) / 100,
          condition_id: m.condition_id,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.rate - a.rate)
      .slice(0, 15);

    ok("CLOB markets with rate_per_day", clobTop.length > 0, `top15 max=$${clobTop[0]?.rate}/day`);
    console.log("\n  Polymarket-style ranking (rate_per_day DESC) — first sampling page:");
    for (const [i, m] of clobTop.slice(0, 8).entries()) {
      console.log(
        `  ${String(i + 1).padStart(2)}. $${String(m.rate).padStart(6)}/day  min=${m.min_size} maxSpread=${m.max_spread_cents}¢  ${m.question}`,
      );
    }
  } catch (e) {
    ok("CLOB sampling-markets fetch", false, e.message);
  }

  try {
    const r = await fetch("https://clob.polymarket.com/rewards/markets/current?limit=10", {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json();
    const data = Array.isArray(j.data) ? j.data : [];
    ok("CLOB /rewards/markets/current", r.ok && data.length > 0, `n=${data.length}`);
    if (data[0]?.rewards_config?.[0]) {
      info(
        "current API field names",
        `rate_per_day=${data[0].rewards_config[0].rate_per_day} native_daily_rate=${data[0].native_daily_rate}`,
      );
    }
  } catch (e) {
    ok("CLOB /rewards/markets/current", false, e.message);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("1 · Pure reward engine math (quadratic liquidity score)");
// ═══════════════════════════════════════════════════════════════════════════
{
  // Eligible tight two-sided book at mid
  const good = computeReward({
    p: 0.5,
    b: 0.49,
    a: 0.51,
    q_b: 100,
    q_a: 100,
    w: 0.5,
    s_max: 0.03,
    q_min: 50,
    mode: "delta_neutral",
    lambda_dir: 1.5,
  });
  ok("Eligible DN book scores R > 0", good.eligible && good.R > 0, `R=${good.R.toFixed(4)} obj=${good.objective.toFixed(4)}`);

  // Too wide spread → ineligible
  const wide = computeReward({
    p: 0.5,
    b: 0.4,
    a: 0.6,
    q_b: 100,
    q_a: 100,
    w: 0.5,
    s_max: 0.03,
    q_min: 50,
    mode: "delta_neutral",
    lambda_dir: 1.5,
  });
  ok("Wide spread ineligible (R=0)", !wide.eligible && wide.R === 0, `violations=${wide.violations.join(",")}`);

  // Too small size
  const tiny = computeReward({
    p: 0.5,
    b: 0.49,
    a: 0.51,
    q_b: 5,
    q_a: 5,
    w: 0.5,
    s_max: 0.03,
    q_min: 50,
    mode: "delta_neutral",
    lambda_dir: 1.5,
  });
  ok("Below min size ineligible", !tiny.eligible, `violations=${tiny.violations.join(",")}`);

  // Extreme odds force DN
  const ext = computeReward({
    p: 0.05,
    b: 0.04,
    a: 0.06,
    q_b: 100,
    q_a: 100,
    w: 0.9,
    s_max: 0.05,
    q_min: 20,
    mode: "directional",
    lambda_dir: 1.5,
  });
  ok("Extreme odds override → delta_neutral", ext.extremeOverride, `I=${ext.I}`);
}

// ═══════════════════════════════════════════════════════════════════════════
sec("2 · Local DB schema + reward markets");
// ═══════════════════════════════════════════════════════════════════════════
{
  for (const c of [
    "rewards_daily_rate",
    "rewards_enabled",
    "rewards_min_size",
    "rewards_max_spread",
  ]) {
    const { error } = await admin.from("markets").select(c).limit(1);
    ok(`markets.${c} column`, !error, error?.message || "ok");
  }

  const { count, error } = await admin
    .from("markets")
    .select("id", { count: "exact", head: true })
    .eq("rewards_enabled", true)
    .gt("rewards_daily_rate", 0);
  ok("DB reward-enabled markets", !error && (count ?? 0) > 0, error?.message || `count=${count}`);

  const { data: topDb } = await admin
    .from("markets")
    .select("name,rewards_daily_rate,rewards_min_size,rewards_max_spread,slug,status")
    .eq("rewards_enabled", true)
    .gt("rewards_daily_rate", 0)
    .order("rewards_daily_rate", { ascending: false })
    .limit(10);

  console.log("\n  Local DB top rate_per_day (rewards_daily_rate DESC):");
  for (const [i, m] of (topDb ?? []).entries()) {
    console.log(
      `  ${String(i + 1).padStart(2)}. $${String(m.rewards_daily_rate).padStart(6)}/day  min=${m.rewards_min_size} maxSpread=${(Number(m.rewards_max_spread) * 100).toFixed(1)}¢  ${(m.name || "").slice(0, 50)}`,
    );
  }

  // Overlap with CLOB top (by slug or name)
  if (clobTop.length && topDb?.length) {
    const dbSlugs = new Set((topDb ?? []).map((m) => m.slug));
    const dbNames = new Set((topDb ?? []).map((m) => (m.name || "").toLowerCase()));
    let hits = 0;
    for (const c of clobTop.slice(0, 10)) {
      if (dbSlugs.has(c.slug) || dbNames.has(c.question.toLowerCase())) hits++;
    }
    ok(
      "Top CLOB payers present in DB (sample page overlap)",
      hits >= 1,
      `${hits}/10 of first-page top payers found in DB top10 (full sync pages more)`,
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("3 · sync-rewards endpoint (CLOB → markets)");
// ═══════════════════════════════════════════════════════════════════════════
{
  try {
    const r = await fetch(`${APP}/api/public/sync-rewards`, {
      method: "GET",
      signal: AbortSignal.timeout(120000),
    });
    const j = await r.json();
    ok("GET /api/public/sync-rewards", r.ok && j.ok !== false, `HTTP ${r.status}`);
    if (Array.isArray(j.top) && j.top.length) {
      console.log("\n  API returned top after sync:");
      for (const [i, m] of j.top.slice(0, 8).entries()) {
        console.log(`  ${i + 1}. $${m.rewards_daily_rate}/day  ${(m.name || "").slice(0, 55)}`);
      }
      ok("sync-rewards returns ranked markets", j.top[0]?.rewards_daily_rate > 0, `max=$${j.top[0]?.rewards_daily_rate}`);
    } else {
      ok("sync-rewards returns ranked markets", false, j.error || "empty top (debounce or network?)");
    }
  } catch (e) {
    ok("GET /api/public/sync-rewards", false, e.message);
  }

  // re-read DB after sync
  const { data: after } = await admin
    .from("markets")
    .select("name,rewards_daily_rate")
    .eq("rewards_enabled", true)
    .order("rewards_daily_rate", { ascending: false })
    .limit(5);
  ok(
    "DB ranking after sync",
    (after?.length ?? 0) > 0 && Number(after?.[0]?.rewards_daily_rate) > 0,
    after?.[0] ? `top=$${after[0].rewards_daily_rate} ${(after[0].name || "").slice(0, 40)}` : "empty",
  );
}

// ═══════════════════════════════════════════════════════════════════════════
sec("4 · Paper engine selection uses rewards ranking");
// ═══════════════════════════════════════════════════════════════════════════
{
  // paper-tick-simple orders by rewards_daily_rate
  const { data: selected } = await admin
    .from("markets")
    .select("name,rewards_daily_rate,rewards_min_size,rewards_max_spread,clob_token_id_yes")
    .eq("status", "Active")
    .eq("rewards_enabled", true)
    .not("clob_token_id_yes", "is", null)
    .order("rewards_daily_rate", { ascending: false })
    .limit(5);

  ok("Paper would pick high rate markets", (selected?.length ?? 0) > 0, `n=${selected?.length}`);
  if (selected?.[0]) {
    info(
      "Paper #1 target",
      `$${selected[0].rewards_daily_rate}/day min=${selected[0].rewards_min_size} maxSpread=${selected[0].rewards_max_spread} ${(selected[0].name || "").slice(0, 45)}`,
    );
    // Compliance check with realistic maker quotes
    const s_max = Number(selected[0].rewards_max_spread) || 0.03;
    const q_min = Number(selected[0].rewards_min_size) || 50;
    const mid = 0.5;
    const half = Math.min(0.005, s_max / 2);
    const r = computeReward({
      p: mid,
      b: mid - half,
      a: mid + half,
      q_b: q_min,
      q_a: q_min,
      w: 0.5,
      s_max,
      q_min,
      mode: "delta_neutral",
      lambda_dir: 1.5,
    });
    ok(
      "Maker quotes can be reward-eligible on #1 market",
      r.eligible,
      r.eligible ? `R=${r.R.toFixed(4)}` : `violations=${r.violations.join(",")}`,
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("5 · Rewards table + learner paper ticks E2E");
// ═══════════════════════════════════════════════════════════════════════════
{
  const email = "learner@polyboot.test";
  const pass = "LearnPoly123!";
  const { data: users } = await admin.auth.admin.listUsers({ perPage: 50 });
  const u = users?.users?.find((x) => x.email === email);
  if (u) await admin.auth.admin.updateUserById(u.id, { password: pass });
  const { error: le } = await user.auth.signInWithPassword({ email, password: pass });
  ok("Learner login", !le, le?.message || "ok");

  const { data: papers } = await admin
    .from("wallets")
    .select("id,label")
    .eq("user_id", u?.id)
    .eq("paper_mode", true);
  ok("Paper wallets for rewards", (papers?.length ?? 0) > 0, `n=${papers?.length}`);

  const { count: before } = await admin
    .from("rewards")
    .select("id", { count: "exact", head: true })
    .in(
      "wallet_id",
      (papers ?? []).map((p) => p.id),
    );

  // Ensure engine running + paper tick
  for (const p of papers ?? []) {
    await admin.from("strategy_settings").upsert(
      {
        wallet_id: p.id,
        engine_running: true,
        mode: "delta_neutral",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "wallet_id" },
    );
  }

  if (env.CRON_SECRET && u) {
    try {
      const r = await fetch(`${APP}/api/public/paper-tick`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-cron-secret": env.CRON_SECRET,
        },
        body: JSON.stringify({ user_id: u.id }),
        signal: AbortSignal.timeout(60000),
      });
      const text = await r.text();
      ok("paper-tick (may log rewards)", r.ok, `HTTP ${r.status} ${text.slice(0, 160)}`);
    } catch (e) {
      ok("paper-tick (may log rewards)", false, e.message);
    }
  }

  const { data: recent, error: rE } = await admin
    .from("rewards")
    .select("id,total,objective,loss,mode,computed_at,wallet_id,external_market_id")
    .in(
      "wallet_id",
      (papers ?? []).map((p) => p.id),
    )
    .order("computed_at", { ascending: false })
    .limit(10);
  ok("rewards table readable", !rE, rE?.message || `recent=${recent?.length ?? 0}`);
  if (recent?.length) {
    const sum = recent.reduce((a, x) => a + Number(x.total ?? 0), 0);
    info("latest reward ticks sum(total)", sum.toFixed(6));
    info("latest tick", JSON.stringify(recent[0]).slice(0, 200));
  } else {
    info(
      "reward ticks",
      "none yet — ticks write when paper engine computes liquidity scores on reward markets",
    );
  }

  // rewards_usdc on wallets
  const { data: wbal } = await admin
    .from("wallets")
    .select("label,rewards_usdc,balance_usdc")
    .eq("user_id", u?.id)
    .eq("paper_mode", true);
  for (const w of wbal ?? []) {
    info(`wallet ${w.label}`, `rewards_usdc=$${Number(w.rewards_usdc ?? 0).toFixed(4)} cash=$${Number(w.balance_usdc).toFixed(2)}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("6 · Live markets reward params used by live tick");
// ═══════════════════════════════════════════════════════════════════════════
{
  const { data: liveM } = await admin
    .from("markets")
    .select("name,rewards_min_size,rewards_max_spread,rewards_daily_rate,midpoint")
    .eq("status", "Active")
    .not("clob_token_id_yes", "is", null)
    .order("rewards_daily_rate", { ascending: false, nullsFirst: false })
    .limit(5);
  ok("Live tick can read reward params on markets", (liveM?.length ?? 0) > 0);
  for (const m of liveM ?? []) {
    info(
      "live param",
      `${(m.name || "").slice(0, 40)} rate=$${m.rewards_daily_rate ?? 0} minSz=${m.rewards_min_size} maxSpread=${m.rewards_max_spread}`,
    );
  }
  // High min size warning for underfunded live wallets
  const highMin = (liveM ?? []).filter((m) => Number(m.rewards_min_size) >= 50);
  if (highMin.length) {
    info(
      "min size note",
      `${highMin.length}/5 top markets require ≥50 shares — small CLOB balances cannot quote reward-compliant sizes`,
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
sec("REPORT");
// ═══════════════════════════════════════════════════════════════════════════
const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${passed} passed · ${failed} failed · ${results.length} checks\n`);
if (failed) {
  console.log("Failed:");
  for (const r of results.filter((x) => !x.pass)) console.log(`  ✗ ${r.name} — ${r.detail}`);
}

console.log(`
Polymarket Rewards page alignment
  UI:   https://polymarket.com/rewards?id=rate_per_day&desc=true
  Feed: https://clob.polymarket.com/sampling-markets  (rewards.rates[].rewards_daily_rate)
  App:  syncRewardMarketsFromClob → markets.rewards_daily_rate (same ranking key)
  Math: src/lib/reward-engine.ts computeReward (S·Q·M·I·λ, eligibility on maxSpread/minSize)

Re-run:  node scripts/e2e-rewards-deep.mjs
Sync:    GET ${APP}/api/public/sync-rewards
`);
process.exit(failed ? 1 : 0);
