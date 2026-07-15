// Live trading autopilot — submits REAL Polymarket CLOB orders for live
// wallets that have engine_running=true.
//
// L2 Market Engine: pulls live sorted book + cached reward params per market.
// L3 Strategy Engine: dispatches Delta-Neutral (50/50) or Directional (100/0),
//                     with Extreme-Odds override (<0.10 or >0.90 → DN).
// L4 Order Manager : post-only (GTC + postOnly) orders + cancel-and-replace
//                     when the midpoint drifts past threshold.
// L5 Risk Engine   : daily loss / exposure / open-order caps → on critical
//                     breach cancel-all + halt engine_running.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  DeltaNeutralStrategy,
  DirectionalStrategy,
  ExtremeOddsOverride,
  RiskEngine,
  StrategyEngine,
  type EngineMode,
} from "./services";

type Blocker = { wallet_id: string; label: string; reason: string };

// Venue min for "has real collateral" — real CLOB balances can be sub-$1;
// order size mins are enforced separately when placing.
const MIN_LIVE_BALANCE_USD = 0.5;
const MIN_LIVE_SHARES = 5;
/** Try more markets so micro pUSD can find a min-size that fits cash. */
const MAX_MARKET_ATTEMPTS_PER_WALLET = 12;
const DEFAULT_EXPOSURE_LIMIT = 5000;
const DEFAULT_ORDER_CAP = 200;
const DEFAULT_DAILY_LOSS_LIMIT = 500;
/** Leave a dust buffer so fee/rounding never overdraws CLOB pUSD. */
const CASH_RESERVE_USD = 0.02;

export type LiveTickResult = {
  ok: true;
  placed: number;
  cancelled: number;
  halted: number;
  errors: string[];
  eligible: number;
};

export type ReadinessCheck = {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
  severity: "critical" | "warn" | "info";
};

export type LiveReadinessResult = {
  ready: boolean;
  score: { done: number; total: number };
  checks: ReadinessCheck[];
  wallets: {
    total: number;
    withKey: number;
    funded: number;
    running: number;
    eligible: number;
  };
  markets: number;
  blockers: Blocker[];
  checkedAt: string;
};

type LiveMarket = {
  id: string;
  name: string;
  midpoint: number | null;
  spread: number | null;
  volume_24h: number | null;
  clob_token_id_yes: string | null;
  clob_token_id_no: string | null;
  condition_id: string | null;
  neg_risk: boolean | null;
  rewards_max_spread: number | null;
  rewards_min_size: number | null;
  rewards_daily_rate?: number | null;
};

type LiveWallet = {
  id: string;
  label: string;
  balance_usdc: number | null;
  encrypted_private_key: string;
  /** Optional deposit wallet / Safe funder (order maker). */
  funder_address?: string | null;
  /** 0=EOA 1=proxy 2=safe 3=deposit POLY_1271 */
  signature_type?: number | null;
  strategy_settings?: any;
};

// Per-market reward params cache (60s) — L2.
const rewardParamsCache = new Map<string, { v: { maxSpread: number; minSize: number }; exp: number }>();
function getRewardParams(market: { id: string; rewards_max_spread: number | null; rewards_min_size: number | null }) {
  const now = Date.now();
  const hit = rewardParamsCache.get(market.id);
  if (hit && hit.exp > now) return hit.v;
  const v = {
    maxSpread: Number(market.rewards_max_spread ?? 0.03),
    minSize: Math.max(Number(market.rewards_min_size ?? 0), MIN_LIVE_SHARES),
  };
  rewardParamsCache.set(market.id, { v, exp: now + 60_000 });
  return v;
}

/**
 * Core live tick used by browser autopilot and headless `/api/public/live-tick`.
 */
