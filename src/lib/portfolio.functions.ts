// Server-side portfolio + wallet list.
//
// Why this exists: Postgres column-level grants on public.wallets intentionally
// revoke secrets (encrypted_private_key, rpc, …). Column rewards_usdc was added
// later and never re-granted to authenticated — so any client SELECT that
// includes rewards_usdc fails with "permission denied for table wallets", the
// portfolio query collapses, and the Paper dashboard shows $0 even when
// balance_usdc is funded.
//
// Service-role reads here are hard-filtered by context.userId (defense in depth).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  aggregatePortfolio,
  EMPTY_PORTFOLIO,
  type OpenOrderRow,
  type Portfolio,
  type PositionRow,
  type TradeRow,
  type WalletRow,
} from "@/lib/portfolio";

const THIRTY_DAYS_MS = 30 * 86_400_000;

/** Safe wallet columns for the UI (never returns secrets). */
export type SafeWalletRow = {
  id: string;
  user_id: string;
  label: string;
  address: string;
  balance: number;
  pnl_24h: number;
  role: string;
  api_status: string | null;
  country: string | null;
  created_at: string;
  updated_at: string;
  paper_mode: boolean;
  network: string;
  status: string;
  balance_usdc: number;
  rewards_usdc: number;
  balance_yes: number;
  balance_no: number;
  source: string | null;
  /** Polymarket deposit wallet (CLOB V2 funder) — never the signing EOA */
  funder_address: string | null;
  /** 0=EOA 1=proxy 2=safe 3=POLY_1271 deposit */
  signature_type: number | null;
};

function normalizeWalletRow(raw: Record<string, unknown>): SafeWalletRow {
  const addr = raw.address != null ? String(raw.address) : "";
  let status = String(raw.status ?? "active");
  const api = raw.api_status != null ? String(raw.api_status) : null;
  const label = String(raw.label ?? "Wallet");
  // Dual archive signal: status=disabled OR Offline+[Archived] (status trigger fallback)
  if (
    status !== "disabled" &&
    api === "Offline" &&
    /^\[Archived\]\s*/i.test(label)
  ) {
    status = "disabled";
  }
  const sigRaw = raw.signature_type;
  const sig =
    sigRaw != null && Number.isFinite(Number(sigRaw)) ? Number(sigRaw) : null;
  return {
    id: String(raw.id),
    user_id: String(raw.user_id ?? ""),
    label,
    address: addr,
    balance: Number(raw.balance ?? 0) || 0,
    pnl_24h: Number(raw.pnl_24h ?? 0) || 0,
    role: String(raw.role ?? "Maker"),
    api_status: api,
    country: (raw.country as string | null) ?? null,
    created_at: String(raw.created_at ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? new Date().toISOString()),
    paper_mode: !!raw.paper_mode,
    network: String(raw.network ?? "polygon"),
    status,
    balance_usdc: Number(raw.balance_usdc ?? 0) || 0,
    rewards_usdc: Number(raw.rewards_usdc ?? 0) || 0,
    balance_yes: Number(raw.balance_yes ?? 0) || 0,
    balance_no: Number(raw.balance_no ?? 0) || 0,
    source: (raw.source as string | null) ?? null,
    funder_address:
      raw.funder_address != null && String(raw.funder_address).trim()
        ? String(raw.funder_address)
        : null,
    signature_type: sig,
  };
}

/**
 * List the caller's wallets (paper + live). Uses service role so rewards_usdc
 * and other post-grant columns always load even if client GRANT is stale.
 * Live / imported wallets are sorted first so they are never buried under paper.
 */
export const listMyWallets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => (d == null ? {} : d))
  .handler(async ({ context }): Promise<SafeWalletRow[]> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const fullSelect =
      "id,user_id,label,address,balance,pnl_24h,role,api_status,country,created_at,updated_at,paper_mode,network,status,balance_usdc,rewards_usdc,balance_yes,balance_no,source,funder_address,signature_type";
    const safeSelect =
      "id,user_id,label,address,balance,pnl_24h,role,created_at,updated_at,paper_mode,network,status,balance_usdc,balance_yes,balance_no,source";

    let data: Record<string, unknown>[] | null = null;
    let error: { message: string } | null = null;
    {
      const res = await supabaseAdmin
        .from("wallets")
        .select(fullSelect)
        .eq("user_id", context.userId)
        .order("created_at", { ascending: true });
      if (res.error && /column|rewards_usdc|api_status|country/i.test(res.error.message)) {
        const fb = await supabaseAdmin
          .from("wallets")
          .select(safeSelect)
          .eq("user_id", context.userId)
          .order("created_at", { ascending: true });
        data = (fb.data as Record<string, unknown>[] | null) ?? null;
        error = fb.error;
      } else {
        data = (res.data as Record<string, unknown>[] | null) ?? null;
        error = res.error;
      }
    }
    if (error) throw new Error(error.message);
    const rows = (data ?? [])
      .filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && r.id != null)
      .map((raw) => {
        try {
          return normalizeWalletRow(raw);
        } catch (e) {
          console.warn("[listMyWallets] skip bad row", (e as Error).message);
          return null;
        }
      })
      .filter((r): r is SafeWalletRow => r != null);
    // Live (imported/generated) first, then paper — UI always shows real wallets on top
    return rows.sort((a, b) => {
      if (a.paper_mode !== b.paper_mode) return a.paper_mode ? 1 : -1;
      return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    });
  });

/**
 * Full portfolio snapshot for Paper or Live mode.
 * Paper: ledger cash (balance_usdc). Live: on-chain pUSD when available.
 */
