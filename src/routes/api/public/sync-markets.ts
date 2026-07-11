// Scheduled job: pull active Polymarket markets from the Gamma API and
// upsert them into public.markets so the rest of the app has real
// clobTokenIds / conditionIds / negRisk flags to trade against.
// Falls back to scratch/gamma-markets.json when Gamma is unreachable.
import { createFileRoute } from "@tanstack/react-router";
import { timingSafeEqual } from "crypto";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";

const GAMMA = "https://gamma-api.polymarket.com/markets";
const PAGE_LIMIT = 50;
const MAX_PAGES = 6; // up to ~300 markets per run, plenty for an MVP

function verifyEnvSecret(header: string | null, envName: string): boolean {
  const expected = process.env[envName];
  if (!expected || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

interface GammaMarket {
  id: string;
  slug: string;
  question: string;
  conditionId?: string;
  clobTokenIds?: string; // stringified JSON array
  outcomes?: string;     // stringified JSON array
  outcomePrices?: string; // stringified JSON array
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  acceptingOrders?: boolean;
  negRisk?: boolean;
  volume24hr?: number | string;
  rewardsMinSize?: number | string;
  rewardsMaxSpread?: number | string;
}

function safeJsonArray(s: string | undefined): string[] {
  if (!s) return [];
  try { const v = JSON.parse(s); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
}

function mapGammaRows(rows: GammaMarket[]) {
  return rows
    .filter((m) => m.acceptingOrders !== false && !m.closed && !m.archived)
    .map((m) => {
      const tokens = safeJsonArray(m.clobTokenIds);
      const prices = safeJsonArray(m.outcomePrices);
      const yesPrice = Number(prices[0] ?? "0.5");
      return {
        slug: m.slug,
        name: String(m.question || m.slug).slice(0, 200),
        condition_id: m.conditionId ?? null,
        clob_token_id_yes: tokens[0] ?? null,
        clob_token_id_no: tokens[1] ?? null,
        neg_risk: !!m.negRisk,
        midpoint: Number.isFinite(yesPrice) ? +yesPrice.toFixed(4) : 0.5,
        spread: 0.01,
        status: "Active" as const,
        strategy: "Delta Neutral" as const,
        volume_24h: Number(m.volume24hr ?? 0),
        // Gamma reports rewardsMaxSpread in CENTS (e.g. 4.5) — store dollars
        // (0.045) to match the CLOB reward sync and what dn-strategy expects.
        rewards_max_spread: Number(m.rewardsMaxSpread ?? 3) / 100,
        rewards_min_size: Number(m.rewardsMinSize ?? 100),
        last_synced_at: new Date().toISOString(),
      };
    })
    .filter((r) => r.slug && r.clob_token_id_yes && r.clob_token_id_no && r.condition_id);
}

function loadLocalSnapshot(): GammaMarket[] {
  const candidates = [
    resolve(process.cwd(), "scratch/gamma-markets.json"),
    resolve(process.cwd(), "poly ( Last work )/scratch/gamma-markets.json"),
  ];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      const rows = JSON.parse(readFileSync(p, "utf8"));
      if (Array.isArray(rows) && rows.length > 0) return rows as GammaMarket[];
    } catch {
      /* try next */
    }
  }
  return [];
}

export const Route = createFileRoute("/api/public/sync-markets")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const cronOk = verifyEnvSecret(request.headers.get("x-cron-secret"), "CRON_SECRET");
        if (!cronOk) return new Response("Unauthorized", { status: 401 });

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const runStartedAt = Date.now();
        let upserted = 0;
        let scanned = 0;
        let source: "gamma" | "local_snapshot" = "gamma";
        let gammaError: string | null = null;
        // Every slug Gamma still reports as open (active/!closed/!archived) this
        // run — used below to close out markets that dropped off this feed
        // (e.g. resolved) but are still `status='Active'` in our DB, so pages
        // like /engine stop routing bids/asks lookups to a dead CLOB book.
        const openSlugsSeen: string[] = [];

        for (let page = 0; page < MAX_PAGES; page++) {
          const url = `${GAMMA}?limit=${PAGE_LIMIT}&offset=${page * PAGE_LIMIT}&active=true&closed=false&archived=false&order=volume24hr&ascending=false`;
          let rows: GammaMarket[];
          try {
            const res = await fetch(url, { headers: { "accept": "application/json" } });
            if (!res.ok) {
              gammaError = `gamma ${res.status}`;
              break;
            }
            rows = await res.json();
          } catch (e) {
            gammaError = (e as Error).message;
            break;
          }
          if (!Array.isArray(rows) || rows.length === 0) break;
          scanned += rows.length;
          for (const r of rows) if (r.slug) openSlugsSeen.push(r.slug);

          const upserts = mapGammaRows(rows);
          if (upserts.length === 0) {
            if (rows.length < PAGE_LIMIT) break;
            continue;
          }
          const { error } = await supabaseAdmin
            .from("markets")
            .upsert(upserts, { onConflict: "slug" });
          if (error) {
            return Response.json({ ok: false, error: error.message, upserted }, { status: 500 });
          }
          upserted += upserts.length;
          if (rows.length < PAGE_LIMIT) break;
        }

        // Reconcile: only when every page fetch this run succeeded (no
        // gammaError) do we trust openSlugsSeen as accurate. We deliberately
        // cap at MAX_PAGES (top ~300 by volume), so this never claims to have
        // seen Gamma's *entire* market list — only that the pages we did fetch
        // are trustworthy. Anything still `status='Active'` in our DB that
        // wasn't in that set, and hasn't been touched in >15min (so an
        // overlapping/slow run can't race this one), gets closed out.
        let closed = 0;
        let reconcileError: string | null = null;
        // Batched + oldest-first: the DB can accumulate hundreds of markets
        // that fell out of the top-MAX_PAGES window over time (not just
        // genuinely-resolved ones), so we cap how many flip per run — both to
        // keep the `.in()` filter URL a sane size and to bound blast radius.
        // It converges over a few sync cycles (worker runs this every 10min).
        const RECONCILE_BATCH = 250;
        if (source === "gamma" && !gammaError && openSlugsSeen.length > 0) {
          const cutoff = new Date(runStartedAt - 15 * 60_000).toISOString();
          const { data: staleRows, error: staleErr } = await supabaseAdmin
            .from("markets")
            .select("slug")
            .eq("status", "Active")
            .lt("last_synced_at", cutoff)
            .order("last_synced_at", { ascending: true })
            .limit(RECONCILE_BATCH);
          if (staleErr) {
            reconcileError = `select stale: ${staleErr.message}`;
          } else if (staleRows?.length) {
            const openSet = new Set(openSlugsSeen);
            const staleSlugs = staleRows
              .map((r) => r.slug)
              .filter((s): s is string => !!s && !openSet.has(s));
            if (staleSlugs.length > 0) {
              // `market_status` enum has no "Closed"/"Resolved" value — "Paused"
              // is the closest fit and is otherwise unused by the app; it still
              // blocks trading (placeTrade/placePaperMarketOrder reject any
              // non-"Active" status) and drops out of every `.eq("status",
              // "Active")` market list, which is what actually matters here.
              const { error: closeErr, count } = await supabaseAdmin
                .from("markets")
                .update({ status: "Paused" }, { count: "exact" })
                .in("slug", staleSlugs);
              if (closeErr) reconcileError = `update stale: ${closeErr.message}`;
              else closed = count ?? staleSlugs.length;
            }
          }
        }

        // Gamma down / empty — seed from local snapshot so readiness is not blocked
        if (upserted === 0) {
          const snap = loadLocalSnapshot();
          if (snap.length > 0) {
            source = "local_snapshot";
            scanned = snap.length;
            const upserts = mapGammaRows(snap);
            if (upserts.length > 0) {
              const { error } = await supabaseAdmin
                .from("markets")
                .upsert(upserts, { onConflict: "slug" });
              if (error) {
                return Response.json({
                  ok: false,
                  error: error.message,
                  gammaError,
                  upserted: 0,
                }, { status: 500 });
              }
              upserted = upserts.length;
            }
          }
        }

        if (upserted === 0) {
          return Response.json({
            ok: false,
            error: gammaError ?? "no markets from gamma or local snapshot",
            upserted: 0,
          }, { status: 502 });
        }

        return Response.json({
          ok: true,
          scanned,
          upserted,
          closed,
          source,
          ...(reconcileError ? { reconcileError } : {}),
          ...(gammaError && source === "local_snapshot" ? { gammaError } : {}),
        });
      },
    },
  },
});