export async function runLiveTickForWallets(
  eligibleWallets: LiveWallet[],
  supabaseAdmin: any,
): Promise<LiveTickResult> {
  const { getLiveBook, snapToTick, getTickSize } = await import("./market-data.server");
  const { createLiveClobClient, providerErrorMessage, cancelLiveClobOrder, reconcileLiveOrder } =
    await import("./polymarket-live.server");
  const { randomUUID } = await import("crypto");

  if (eligibleWallets.length === 0) {
    return { ok: true, placed: 0, cancelled: 0, halted: 0, errors: [], eligible: 0 };
  }

  const needsSettings = eligibleWallets.some((w) => w.strategy_settings == null);
  const settingsByWallet = new Map<string, any>();
  if (needsSettings) {
    const ids = eligibleWallets.map((w) => w.id);
    const { data: settingsRows } = await supabaseAdmin
      .from("strategy_settings")
      .select("*")
      .in("wallet_id", ids);
    for (const row of settingsRows ?? []) settingsByWallet.set(row.wallet_id, row);
  }

  const { data: marketRows } = await supabaseAdmin
    .from("markets")
    .select(
      "id,name,midpoint,spread,volume_24h,clob_token_id_yes,clob_token_id_no,condition_id,neg_risk,rewards_max_spread,rewards_min_size,rewards_daily_rate",
    )
    .eq("status", "Active")
    .not("clob_token_id_yes", "is", null)
    .gte("midpoint", 0.01)
    .lte("midpoint", 0.95)
    .lte("spread", 0.05)
    .order("volume_24h", { ascending: false, nullsFirst: false })
    .limit(60);

  const markets = (marketRows ?? []) as LiveMarket[];
  if (markets.length === 0) {
    return {
      ok: true,
      placed: 0,
      cancelled: 0,
      halted: 0,
      errors: ["no eligible markets"],
      eligible: eligibleWallets.length,
    };
  }

  // Prefer markets with lower min notional so small CLOB balances can quote.
  const marketsByCost = [...markets].sort((a, b) => {
    const cost = (m: LiveMarket) => {
      const minSz = Math.max(Number(m.rewards_min_size ?? 0), MIN_LIVE_SHARES);
      const mid = Number(m.midpoint ?? 0.5) || 0.5;
      return minSz * mid;
    };
    return cost(a) - cost(b);
  });

  let placed = 0;
  let cancelled = 0;
  let halted = 0;
  const errors: string[] = [];

  for (const wallet of eligibleWallets) {
    const ss = wallet.strategy_settings ?? settingsByWallet.get(wallet.id);
    const cfg = Array.isArray(ss) ? ss[0] : ss;
    if (!cfg?.engine_running && needsSettings) {
      // Cron path loads settings separately; skip if not running.
    }
    if (needsSettings && !cfg?.engine_running) continue;

    const mode: EngineMode = cfg?.mode === "directional" ? "directional" : "delta_neutral";
    const bias: "YES" | "NO" = (cfg?.w_yes ?? 0.5) >= 0.5 ? "YES" : "NO";

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const [{ data: dayTrades }, { data: openLive }] = await Promise.all([
      supabaseAdmin
        .from("trades")
        .select("pnl")
        .eq("wallet_id", wallet.id)
        .eq("paper", false)
        .gte("executed_at", today.toISOString()),
      supabaseAdmin
        .from("orders")
        .select("id,price,size,external_id,market_id,token_id,side,outcome,status,filled")
        .eq("wallet_id", wallet.id)
        .eq("paper", false)
        .in("status", ["Pending", "Open", "PartiallyFilled"]),
    ]);
    const dailyPnl = (dayTrades ?? []).reduce((s: number, t: any) => s + Number(t.pnl ?? 0), 0);
    const exposure = (openLive ?? []).reduce(
      (s: number, o: any) => s + Number(o.price) * (Number(o.size) - Number(o.filled ?? 0)),
      0,
    );
    const openOrders = openLive?.length ?? 0;
    const exposureLimit = Number(cfg?.exposure_limit ?? DEFAULT_EXPOSURE_LIMIT);
    const orderCap = Number(cfg?.order_cap ?? DEFAULT_ORDER_CAP);
    const dailyLossLimit = Number(cfg?.daily_loss_limit ?? DEFAULT_DAILY_LOSS_LIMIT);

    const breaches = RiskEngine.check({
      dailyPnl,
      dailyLossLimit,
      exposure,
      exposureLimit,
      openOrders,
      orderCap,
      latencyMs: 0,
    });
    const critical = breaches.filter((b) => b.severity === "critical");
    if (critical.length > 0) {
      let clientWrap;
      try {
        clientWrap = await createLiveClobClient(wallet.encrypted_private_key);
      } catch {
        clientWrap = null;
      }
      for (const o of openLive ?? []) {
        if (clientWrap && o.external_id) {
          try {
            await cancelLiveClobOrder(clientWrap.client, o.external_id);
          } catch {
            /* noop */
          }
        }
        await supabaseAdmin.rpc("cancel_pending_order", { _order_id: o.id, _reason: "risk halt" });
        cancelled++;
      }
      await supabaseAdmin.from("strategy_settings").update({ engine_running: false }).eq("wallet_id", wallet.id);
      await supabaseAdmin
        .from("risk_events")
        .insert({
          wallet_id: wallet.id,
          type: critical[0].type,
          severity: "critical",
          message: critical.map((b) => b.message).join("; "),
        } as any)
        .then(
          () => undefined,
          () => undefined,
        );
      halted++;
      errors.push(`${wallet.label}: HALTED — ${critical[0].message}`);
      continue;
    }
    if (openOrders >= orderCap) continue;

    const ledgerBalance = Number(wallet.balance_usdc ?? 0);
    const halfSpreadSetting = Number(cfg?.half_spread ?? 0.005);

    let clientWrap: Awaited<ReturnType<typeof createLiveClobClient>>;
    try {
      clientWrap = await createLiveClobClient(wallet.encrypted_private_key, {
        funderAddress: wallet.funder_address,
        signatureType: wallet.signature_type,
      });
    } catch (e) {
      errors.push(`${wallet.label}: ${providerErrorMessage(e)}`);
      continue;
    }

    // Prefer real CLOB collateral (pUSD). createLiveClobClient already probes
    // EOA + POLY_1271 when sig type is not forced — use that, then re-read.
    const { getClobCollateralDetailed } = await import("./polymarket-live.server");
    let clobBal =
      typeof clientWrap.clobUsd === "number" && clientWrap.clobUsd > 0
        ? clientWrap.clobUsd
        : 0;
    let balProbe = await getClobCollateralDetailed(clientWrap.client);
    if (balProbe.error) {
      // Transient auth/network — do NOT wipe ledger or claim "fund deposit"
      errors.push(
        `${wallet.label}: CLOB balance check failed (${balProbe.error}). ` +
          `Retry in a few seconds. If this persists, re-import the private key / check network.`,
      );
      continue;
    }
    if (balProbe.usd > clobBal) clobBal = balProbe.usd;

    if (clobBal <= 0) {
      // Confirmed $0 on venue (successful read). Only then clear fake demo ledger.
      if (ledgerBalance > 0 && ledgerBalance >= 50) {
        // Likely demo seed ($100) with no real CLOB cash
        await supabaseAdmin
          .from("wallets")
          .update({ balance_usdc: 0 })
          .eq("id", wallet.id)
          .then(
            () => undefined,
            () => undefined,
          );
      }
      errors.push(
        `${wallet.label}: CLOB reports $0 pUSD on funder ${clientWrap.funderAddress.slice(0, 10)}… ` +
          `(sigType=${clientWrap.signatureType}). Fund this address with pUSD on Polygon / Polymarket. ` +
          `If you use a deposit wallet, set POLYMARKET_FUNDER_ADDRESS + POLYMARKET_SIGNATURE_TYPE=3 in .env and restart.`,
      );
      continue;
    }

    const balance = clobBal;
    // Keep ledger roughly in sync with venue (never invent cash)
    if (Math.abs(ledgerBalance - clobBal) > 0.01) {
      await supabaseAdmin
        .from("wallets")
        .update({ balance_usdc: clobBal })
        .eq("id", wallet.id)
        .then(
          () => undefined,
          () => undefined,
        );
    }

    const openByMarket = new Map<string, any[]>();
    for (const o of openLive ?? []) {
      const arr = openByMarket.get(o.market_id) ?? [];
      arr.push(o);
      openByMarket.set(o.market_id, arr);
    }

    let walletPlaced = false;
    const walletReasons: string[] = [];
    const spendable = Math.max(0, balance - CASH_RESERVE_USD);
    let runningExposure = exposure;
    let runningBalance = spendable;
    // Prefer markets whose DB min notional fits cash (avoid burning attempts on $600 mins).
    const fitsCash = marketsByCost.filter((m) => {
      const minSz = Math.max(Number(m.rewards_min_size ?? 0), MIN_LIVE_SHARES);
      const mid = Number(m.midpoint ?? 0.5) || 0.5;
      return minSz * mid <= spendable * 1.02;
    });
    const pool = fitsCash.length > 0 ? fitsCash : marketsByCost;
    // Small cash → cheapest first; larger cash → mild rotate for diversity.
    const candidates =
      spendable < 25
        ? pool.slice(0, MAX_MARKET_ATTEMPTS_PER_WALLET)
        : rotate(pool, Math.abs(hash(wallet.id)) % Math.max(1, pool.length)).slice(
            0,
            MAX_MARKET_ATTEMPTS_PER_WALLET,
          );
    if (fitsCash.length === 0 && spendable > 0) {
      const cheapest = marketsByCost[0];
      if (cheapest) {
        const minSz = Math.max(Number(cheapest.rewards_min_size ?? 0), MIN_LIVE_SHARES);
        const mid = Number(cheapest.midpoint ?? 0.5) || 0.5;
        walletReasons.push(
          `No market min fits cash $${spendable.toFixed(2)} (cheapest ~$${(minSz * mid).toFixed(2)} for ${minSz} sh) — top up pUSD`,
        );
      }
    }

    for (const market of candidates) {
      const yesId = market.clob_token_id_yes!;
      const noId = market.clob_token_id_no;
      const reward = getRewardParams(market);
      const roughMid = Number(market.midpoint ?? 0.5) || 0.5;
      // Fast reject: venue min size notional > cash (before book fetch)
      if (reward.minSize * roughMid > runningBalance) {
        walletReasons.push(
          `${market.name}: min notional (~$${(reward.minSize * roughMid).toFixed(2)}) > cash $${runningBalance.toFixed(2)}`,
        );
        continue;
      }

      const bookRes = await getLiveBook(yesId);
      if (!bookRes.ok || !bookRes.data) {
        walletReasons.push(`${market.name}: book fetch failed`);
        continue;
      }
      const book = bookRes.data;
      const mid = book.midpoint;
      if (!(mid > 0.01 && mid < 0.99)) {
        walletReasons.push(`${market.name}: bad midpoint ${mid}`);
        continue;
      }
      const tick = await getTickSize(yesId);
      const halfSpread = Math.min(Math.max(tick, halfSpreadSetting), reward.maxSpread / 2);

      const effectiveMode = StrategyEngine.resolveMode(mode, mid);
      const override = ExtremeOddsOverride.check(mid);

      // Per-leg budget: DN tries YES+NO — split cash so both can clear when funded.
      const wantDn = effectiveMode === "delta_neutral" && !!noId;
      const legBudget = wantDn ? runningBalance / 2 : runningBalance;
      const qBid = Number(cfg?.q_bid ?? 50);
      const targetUsd = Math.min(
        Number.isFinite(qBid) && qBid > 0 ? qBid : 50,
        Math.max(0, Math.min(balance * 0.35, legBudget)),
      );
      // Max shares this cash can buy near mid (postOnly bid ≤ mid)
      const maxSizeByCash = Math.floor((legBudget / Math.max(0.01, mid)) * 100) / 100;
      if (maxSizeByCash < reward.minSize) {
        walletReasons.push(
          `${market.name}: need ≥${reward.minSize} sh (~$${(reward.minSize * mid).toFixed(2)}) but cash allows ~${maxSizeByCash.toFixed(1)} sh`,
        );
        continue;
      }
      // Prefer strategy target, never below venue min, never above cash cap
      const idealSize = +(targetUsd / Math.max(0.01, mid)).toFixed(2);
      const baseSize = Math.min(
        maxSizeByCash,
        Math.max(reward.minSize, idealSize > 0 ? idealSize : reward.minSize),
      );

      type Quote = { tokenId: string; outcome: "YES" | "NO"; side: "BUY" | "SELL"; price: number; size: number };
      let quotes: Quote[] = [];
      if (wantDn) {
        const yesQ = DeltaNeutralStrategy.targetQuotes(mid, halfSpread, baseSize);
        quotes.push({
          tokenId: yesId,
          outcome: "YES",
          side: "BUY",
          price: snapToTick(yesQ.yesBid.price, tick),
          size: baseSize,
        });
        quotes.push({
          tokenId: noId!,
          outcome: "NO",
          side: "BUY",
          price: snapToTick(yesQ.noBid.price, tick),
          size: baseSize,
        });
      } else {
        const d = DirectionalStrategy.quotes(mid, halfSpread, baseSize, bias);
        const tokenId = bias === "YES" ? yesId : (noId ?? yesId);
        quotes.push({
          tokenId,
          outcome: bias,
          side: "BUY",
          price: snapToTick(d.bid.price, tick),
          size: baseSize,
        });
      }

      // Cash-fit resize (and drop unaffordable DN second leg → single-leg maker)
      {
        let budgetLeft = spendable;
        const fitted: Quote[] = [];
        for (const q of quotes) {
          const px = Math.max(tick, q.price);
          let sz = Math.min(q.size, Math.floor((budgetLeft / px) * 100) / 100);
          if (sz < reward.minSize) {
            // If first DN leg fit but second doesn't, still place the first.
            continue;
          }
          // Snap size to 2 decimals
          sz = +sz.toFixed(2);
          if (sz < reward.minSize) continue;
          fitted.push({ ...q, size: sz, price: snapToTick(px, tick) });
          budgetLeft -= +(sz * px).toFixed(4);
        }
        quotes = fitted;
      }
      // DELTA-NEUTRAL HARD GUARD: if the cash-fit dropped one leg of a DN pair,
      // REFUSE the market rather than resting a naked single leg. A lone leg in
      // delta_neutral mode is a directional bet wearing the wrong label — the
      // exact defect flagged in the original live-path audit.
      if (wantDn && quotes.length === 1) {
        walletReasons.push(`${market.name}: DN refuses a naked single leg (pair didn't fit)`);
        continue;
      }
      if (quotes.length === 0) {
        walletReasons.push(
          `${market.name}: no quote fits cash $${spendable.toFixed(2)} (min ${reward.minSize} sh)`,
        );
        continue;
      }

      const driftThreshold = Math.max(tick, halfSpread * 0.5);
      const existing = openByMarket.get(market.id) ?? [];
      for (const o of existing) {
        const stillFresh = quotes.some(
          (q) =>
            q.tokenId === o.token_id &&
            q.side === o.side &&
            Math.abs(Number(o.price) - q.price) <= driftThreshold,
        );
        if (stillFresh) continue;
        if (o.external_id) {
          try {
            await cancelLiveClobOrder(clientWrap.client, o.external_id);
          } catch {
            /* noop */
          }
        }
        await supabaseAdmin.rpc("cancel_pending_order", {
          _order_id: o.id,
          _reason: "cancel-replace: stale quote",
        });
        cancelled++;
      }

      // Quotes that actually made it onto the book — the only ones that can score.
      const placedQuotes: Quote[] = [];

      for (const q of quotes) {
        const notional = +(q.size * q.price).toFixed(4);
        if (runningExposure + notional > exposureLimit) {
          walletReasons.push(`${market.name}: exposure cap`);
          break;
        }
        if (runningBalance + 1e-9 < notional) {
          walletReasons.push(
            `${market.name}: balance $${runningBalance.toFixed(2)} < $${notional.toFixed(2)}`,
          );
          // Try remaining legs if any are cheaper
          continue;
        }
        if (override.triggered && effectiveMode !== "delta_neutral") {
          walletReasons.push(`${market.name}: extreme odds — skipped`);
          continue;
        }

        const clientOrderId = randomUUID();
        const { data: orderRow, error: oErr } = await supabaseAdmin
          .from("orders")
          .upsert(
            {
              wallet_id: wallet.id,
              market_id: market.id,
              side: q.side,
              price: q.price,
              size: q.size,
              filled: 0,
              status: "Pending",
              paper: false,
              token_id: q.tokenId,
              outcome: q.outcome,
              amount_usdc: notional,
              client_order_id: clientOrderId,
            },
            { onConflict: "wallet_id,client_order_id" },
          )
          .select("id")
          .single();
        if (oErr || !orderRow) {
          walletReasons.push(oErr?.message ?? "order insert failed");
          continue;
        }

        try {
          // CLOB V2 SDK (@polymarket/clob-client-v2). postOrder(order, type, postOnly, deferExec)
          const { Side, OrderType, AssetType } = await import("@polymarket/clob-client-v2");
          try {
            await clientWrap.client.updateBalanceAllowance({ asset_type: AssetType.COLLATERAL });
            await clientWrap.client.updateBalanceAllowance({
              asset_type: AssetType.CONDITIONAL,
              token_id: q.tokenId,
            });
          } catch {
            /* non-fatal */
          }
          const signed = await clientWrap.client.createOrder(
            {
              tokenID: q.tokenId,
              price: q.price,
              side: q.side === "BUY" ? Side.BUY : Side.SELL,
              size: q.size,
            },
            { negRisk: !!market.neg_risk } as any,
          );
          // postOnly=true for maker GTC quotes (arg order changed in V2)
          const posted: any = await clientWrap.client.postOrder(signed, OrderType.GTC, true, false);
          if (!posted?.success) {
            const reason = providerErrorMessage(posted, "rejected");
            await supabaseAdmin.rpc("cancel_pending_order", { _order_id: orderRow.id, _reason: reason });
            walletReasons.push(`${market.name}: ${reason}`);
            // Deposit-wallet / funder misconfig — no market will work; stop this wallet.
            if (
              /maker address not allowed|deposit wallet|signer address has to be the address of the API KEY|CLOB V2 requires/i.test(
                reason,
              )
            ) {
              walletReasons.push(
                `CLOB V2 deposit wallet required: set wallets.funder_address (or POLYMARKET_FUNDER_ADDRESS) to your Polymarket deposit wallet + signature_type=3 (POLY_1271), fund pUSD there. EOA self-funder cannot post.`,
              );
              walletPlaced = false;
              // break markets loop via flag
              (walletReasons as any)._hardStop = true;
              break;
            }
            if (
              /approval|required|allowance|insufficient|pUSD|not enough balance/i.test(reason)
            ) {
              break;
            }
            continue;
          }
          await supabaseAdmin
            .from("orders")
            .update({
              external_id: posted.orderID,
              status: posted.status === "matched" ? "PartiallyFilled" : "Open",
            })
            .eq("id", orderRow.id);
          placed++;
          walletPlaced = true;
          runningExposure += notional;
          runningBalance -= notional;
          placedQuotes.push(q);
          await reconcileLiveOrder({
            supabaseAdmin,
            client: clientWrap.client,
            order: {
              id: orderRow.id,
              wallet_id: wallet.id,
              market_id: market.id,
              external_id: posted.orderID,
              side: q.side,
              price: q.price,
              size: q.size,
              filled: 0,
              status: "Open",
              token_id: q.tokenId,
              outcome: q.outcome,
            },
          }).catch(() => undefined);
        } catch (e) {
          const reason = providerErrorMessage(e);
          try {
            await supabaseAdmin.rpc("cancel_pending_order", { _order_id: orderRow.id, _reason: reason });
          } catch {
            /* noop */
          }
          walletReasons.push(`${market.name}: ${reason}`);
          if (
            /maker address not allowed|deposit wallet|signer address has to be the address of the API KEY|CLOB V2 requires/i.test(
              reason,
            )
          ) {
            walletReasons.push(
              `CLOB V2 deposit wallet required: set funder_address + signature_type=3, fund pUSD on deposit wallet.`,
            );
            (walletReasons as any)._hardStop = true;
            break;
          }
          if (
            /approval|required|allowance|insufficient|pUSD|not enough balance/i.test(reason)
          ) {
            break;
          }
        }
      }

      // ── Score the resting quotes against Polymarket's reward program ────────
      // ONCE per market, not once per leg. Polymarket scores a maker's whole
      // book position via Q_min, so accruing per-leg would double-count a DN pair
      // against a directional quote. Needs BOTH books: the YES book fixes the
      // adjusted midpoint, and both are needed for the pro-rata denominator.
      if (placedQuotes.length > 0) {
        try {
          const yesQuote = placedQuotes.find((q) => q.outcome === "YES");
          const noQuote = placedQuotes.find((q) => q.outcome === "NO");
          const noBookRes = noId ? await getLiveBook(noId) : null;
          if (yesQuote && noQuote && noBookRes?.ok && noBookRes.data) {
            const { accrueFarmingReward } = await import("@/lib/reward-accrual.server");
            const rate = Number(
              (market as { rewards_daily_rate?: number | null }).rewards_daily_rate ?? 0,
            );
            await accrueFarmingReward(supabaseAdmin, {
              walletId: wallet.id,
              marketId: market.id,
              externalMarketId: market.id,
              paper: false,
              ratePerDay: rate,
              intervalSec: 30,
              yesPrice: yesQuote.price,
              noPrice: noQuote.price,
              // Q_min is min(Q_one, Q_two) — the pair scores on its weaker leg.
              size: Math.min(yesQuote.size, noQuote.size),
              bookYes: book,
              bookNo: noBookRes.data,
              rewardsMaxSpread: reward.maxSpread,
              rewardsMinSize: reward.minSize,
              mode: effectiveMode === "delta_neutral" ? "delta_neutral" : "directional",
            });
          }
        } catch (re) {
          console.warn("[live-tick] reward accrual:", (re as Error).message);
        }
      }

      if (walletPlaced || (walletReasons as any)._hardStop) break;
    }

    if (!walletPlaced && walletReasons.length > 0) {
      // Prefer deposit-wallet / funder errors, then cash, then first reason
      const depositish = walletReasons.find((r) =>
        /deposit wallet|maker address|funder_address|API KEY|CLOB V2/i.test(r),
      );
      const cashish = walletReasons.find((r) =>
        /cash|balance|min \d+ sh|allows ~|need ≥|top up/i.test(r),
      );
      const bookish = walletReasons.filter((r) => /book unavailable/i.test(r)).length;
      const primary = depositish ?? cashish ?? walletReasons[0];
      const suffix =
        bookish > 0 && !depositish && !cashish
          ? ` (${bookish} stale books skipped — sync markets)`
          : walletReasons.length > 1 && !depositish
            ? ` (+${walletReasons.length - 1} more)`
            : "";
      errors.push(`${wallet.label}: ${primary}${suffix}`);
    }
  }

  return {
    ok: true,
    placed,
    cancelled,
    halted,
    errors: errors.slice(0, 10),
    eligible: eligibleWallets.length,
  };
}