export const fetchMyPortfolio = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ mode: z.enum(["paper", "live"]) }).parse(d ?? { mode: "paper" }),
  )
  .handler(async ({ data, context }): Promise<Portfolio> => {
    const isPaper = data.mode === "paper";
    const userId = context.userId;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Ensure paper wallets exist (and seed cash) before reading.
    if (isPaper) {
      // service_role can call seed_paper_wallets(user_id); ensure_my needs auth.uid()
      try {
        await supabaseAdmin.rpc("seed_paper_wallets", { _user_id: userId });
      } catch {
        try {
          await context.supabase.rpc("ensure_my_paper_wallets");
        } catch {
          /* seed path below if still empty */
        }
      }
    }

    const { data: walletRows, error: wErr } = await supabaseAdmin
      .from("wallets")
      .select("id,label,role,balance,balance_usdc,rewards_usdc,pnl_24h,address,status")
      .eq("user_id", userId)
      .eq("paper_mode", isPaper)
      .order("created_at");
    if (wErr) throw new Error(wErr.message);

    let wallets = (walletRows ?? []) as (WalletRow & {
      address?: string | null;
      status?: string | null;
    })[];

    // Backfill starting balance when seed left balance=0 but cash is funded
    if (isPaper && wallets.length > 0) {
      for (const w of wallets) {
        const cash = Number(w.balance_usdc ?? 0);
        const start = Number(w.balance ?? 0);
        if (start <= 0 && cash > 0) {
          const seed = cash >= 9000 ? 10000 : cash >= 4000 ? 5000 : cash;
          await supabaseAdmin
            .from("wallets")
            .update({ balance: seed })
            .eq("id", w.id)
            .eq("user_id", userId);
          w.balance = seed;
        }
      }
    }

    // If no paper wallets, try seed via admin insert of defaults
    if (isPaper && wallets.length === 0) {
      const seeds = [
        { label: "Paper Maker", role: "Maker" as const, balance: 10000, balance_usdc: 10000 },
        { label: "Paper Taker", role: "Taker" as const, balance: 5000, balance_usdc: 5000 },
      ];
      for (const s of seeds) {
        await supabaseAdmin.from("wallets").insert({
          user_id: userId,
          label: s.label,
          role: s.role,
          address: `paper-${userId.slice(0, 8)}-${s.role.toLowerCase()}`,
          paper_mode: true,
          network: "paper",
          status: "active",
          balance: s.balance,
          balance_usdc: s.balance_usdc,
          source: "generated",
        });
      }
      const { data: again } = await supabaseAdmin
        .from("wallets")
        .select("id,label,role,balance,balance_usdc,rewards_usdc,pnl_24h,address,status")
        .eq("user_id", userId)
        .eq("paper_mode", true)
        .order("created_at");
      wallets = (again ?? []) as typeof wallets;
    }

    if (wallets.length === 0) return EMPTY_PORTFOLIO;

    // LIVE: overlay on-chain pUSD
    if (!isPaper) {
      try {
        const { fetchPolygonBalances } = await import("./onchain.server");
        await Promise.all(
          wallets.map(async (w) => {
            if (!w.address?.startsWith("0x")) return;
            try {
              const b = await fetchPolygonBalances(w.address);
              w.balance_usdc = Number(b.pUsd) || 0;
              if (!(Number(w.balance ?? 0) > 0)) w.balance = Number(b.pUsd) || 0;
            } catch (e) {
              console.warn("[fetchMyPortfolio] on-chain", w.id, (e as Error).message);
            }
          }),
        );
      } catch (e) {
        console.warn("[fetchMyPortfolio] live cash failed:", (e as Error).message);
      }
    }

    const ids = wallets.map((w) => w.id);
    const since = new Date(Date.now() - THIRTY_DAYS_MS).toISOString();

    const [posRes, tradeRes, orderRes] = await Promise.all([
      supabaseAdmin
        .from("positions")
        .select("id,wallet_id,market_id,quantity,avg_price,last_mark,entry_time,side,outcome,markets(name)")
        .in("wallet_id", ids)
        .eq("status", "open")
        .gt("quantity", 0),
      isPaper
        ? supabaseAdmin
            .from("trades")
            .select("wallet_id,pnl,side,price,size,executed_at")
            .in("wallet_id", ids)
            .gte("executed_at", since)
            .order("executed_at", { ascending: false })
            .limit(5000)
        : Promise.resolve({ data: [] as TradeRow[] }),
      supabaseAdmin
        .from("orders")
        .select("wallet_id,side,price,size,filled")
        .in("wallet_id", ids)
        .in("status", ["Pending", "Open", "PartiallyFilled"]),
    ]);

    const positions: PositionRow[] = (posRes.data ?? []).map((p) => ({
      id: p.id,
      wallet_id: p.wallet_id,
      market_id: p.market_id,
      quantity: p.quantity,
      avg_price: p.avg_price,
      last_mark: p.last_mark,
      entry_time: p.entry_time,
      side: p.side,
      outcome: p.outcome,
      market_name: (p.markets as { name?: string } | null)?.name ?? null,
    }));

    return aggregatePortfolio({
      wallets: wallets.map((w) => ({
        id: w.id,
        label: w.label,
        role: w.role,
        balance: w.balance,
        balance_usdc: w.balance_usdc,
        rewards_usdc: w.rewards_usdc ?? 0,
        pnl_24h: w.pnl_24h,
      })),
      positions,
      trades: (tradeRes.data ?? []) as TradeRow[],
      openOrders: (orderRes.data ?? []) as OpenOrderRow[],
    });
  });
