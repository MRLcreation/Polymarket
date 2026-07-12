// Pure portfolio accounting — the single source of truth for every balance,
// PnL and equity number shown on the dashboard. Kept free of React / Supabase
// imports so the math can be unit-tested in isolation (see __tests__/portfolio.test.ts)
// and reused by the `usePortfolio` hook.
//
// Accounting model (verified against fill_trade_and_settle):
//   • wallets.balance      = STARTING balance (set at seed, restored on reset)
//   • wallets.balance_usdc = current free pUSD cash (debited on BUY, credited on SELL)
//   • wallets.rewards_usdc = LP rewards bucket (separate from pUSD cash)
//   • wallets.pnl_24h      = LIFETIME realized-PnL accumulator (mislabeled column)
//   • positions.avg_price  = cost basis; positions.last_mark = current mark
//
// Two identities always hold and are surfaced to the user for trust:
//   Total Equity = Cash + Reserved(open orders) + Position Market Value + Rewards
//   Total Equity = Starting + Realized(lifetime) + Unrealized + Rewards

export type WalletRow = {
  id: string;
  label: string;
  role: string;
  balance: number | null; // starting balance
  balance_usdc: number | null; // current cash
  rewards_usdc: number | null;
  pnl_24h: number | null; // lifetime realized accumulator (mislabeled)
};

export type PositionRow = {
  id: string;
  wallet_id: string;
  market_id: string | null;
  quantity: number | null;
  avg_price: number | null;
  last_mark: number | null;
  entry_time: string | null;
  side: string | null;
  outcome: string | null;
  market_name: string | null;
};

export type TradeRow = {
  wallet_id: string;
  pnl: number | null;
  side: string | null;
  price: number | null;
  size: number | null;
  executed_at: string;
};

export type OpenOrderRow = {
  wallet_id: string;
  side: string | null;
  price: number | null;
  size: number | null;
  filled: number | null;
};

// When the REALISM fill engine shipped (force-fills off, real-book fills only).
// Realized PnL before this moment includes profit manufactured by the old
// demo fill engine; after it, every realized dollar is market-earned.
export const REALISM_ERA_START = Date.UTC(2026, 6, 4, 10, 30, 0); // 2026-07-04 10:30Z

export type RealizedWindows = {
  today: number; // since UTC midnight
  h24: number;
  d7: number;
  d30: number;
  lifetime: number;
  realismEra: number; // market-earned only (trades after REALISM_ERA_START)
};

// Traded notional (Σ |price × size|) — both BUY and SELL fills count as volume.
export type VolumeWindows = {
  today: number; // since UTC midnight
  h24: number;
  d7: number;
  d30: number;
};

export type PortfolioPosition = {
  id: string;
  walletId: string;
  marketId: string;
  marketName: string;
  outcome: string;
  side: string;
  quantity: number;
  entryPrice: number; // avg cost
  currentPrice: number; // mark
  invested: number; // qty × avg
  marketValue: number; // qty × mark
  unrealized: number;
  roi: number; // %
  heldMs: number;
};

export type PortfolioWallet = {
  id: string;
  label: string;
  role: string;
  startingBalance: number;
  cash: number;
  rewards: number;
  reservedCash: number;
  positionsCost: number;
  marketValue: number;
  unrealized: number;
  realizedLifetime: number;
  realizedToday: number;
  equity: number;
  roi: number; // %
};

export type Portfolio = {
  cash: number;
  rewards: number;
  startingBalance: number;
  positionsCost: number; // capital invested (cost basis)
  marketValue: number; // current market value of positions
  unrealized: number;
  reservedCash: number; // cash locked in open BUY orders
  equity: number; // total account value
  // Directional (unhedged) notional = Σ per market of the unmatched leg's value.
  // ~0 means the book is delta-neutral (equity is stable); >0 means that much
  // value is exposed to price direction (equity will wobble by ~this).
  netExposure: number;
  // Books-balance check: equity − (starting + realized lifetime + unrealized +
  // rewards). ~0 when accounting is sound; any other value means money moved
  // outside the trade ledger (surfaced in the UI instead of hidden).
  unaccounted: number;
  roi: number; // %
  realized: RealizedWindows;
  volume: VolumeWindows; // traded notional over each window
  netToday: number; // realized.today + unrealized
  winRate: number | null;
  bestTrade: number;
  worstTrade: number;
  buyCount: number;
  sellCount: number;
  walletCount: number;
  positionCount: number;
  wallets: PortfolioWallet[];
  positions: PortfolioPosition[];
  hasRealizedData: boolean; // false when no trades carry PnL (live mode) → UI shows "—"
};