/**
 * Start live bot engines for every active live wallet that has a signing key.
 * Sets strategy_settings.engine_running = true (creates row if missing).
 * This is the gate behind "Eligible to trade now" / "Bot started".
 */
export const startLiveTradingEngines = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({}).parse(d ?? {}))
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: wallets, error } = await supabaseAdmin
      .from("wallets")
      .select("id,label,status,encrypted_private_key")
      .eq("user_id", context.userId)
      .eq("paper_mode", false)
      .eq("status", "active");
    if (error) throw new Error(error.message);

    if (!wallets || wallets.length === 0) {
      throw new Error(
        "No live wallets on this account. Open /wallets → Import (private key) or Generate a live wallet, then press Start again.",
      );
    }

    const withKey = wallets.filter((w) => !!w.encrypted_private_key);
    if (withKey.length === 0) {
      throw new Error(
        "Live wallets exist but none have a private key (watch-only). Import a private key on /wallets.",
      );
    }

    const defaults = {
      mode: "delta_neutral" as const,
      engine_running: true,
      exposure_limit: 500,
      daily_loss_limit: 50,
      order_cap: 50,
      extreme_odds_override: true,
    };

    let started = 0;
    const labels: string[] = [];
    for (const w of withKey) {
      const { data: existing } = await supabaseAdmin
        .from("strategy_settings")
        .select("wallet_id,exposure_limit,daily_loss_limit,order_cap,mode,engine_running")
        .eq("wallet_id", w.id)
        .maybeSingle();

      // Force engine_running=true even if a row already exists paused
      const { error: uErr } = await supabaseAdmin.from("strategy_settings").upsert(
        {
          wallet_id: w.id,
          mode: (existing?.mode as "delta_neutral" | "directional") || defaults.mode,
          exposure_limit: Number(existing?.exposure_limit ?? defaults.exposure_limit),
          daily_loss_limit: Number(existing?.daily_loss_limit ?? defaults.daily_loss_limit),
          order_cap: Number(existing?.order_cap ?? defaults.order_cap),
          extreme_odds_override: defaults.extreme_odds_override,
          engine_running: true,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "wallet_id" },
      );
      if (uErr) throw new Error(uErr.message);

      // Belt-and-suspenders: explicit update in case upsert ignored boolean
      const { error: forceErr } = await supabaseAdmin
        .from("strategy_settings")
        .update({ engine_running: true, updated_at: new Date().toISOString() })
        .eq("wallet_id", w.id);
      if (forceErr) throw new Error(forceErr.message);

      started++;
      labels.push(w.label);
    }

    // Verify
    const ids = withKey.map((w) => w.id);
    const { data: verify } = await supabaseAdmin
      .from("strategy_settings")
      .select("wallet_id,engine_running")
      .in("wallet_id", ids);
    const confirmed = (verify ?? []).filter((r) => r.engine_running).length;
    if (confirmed === 0) {
      throw new Error("Could not set engine_running=true — check strategy_settings RLS / grants");
    }

    bustLiveReadinessCache(context.userId);
    return {
      ok: true as const,
      started: confirmed,
      labels,
    };
  });

/**
 * Pause all live engines for the current user AND cancel open CLOB/DB orders.
 * Money-safe stop: no new ticks, no resting live orders left on venue.
 */
export const stopLiveTradingEngines = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({}).parse(d ?? {}))
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { cancelLiveClobOrder, createLiveClobClient, providerErrorMessage } = await import(
      "./polymarket-live.server"
    );
    // Include funder/sig when present so cancel uses same CLOB identity as place.
    let wallets: any[] | null = null;
    {
      const full = await supabaseAdmin
        .from("wallets")
        .select("id,encrypted_private_key,funder_address,signature_type")
        .eq("user_id", context.userId)
        .eq("paper_mode", false);
      if (full.error && /funder_address|signature_type|column/i.test(full.error.message)) {
        const fb = await supabaseAdmin
          .from("wallets")
          .select("id,encrypted_private_key")
          .eq("user_id", context.userId)
          .eq("paper_mode", false);
        if (fb.error) throw new Error(fb.error.message);
        wallets = fb.data;
      } else if (full.error) {
        throw new Error(full.error.message);
      } else {
        wallets = full.data;
      }
    }
    const ids = (wallets ?? []).map((w) => w.id);
    if (ids.length === 0) return { ok: true as const, paused: 0, cancelled: 0 };

    // 1) Halt engines first so the next tick cannot place while we cancel
    const { error } = await supabaseAdmin
      .from("strategy_settings")
      .update({ engine_running: false, updated_at: new Date().toISOString() })
      .in("wallet_id", ids);
    if (error) throw new Error(error.message);

    // 2) Cancel open live orders on CLOB + mark Cancelled in DB
    const { data: openOrders } = await supabaseAdmin
      .from("orders")
      .select("id, external_id, wallet_id, paper")
      .in("wallet_id", ids)
      .in("status", ["Open", "PartiallyFilled", "Pending"]);

    const walletById = new Map((wallets ?? []).map((w) => [w.id as string, w]));
    let cancelled = 0;
    const failed: string[] = [];
    for (const order of openOrders ?? []) {
      try {
        const w = walletById.get(order.wallet_id);
        const pk = w?.encrypted_private_key as string | null | undefined;
        let isGone = false;
        if (!order.paper && order.external_id && pk) {
          const { client } = await createLiveClobClient(pk, {
            funderAddress: (w as any)?.funder_address,
            signatureType: (w as any)?.signature_type,
          });
          try {
            await cancelLiveClobOrder(client, order.external_id);
          } catch (cancelErr) {
            const msg = providerErrorMessage(cancelErr);
            if (/not found|already|filled|canceled|cancelled|invalid order/i.test(msg)) {
              isGone = true;
            } else {
              throw cancelErr;
            }
          }
        }
        const { error: cErr } = await supabaseAdmin
          .from("orders")
          .update({ status: "Cancelled", updated_at: new Date().toISOString() })
          .eq("id", order.id);
        if (cErr) throw cErr;
        cancelled += 1;
      } catch (e) {
        failed.push(providerErrorMessage(e));
      }
    }

    bustLiveReadinessCache(context.userId);
    return {
      ok: true as const,
      paused: ids.length,
      cancelled,
      cancel_errors: failed.slice(0, 5),
    };
  });