export const EMPTY_PORTFOLIO: Portfolio = {
  cash: 0,
  rewards: 0,
  startingBalance: 0,
  positionsCost: 0,
  marketValue: 0,
  unrealized: 0,
  reservedCash: 0,
  equity: 0,
  netExposure: 0,
  unaccounted: 0,
  roi: 0,
  realized: { today: 0, h24: 0, d7: 0, d30: 0, lifetime: 0, realismEra: 0 },
  volume: { today: 0, h24: 0, d7: 0, d30: 0 },
  netToday: 0,
  winRate: null,
  bestTrade: 0,
  worstTrade: 0,
  buyCount: 0,
  sellCount: 0,
  walletCount: 0,
  positionCount: 0,
  wallets: [],
  positions: [],
  hasRealizedData: false,
};

const num = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

function utcMidnight(now: number): number {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Combine raw wallet / position / trade / open-order rows into one reconciled
 * Portfolio snapshot. `now` is injected for deterministic time-window bucketing
 * in tests.
 */
export function aggregatePortfolio(input: {
  wallets: WalletRow[];
  positions: PositionRow[];
  trades: TradeRow[];
  openOrders: OpenOrderRow[];
  now?: number;
}): Portfolio {
  const now = input.now ?? Date.now();
  const wallets = input.wallets ?? [];
  const positions = input.positions ?? [];
  const trades = input.trades ?? [];
  const openOrders = input.openOrders ?? [];

  if (wallets.length === 0) return EMPTY_PORTFOLIO;

  // ── Reserved cash: remaining notional of resting BUY orders, per wallet ──
  const reservedByWallet = new Map<string, number>();
  for (const o of openOrders) {
    if ((o.side ?? "").toUpperCase() !== "BUY") continue;
    const remaining = Math.max(0, num(o.size) - num(o.filled));
    reservedByWallet.set(
      o.wallet_id,
      (reservedByWallet.get(o.wallet_id) ?? 0) + remaining * num(o.price),
    );
  }

  // ── Positions: cost / market value / unrealized, per wallet + detail rows ──
  const costByWallet = new Map<string, number>();
  const markByWallet = new Map<string, number>();
  const positionDetail: PortfolioPosition[] = [];
  // Per (wallet, market) YES/NO legs, for the directional-exposure metric.
  const legByMarket = new Map<string, { yesQty: number; yesMark: number; noQty: number; noMark: number }>();
  for (const p of positions) {
    const qty = num(p.quantity);
    if (qty <= 0) continue;
    const avg = num(p.avg_price);
    const mark = p.last_mark != null ? num(p.last_mark) : avg;
    const invested = qty * avg;
    const marketValue = qty * mark;
    const unrealized = marketValue - invested;
    costByWallet.set(p.wallet_id, (costByWallet.get(p.wallet_id) ?? 0) + invested);
    markByWallet.set(p.wallet_id, (markByWallet.get(p.wallet_id) ?? 0) + marketValue);
    const mktKey = `${p.wallet_id}|${p.market_id ?? ""}`;
    const leg = legByMarket.get(mktKey) ?? { yesQty: 0, yesMark: 0, noQty: 0, noMark: 0 };
    if ((p.outcome ?? "").toUpperCase() === "NO") { leg.noQty += qty; leg.noMark = mark; }
    else { leg.yesQty += qty; leg.yesMark = mark; }
    legByMarket.set(mktKey, leg);
    positionDetail.push({
      id: p.id,
      walletId: p.wallet_id,
      marketId: (p.market_id ?? "").toString(),
      marketName: p.market_name ?? "—",
      outcome: (p.outcome ?? p.side ?? "").toString(),
      side: (p.side ?? "").toString(),
      quantity: qty,
      entryPrice: avg,
      currentPrice: mark,
      invested,
      marketValue,
      unrealized,
      roi: invested > 0 ? (unrealized / invested) * 100 : 0,
      heldMs: p.entry_time ? Math.max(0, now - new Date(p.entry_time).getTime()) : 0,
    });
  }
  positionDetail.sort((a, b) => Math.abs(b.marketValue) - Math.abs(a.marketValue));

  // ── Directional exposure: value of the unmatched leg in each market ──
  // A matched YES/NO pair is delta-neutral (worth ~$1/pair at settlement); only
  // the |yesQty − noQty| unmatched shares carry price risk and make equity wobble.
  let netExposure = 0;
  for (const leg of legByMarket.values()) {
    const diff = leg.yesQty - leg.noQty;
    netExposure += diff > 0 ? diff * leg.yesMark : -diff * leg.noMark;
  }

  // ── Realized PnL windows (per wallet + aggregate) from trades ──
  const todayStart = utcMidnight(now);
  const h24 = now - 24 * 3_600_000;
  const d7 = now - 7 * 86_400_000;
  const d30 = now - 30 * 86_400_000;
  const realizedTodayByWallet = new Map<string, number>();
  const realized: RealizedWindows = { today: 0, h24: 0, d7: 0, d30: 0, lifetime: 0, realismEra: 0 };
  const volume: VolumeWindows = { today: 0, h24: 0, d7: 0, d30: 0 };
  const sellPnls: number[] = [];
  let buyCount = 0;
  let sellCount = 0;
  let hasPnl = false;
  for (const t of trades) {
    const pnl = num(t.pnl);
    if (t.pnl != null && pnl !== 0) hasPnl = true;
    const ts = new Date(t.executed_at).getTime();
    const notional = Math.abs(num(t.price)) * Math.abs(num(t.size));
    if (ts >= REALISM_ERA_START) realized.realismEra += pnl; // market-earned only
    if (ts >= d30) { realized.d30 += pnl; volume.d30 += notional; }
    if (ts >= d7) { realized.d7 += pnl; volume.d7 += notional; }
    if (ts >= h24) { realized.h24 += pnl; volume.h24 += notional; }
    if (ts >= todayStart) {
      realized.today += pnl;
      volume.today += notional;
      realizedTodayByWallet.set(t.wallet_id, (realizedTodayByWallet.get(t.wallet_id) ?? 0) + pnl);
    }
    const side = (t.side ?? "").toUpperCase();
    if (side === "SELL") {
      sellCount += 1;
      if (ts >= h24) sellPnls.push(pnl);
    } else if (side === "BUY") {
      buyCount += 1;
    }
  }

  // ── Per-wallet reconciliation ──
  const walletCards: PortfolioWallet[] = wallets.map((w) => {
    const starting = num(w.balance);
    const cash = num(w.balance_usdc);
    const rewards = num(w.rewards_usdc);
    const positionsCost = costByWallet.get(w.id) ?? 0;
    const marketValue = markByWallet.get(w.id) ?? 0;
    const reservedCash = reservedByWallet.get(w.id) ?? 0;
    // Trading equity excludes estimated rewards (not venue cash / not trade PnL).
    const tradingEquity = cash + marketValue;
    const equity = tradingEquity + rewards;
    return {
      id: w.id,
      label: w.label,
      role: w.role,
      startingBalance: starting,
      cash,
      rewards, // ESTIMATED farming credit only — do not treat as realized edge
      reservedCash,
      positionsCost,
      marketValue,
      unrealized: marketValue - positionsCost,
      realizedLifetime: num(w.pnl_24h),
      realizedToday: realizedTodayByWallet.get(w.id) ?? 0,
      equity,
      // ROI from trades + marks only (rewards excluded so they cannot inflate "edge")
      roi: starting > 0 ? ((tradingEquity - starting) / starting) * 100 : 0,
    };
  });

  // ── Aggregate roll-up ──
  const cash = walletCards.reduce((a, w) => a + w.cash, 0);
  const rewards = walletCards.reduce((a, w) => a + w.rewards, 0);
  const startingBalance = walletCards.reduce((a, w) => a + w.startingBalance, 0);
  const positionsCost = walletCards.reduce((a, w) => a + w.positionsCost, 0);
  const marketValue = walletCards.reduce((a, w) => a + w.marketValue, 0);
  const reservedCash = walletCards.reduce((a, w) => a + w.reservedCash, 0);
  const tradingEquity = cash + marketValue;
  const equity = tradingEquity + rewards;
  const unrealized = marketValue - positionsCost;
  realized.lifetime = walletCards.reduce((a, w) => a + w.realizedLifetime, 0);

  const wins = sellPnls.filter((p) => p > 0).length;

  // Identity: cash + openCost ≈ start + realized  (rewards excluded from cash identity)
  const unaccounted = cash + positionsCost - startingBalance - realized.lifetime;

  return {
    cash,
    rewards,
    startingBalance,
    positionsCost,
    marketValue,
    unrealized,
    reservedCash,
    equity,
    netExposure,
    unaccounted,
    roi: startingBalance > 0 ? ((tradingEquity - startingBalance) / startingBalance) * 100 : 0,
    realized,
    volume,
    netToday: realized.today + unrealized,
    winRate: sellPnls.length > 0 ? (wins / sellPnls.length) * 100 : null,
    bestTrade: sellPnls.length > 0 ? Math.max(...sellPnls) : 0,
    worstTrade: sellPnls.length > 0 ? Math.min(...sellPnls) : 0,
    buyCount,
    sellCount,
    walletCount: wallets.length,
    positionCount: positionDetail.length,
    wallets: walletCards,
    positions: positionDetail,
    hasRealizedData: hasPnl || realized.lifetime !== 0,
  };
}

// ── Shared formatters (consolidates the divergent copies across the app) ──
export function fmtUsd(n: number, opts?: { compact?: boolean }): string {
  const v = Number.isFinite(n) ? n : 0;
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (opts?.compact && abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (opts?.compact && abs >= 10_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtSignedUsd(n: number): string {
  const v = Number.isFinite(n) ? n : 0;
  return `${v >= 0 ? "+" : ""}${fmtUsd(v)}`;
}

export function fmtPct(n: number, digits = 1): string {
  const v = Number.isFinite(n) ? n : 0;
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
}