/**
 * Pause all PAPER engines and cancel open paper orders (no CLOB).
 * Money-safe sim stop: no more maker quotes resting in the sim book.
 */
export const stopPaperTradingEngines = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({}).parse(d ?? {}))
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: wallets } = await supabaseAdmin
      .from("wallets")
      .select("id")
      .eq("user_id", context.userId)
      .eq("paper_mode", true);
    const ids = (wallets ?? []).map((w) => w.id);
    if (ids.length === 0) return { ok: true as const, paused: 0, cancelled: 0 };

    const { error } = await supabaseAdmin
      .from("strategy_settings")
      .update({ engine_running: false, updated_at: new Date().toISOString() })
      .in("wallet_id", ids);
    if (error) throw new Error(error.message);

    const { data: cancelledRows, error: cErr } = await supabaseAdmin
      .from("orders")
      .update({ status: "Cancelled", updated_at: new Date().toISOString() })
      .in("wallet_id", ids)
      .in("status", ["Open", "PartiallyFilled", "Pending"])
      .select("id");
    if (cErr) throw new Error(cErr.message);

    return {
      ok: true as const,
      paused: ids.length,
      cancelled: cancelledRows?.length ?? 0,
    };
  });

/**
 * Start all paper engines (owned paper wallets). Fast start for sim desk.
 */
export const startPaperTradingEngines = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({}).parse(d ?? {}))
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: wallets, error } = await supabaseAdmin
      .from("wallets")
      .select("id,label")
      .eq("user_id", context.userId)
      .eq("paper_mode", true)
      .eq("status", "active");
    if (error) throw new Error(error.message);
    if (!wallets?.length) {
      throw new Error("No paper wallets — open dashboard to seed paper wallets first");
    }

    // Paper phase (Tranche 2): all paper wallets run identical Delta-Neutral.
    // Directional is intentionally disabled on Start — set it per-wallet later.
    const defaults = {
      mode: "delta_neutral" as const,
      engine_running: true,
      exposure_limit: 5000,
      daily_loss_limit: 500,
      order_cap: 200,
      extreme_odds_override: true,
    };

    let started = 0;
    for (const w of wallets) {
      const { data: existing } = await supabaseAdmin
        .from("strategy_settings")
        .select("exposure_limit,daily_loss_limit,order_cap,mode")
        .eq("wallet_id", w.id)
        .maybeSingle();
      const { error: uErr } = await supabaseAdmin.from("strategy_settings").upsert(
        {
          wallet_id: w.id,
          mode: defaults.mode, // always DN for shared paper runs
          exposure_limit: Number(existing?.exposure_limit ?? defaults.exposure_limit),
          daily_loss_limit: Number(existing?.daily_loss_limit ?? defaults.daily_loss_limit),
          order_cap: Number(existing?.order_cap ?? defaults.order_cap),
          extreme_odds_override: defaults.extreme_odds_override,
          engine_running: true,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "wallet_id" },
      );
      if (uErr) throw new Error(uErr.message);
      started += 1;
    }
    return { ok: true as const, started };
  });

export const liveTradingPreflight = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: wallets, error } = await supabaseAdmin
      .from("wallets")
      .select("id,label,status,paper_mode,balance_usdc,encrypted_private_key,strategy_settings(engine_running)")
      .eq("user_id", context.userId)
      .eq("paper_mode", false);
    if (error) throw new Error(error.message);

    const blockers: Blocker[] = [];
    let eligible = 0;
    for (const w of wallets ?? []) {
      const ss = (w as any).strategy_settings;
      const row = Array.isArray(ss) ? ss[0] : ss;
      const running = !!row?.engine_running;
      const reasons: string[] = [];
      if (w.status !== "active") reasons.push(`Wallet ${w.status}`);
      if (!w.encrypted_private_key) reasons.push("No private key on file (watch-only)");
      if (!running) reasons.push("Engine paused — press Start");
      // Ledger balance is a soft hint only — real gate is CLOB pUSD inside the tick.
      if (Number(w.balance_usdc ?? 0) < MIN_LIVE_BALANCE_USD) {
        reasons.push(
          `Ledger $${Number(w.balance_usdc ?? 0).toFixed(2)} (CLOB pUSD verified on tick — fund deposit wallet if $0)`,
        );
      }
      // Still count as eligible for autopilot if key + engine on (tick reports real CLOB errors)
      if (!w.encrypted_private_key || w.status !== "active" || !running) {
        blockers.push({ wallet_id: w.id, label: w.label, reason: reasons.join(" · ") || "not ready" });
        continue;
      }
      if (reasons.length > 0) {
        blockers.push({ wallet_id: w.id, label: w.label, reason: reasons.join(" · ") });
      }
      eligible++;
    }
    return { eligible, total: wallets?.length ?? 0, blockers };
  });

/** Per-user readiness cache — CLOB probes are slow; avoid redoing them every poll. */
const readinessCache = new Map<string, { exp: number; value: LiveReadinessResult }>();
const READINESS_TTL_MS = 28_000;
/** Invalidate after start/stop so UI updates immediately. */
export function bustLiveReadinessCache(userId?: string) {
  if (userId) readinessCache.delete(userId);
  else readinessCache.clear();
}

/** Full live readiness for dashboard (never returns secret values). */
export const liveTradingReadiness = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<LiveReadinessResult> => {
    const cached = readinessCache.get(context.userId);
    if (cached && cached.exp > Date.now()) return cached.value;

    const checks: ReadinessCheck[] = [];
    const hasServiceRole = !!process.env.SUPABASE_SERVICE_ROLE_KEY;
    const hasWalletKey = !!process.env.WALLET_ENCRYPTION_KEY;
    const hasCron = !!process.env.CRON_SECRET;

    checks.push({
      key: "service_role",
      label: "Supabase service role",
      ok: hasServiceRole,
      detail: hasServiceRole
        ? "SUPABASE_SERVICE_ROLE_KEY is set"
        : "Missing SUPABASE_SERVICE_ROLE_KEY — cannot load keys or write orders",
      severity: "critical",
    });
    checks.push({
      key: "wallet_encryption",
      label: "Wallet encryption key",
      ok: hasWalletKey,
      detail: hasWalletKey
        ? "WALLET_ENCRYPTION_KEY is set"
        : "Missing WALLET_ENCRYPTION_KEY — cannot sign CLOB orders",
      severity: "critical",
    });
    checks.push({
      key: "cron_secret",
      label: "Cron secret (headless ticks)",
      ok: hasCron,
      detail: hasCron
        ? "CRON_SECRET set — /api/public/live-tick works without a browser"
        : "CRON_SECRET missing — live bot only runs with Live tab open",
      severity: "warn",
    });

    // Fast CLOB ping — single /ok probe (2.5s). Full path list was slow on bad networks.
    let clobOk = false;
    let clobDetail = "Unreachable";
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      const r = await fetch("https://clob.polymarket.com/ok", {
        signal: ctrl.signal,
        headers: { accept: "application/json", "user-agent": "polyboot-readiness/1.0" },
      });
      clearTimeout(t);
      if (r.ok) {
        clobOk = true;
        clobDetail = "clob.polymarket.com OK";
      } else {
        clobDetail = `CLOB /ok HTTP ${r.status}`;
      }
    } catch (e) {
      const cause = (e as Error & { cause?: { code?: string } }).cause;
      clobDetail = `CLOB unreachable (${cause?.code || (e as Error).message || e})`;
    }
    checks.push({
      key: "clob",
      label: "Polymarket CLOB",
      ok: clobOk,
      detail: clobDetail,
      severity: "critical",
    });

    let wallets: any[] = [];
    let markets = 0;
    let adminError: string | null = null;
    let supabaseAdmin: Awaited<
      typeof import("@/integrations/supabase/client.server")
    >["supabaseAdmin"] | null = null;
    if (hasServiceRole) {
      try {
        ({ supabaseAdmin } = await import("@/integrations/supabase/client.server"));
        // Prefer full wallet row (funder_address / signature_type when columns exist)
        const [{ data: wRows, error: wErr }, mRes] = await Promise.all([
          supabaseAdmin
            .from("wallets")
            .select("*, strategy_settings(engine_running,mode)")
            .eq("user_id", context.userId)
            .eq("paper_mode", false),
          supabaseAdmin
            .from("markets")
            .select("id", { count: "exact", head: true })
            .eq("status", "Active")
            .not("clob_token_id_yes", "is", null),
        ]);
        if (wErr) {
          // Fallback if * or join shape fails
          const fb = await supabaseAdmin
            .from("wallets")
            .select(
              "id,label,status,balance_usdc,address,encrypted_private_key,strategy_settings(engine_running,mode)",
            )
            .eq("user_id", context.userId)
            .eq("paper_mode", false);
          if (fb.error) adminError = wErr.message;
          else wallets = fb.data ?? [];
        } else wallets = wRows ?? [];
        markets = mRes.count ?? 0;
        if (mRes.error && !adminError) adminError = mRes.error.message;

        // Always load engine_running from strategy_settings table (more reliable than embed)
        if (supabaseAdmin && wallets.length > 0) {
          const ids = wallets.map((w) => w.id);
          const { data: ssRows } = await supabaseAdmin
            .from("strategy_settings")
            .select("wallet_id,engine_running,mode")
            .in("wallet_id", ids);
          const byWid = new Map((ssRows ?? []).map((r) => [r.wallet_id, r]));
          for (const w of wallets) {
            const s = byWid.get(w.id);
            if (s) {
              (w as any).strategy_settings = {
                engine_running: s.engine_running,
                mode: s.mode,
              };
            }
          }
        }
      } catch (e) {
        adminError = (e as Error).message ?? String(e);
      }
    } else {
      adminError = "Service role missing — wallet scan skipped";
    }

    checks.push({
      key: "db",
      label: "Database access",
      ok: !adminError,
      detail: adminError ?? "Service role can read wallets and markets",
      severity: adminError ? "critical" : "info",
    });

    const blockers: Blocker[] = [];
    let withKey = 0;
    let funded = 0;
    let running = 0;
    let eligible = 0;
    let decryptOk = 0;
    let decryptFail = 0;

    const engineOn = (w: any): boolean => {
      const ss = w.strategy_settings;
      const row = Array.isArray(ss) ? ss[0] : ss;
      return !!row?.engine_running;
    };

    for (const w of wallets) {
      const isRunning = engineOn(w);
      const hasKey = !!w.encrypted_private_key;
      const bal = Number(w.balance_usdc ?? 0);
      if (hasKey) withKey++;
      if (bal >= MIN_LIVE_BALANCE_USD) funded++;
      if (isRunning) running++;

      const reasons: string[] = [];
      if (w.status !== "active") reasons.push(`Wallet ${w.status}`);
      if (!hasKey) reasons.push("No private key (watch-only)");
      if (!isRunning) reasons.push("Engine paused — press Start");
      if (bal < MIN_LIVE_BALANCE_USD) {
        reasons.push(`Balance $${bal.toFixed(2)} below $${MIN_LIVE_BALANCE_USD} min`);
      }

      // Decrypt at most 2 keys for speed (full vault check not needed every poll)
      if (hasKey && hasWalletKey && decryptOk + decryptFail < 2) {
        try {
          const { decryptSecret } = await import("./key-vault.server");
          const pk = decryptSecret(w.encrypted_private_key as string);
          if (pk && pk.length >= 64) decryptOk++;
          else {
            decryptFail++;
            reasons.push("Key decrypt empty");
          }
        } catch (e) {
          decryptFail++;
          reasons.push(`Key decrypt failed: ${(e as Error).message ?? e}`);
        }
      }

      // Eligible for autopilot attempts: active + key + engine (CLOB funds checked on tick)
      const hardBlock =
        w.status !== "active" ||
        !hasKey ||
        !isRunning ||
        reasons.some((r) => /decrypt|watch-only|paused|Wallet /i.test(r));
      if (!hardBlock) eligible++;
      if (reasons.length > 0) {
        blockers.push({ wallet_id: w.id, label: w.label, reason: reasons.join(" · ") });
      }
    }

    checks.push({
      key: "live_wallets",
      label: "Live wallets",
      ok: wallets.length > 0,
      detail:
        wallets.length === 0
          ? "No live wallets — generate/import on /wallets"
          : `${wallets.length} live · ${withKey} with key · ${funded} funded · ${running} running`,
      severity: wallets.length === 0 ? "critical" : "info",
    });
    checks.push({
      key: "signing_key",
      label: "Signing key on file",
      ok: withKey > 0,
      detail: withKey > 0 ? `${withKey} wallet(s) have keys` : "All watch-only",
      severity: "critical",
    });
    checks.push({
      key: "funded",
      label: "App pUSD ledger",
      ok: funded > 0,
      detail:
        funded > 0
          ? `${funded} wallet(s) ledger ≥ $${MIN_LIVE_BALANCE_USD} pUSD`
          : `App ledger $0 pUSD — CLOB venue pUSD is checked below`,
      severity: "warn",
    });
    const engineDetailEarly =
      wallets.length === 0
        ? "No live wallets — import/generate on /wallets first"
        : withKey === 0
          ? "No live wallet has a signing key"
          : running > 0
            ? `${running} live engine_running`
            : "Engine OFF — click Start Live Bot on this card (or Bot Control Start)";
    checks.push({
      key: "engine",
      label: "Bot started",
      ok: running > 0,
      detail: engineDetailEarly,
      severity: wallets.length === 0 || withKey === 0 ? "critical" : "critical",
    });
    if (hasWalletKey && withKey > 0) {
      checks.push({
        key: "decrypt",
        label: "Key decryption",
        ok: decryptFail === 0 && decryptOk > 0,
        detail:
          decryptFail === 0
            ? `Decrypted ${decryptOk} key(s)`
            : `${decryptFail} decrypt failure(s) — encryption key mismatch?`,
        severity: "critical",
      });
    }
    checks.push({
      key: "markets",
      label: "Tradable markets",
      ok: markets > 0,
      detail:
        markets > 0
          ? `${markets} Active markets with CLOB tokens`
          : "No markets — run POST /api/public/sync-markets with x-cron-secret",
      severity: "warn",
    });

    // Probe REAL CLOB collateral — only top 1–2 key wallets (createLiveClobClient is expensive).
    // Prefer running engines, then imported keys. Rest use ledger until next deep check.
    let clobCollateralOk = false;
    let clobCollateralDetail = "Skipped (no key wallet or CLOB down)";
    let bestClobUsd = 0;
    let bestClobLabel = "";
    const clobByWallet = new Map<string, number>();
    const clobLines: string[] = [];

    if (hasServiceRole && hasWalletKey && withKey > 0 && clobOk) {
      const { createLiveClobClient, getClobCollateralDetailed } = await import(
        "./polymarket-live.server"
      );
      const keyWallets = wallets.filter((w) => w.encrypted_private_key);
      keyWallets.sort((a, b) => {
        const runScore = (w: any) => (engineOn(w) ? 0 : 1);
        const srcScore = (w: any) =>
          w.source === "imported" ? 0 : w.source === "generated" ? 2 : 1;
        return runScore(a) - runScore(b) || srcScore(a) - srcScore(b);
      });
      // Cap probes — full multi-wallet CLOB auth was the main Live UI stall
      const toProbe = keyWallets.slice(0, 2);

      for (const probe of toProbe) {
        try {
          const wrap = await createLiveClobClient(probe.encrypted_private_key as string, {
            funderAddress: (probe as any).funder_address,
            signatureType: (probe as any).signature_type,
          });
          // createLiveClobClient already probes collateral into wrap.clobUsd
          let usd =
            typeof wrap.clobUsd === "number" && wrap.clobUsd > 0 ? wrap.clobUsd : 0;
          if (usd <= 0) {
            const det = await getClobCollateralDetailed(wrap.client);
            usd = det.usd;
            if (det.error) {
              clobLines.push(`${probe.label}: $${usd.toFixed(4)} (err=${det.error})`);
            }
          }
          clobByWallet.set(probe.id, usd);
          clobLines.push(`${probe.label}: $${usd.toFixed(4)} (sig=${wrap.signatureType})`);
          if (usd > bestClobUsd) {
            bestClobUsd = usd;
            bestClobLabel = probe.label;
          }
          const ledger = Number(probe.balance_usdc ?? 0);
          if (supabaseAdmin && Math.abs(ledger - usd) > 0.0001 && !Number.isNaN(usd)) {
            await supabaseAdmin
              .from("wallets")
              .update({ balance_usdc: usd })
              .eq("id", probe.id)
              .then(
                () => undefined,
                () => undefined,
              );
            probe.balance_usdc = usd;
          }

        } catch (e) {
          clobLines.push(`${probe.label}: probe failed — ${(e as Error).message ?? e}`);
          clobByWallet.set(probe.id, 0);
        }
      }
      // Seed non-probed wallets from ledger so eligible math still works
      for (const w of keyWallets) {
        if (!clobByWallet.has(w.id)) {
          clobByWallet.set(w.id, Number(w.balance_usdc ?? 0));
        }
      }

      clobCollateralOk = bestClobUsd >= MIN_LIVE_BALANCE_USD;
      funded = wallets.filter((w) => Number(w.balance_usdc ?? 0) >= MIN_LIVE_BALANCE_USD).length;

      if (clobCollateralOk) {
        clobCollateralDetail = `Best CLOB pUSD ≈ $${bestClobUsd.toFixed(4)} (${bestClobLabel}). ${clobLines.join(" · ")}`;
      } else if (bestClobUsd > 0) {
        clobCollateralDetail = `CLOB pUSD ≈ $${bestClobUsd.toFixed(4)} below $${MIN_LIVE_BALANCE_USD} min — top up. ${clobLines.join(" · ")}`;
      } else {
        clobCollateralDetail =
          clobLines.length > 0
            ? `CLOB pUSD = $0 on all live wallets — fund pUSD (demo ledger is not real). ${clobLines.join(" · ")}`
            : "CLOB probe skipped / failed";
      }
    }

    // Rebuild blockers + eligible AFTER CLOB sync (honest venue cash + engine)
    blockers.length = 0;
    eligible = 0;
    running = 0;
    funded = 0;
    for (const w of wallets) {
      const isRunning = engineOn(w);
      const hasKey = !!w.encrypted_private_key;
      const bal = Number(w.balance_usdc ?? 0);
      const clobUsd = clobByWallet.get(w.id);
      const venueCash = clobUsd != null ? clobUsd : bal;
      if (bal >= MIN_LIVE_BALANCE_USD || venueCash >= MIN_LIVE_BALANCE_USD) funded++;
      if (isRunning) running++;

      const reasons: string[] = [];
      if (w.status !== "active") reasons.push(`Wallet ${w.status}`);
      if (!hasKey) reasons.push("No private key (watch-only)");
      if (!isRunning) reasons.push("Engine OFF — click Start Live Bot");
      if (venueCash < MIN_LIVE_BALANCE_USD) {
        reasons.push(
          `CLOB/ledger $${venueCash.toFixed(4)} below $${MIN_LIVE_BALANCE_USD} min (demo $100 ≠ real)`,
        );
      }

      const hardBlock =
        w.status !== "active" ||
        !hasKey ||
        !isRunning ||
        venueCash < MIN_LIVE_BALANCE_USD;
      if (!hardBlock) eligible++;
      if (reasons.length > 0) {
        blockers.push({ wallet_id: w.id, label: w.label, reason: reasons.join(" · ") });
      }
    }

    // Patch earlier check rows that depend on post-CLOB numbers
    const engineCheck = checks.find((c) => c.key === "engine");
    if (engineCheck) {
      engineCheck.ok = running > 0;
      engineCheck.detail =
        wallets.length === 0
          ? "No live wallets — import/generate on /wallets first"
          : withKey === 0
            ? "No live wallet has a signing key"
            : running > 0
              ? `${running} live engine_running=true`
              : "Engine OFF — click Start Live Bot below (sets engine_running=true)";
    }
    const fundedCheck = checks.find((c) => c.key === "funded");
    if (fundedCheck) {
      fundedCheck.ok = funded > 0;
      fundedCheck.detail =
        funded > 0
          ? `${funded} wallet(s) ≥ $${MIN_LIVE_BALANCE_USD} pUSD (ledger synced from CLOB)`
          : `App ledger $0 pUSD — fund CLOB / deposit wallet (not demo numbers)`;
    }
    const liveWalletsCheck = checks.find((c) => c.key === "live_wallets");
    if (liveWalletsCheck && wallets.length > 0) {
      liveWalletsCheck.detail = `${wallets.length} live · ${withKey} with key · ${funded} funded · ${running} running`;
    }

    const eligibleDetail =
      eligible > 0
        ? `${eligible} wallet(s) ready (key + engine ON + CLOB/ledger ≥ $${MIN_LIVE_BALANCE_USD})`
        : blockers.length > 0
          ? blockers.map((b) => `${b.label}: ${b.reason}`).join(" | ")
          : wallets.length === 0
            ? "No live wallets — import on /wallets"
            : "Not ready — press Start Live Bot after funding CLOB pUSD";

    checks.push({
      key: "eligible",
      label: "Eligible to trade now",
      ok: eligible > 0,
      detail: eligibleDetail,
      severity: "critical",
    });
    checks.push({
      key: "clob_collateral",
      label: "CLOB pUSD balance",
      ok: clobCollateralOk,
      detail: clobCollateralDetail,
      severity: "critical",
    });

    const envFunder = !!process.env.POLYMARKET_FUNDER_ADDRESS?.trim();
    const envSig3 = Number(process.env.POLYMARKET_SIGNATURE_TYPE ?? 0) === 3;
    const anyFunderCol = wallets.some((w) => !!(w as any).funder_address);
    const anySig3 = wallets.some((w) => Number((w as any).signature_type ?? 0) === 3);
    // E2E-proved: EOA self-funder → "maker address not allowed"; POLY_1271 self-funder
    // → "signer has to be the API KEY". Real posts need funder ≠ EOA (deposit wallet).
    const hasExternalFunder =
      envFunder ||
      wallets.some((w) => {
        const f = String((w as any).funder_address ?? "").toLowerCase();
        const addr = String((w as any).address ?? "").toLowerCase();
        return f.length >= 40 && addr.length >= 40 && f !== addr;
      });
    // External funder is the hard gate; sig type 3 is recommended with it
    const depositReady = hasExternalFunder;
    checks.push({
      key: "allowance_note",
      label: "Deposit wallet (CLOB V2)",
      ok: depositReady && bestClobUsd > 0,
      detail: depositReady
        ? bestClobUsd > 0
          ? `External funder / POLY_1271 configured · CLOB pUSD ≈ $${bestClobUsd.toFixed(4)}. Ready to post when engine is ON.`
          : `Funder/sig configured but CLOB pUSD is $0 — fund the deposit wallet with pUSD on Polygon.`
        : bestClobUsd > 0
          ? `CLOB shows ≈$${bestClobUsd.toFixed(4)} but this is a self-funder EOA. CLOB V2 rejects posts ("maker not allowed" / "signer must be API KEY"). Deploy Polymarket deposit wallet, set funder_address ≠ EOA + signature_type=3, fund pUSD there.`
          : "No deposit wallet. CLOB V2 requires POLY_1271 deposit wallet (funder ≠ EOA), fund pUSD, set POLYMARKET_FUNDER_ADDRESS + POLYMARKET_SIGNATURE_TYPE=3 (or wallet columns).",
      severity: depositReady && bestClobUsd > 0 ? "info" : "critical",
    });

    const criticalFail = checks.filter((c) => c.severity === "critical" && !c.ok).length;
    const done = checks.filter((c) => c.ok).length;

    const result: LiveReadinessResult = {
      ready: criticalFail === 0 && eligible > 0 && clobOk && hasServiceRole && hasWalletKey,
      score: { done, total: checks.length },
      checks,
      wallets: { total: wallets.length, withKey, funded, running, eligible },
      markets,
      blockers,
      checkedAt: new Date().toISOString(),
    };
    readinessCache.set(context.userId, { exp: Date.now() + READINESS_TTL_MS, value: result });
    return result;
  });

export const liveTradingTick = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({}).parse(data ?? {}))
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // funder_address / signature_type are optional columns — select * so missing cols still work via join shape
    // Select * so optional funder_address / signature_type columns are included when present
    const { data: wallets, error } = await supabaseAdmin
      .from("wallets")
      .select("*, strategy_settings(*)")
      .eq("user_id", context.userId)
      .eq("paper_mode", false)
      .eq("status", "active")
      .not("encrypted_private_key", "is", null);
    if (error) throw new Error(error.message);

    // Engine must be ON. Real CLOB balance is verified inside the tick (ledger can be fake).
    const eligible = (wallets ?? []).filter((w) => {
      const ss = (w as any).strategy_settings;
      const row = Array.isArray(ss) ? ss[0] : ss;
      return row?.engine_running === true;
    }) as LiveWallet[];

    return runLiveTickForWallets(eligible, supabaseAdmin);
  });

function hash(s: string) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
  return h;
}

function rotate<T>(items: T[], offset: number): T[] {
  if (items.length === 0) return items;
  const n = offset % items.length;
  return [...items.slice(n), ...items.slice(0, n)];
}
