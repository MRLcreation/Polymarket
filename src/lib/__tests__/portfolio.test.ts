// Standalone runner — `bun run src/lib/__tests__/portfolio.test.ts`.
// Validates the single-source-of-truth portfolio accounting: the reconciliation
// identities must hold and time-window realized PnL must bucket correctly.
// Plain assertion harness so we don't pull in a test framework.
import { strict as assert } from "node:assert";
import {
  aggregatePortfolio,
  type OpenOrderRow,
  type PositionRow,
  type TradeRow,
  type WalletRow,
} from "../portfolio";

const NOW = Date.UTC(2026, 6, 2, 12, 0, 0); // 2026-07-02 12:00 UTC
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const approx = (a: number, b: number, eps = 1e-6) =>
  assert.ok(Math.abs(a - b) < eps, `expected ${a} ≈ ${b}`);

// ─────────────────────────────────────────────────────────────────────────
// Scenario A — a single wallet whose cash flows genuinely reconcile, so both
// accounting identities must hold exactly.
//   start 10,000 → BUY 1000 @ 0.30 (cash 9,700) → SELL 200 @ 0.34 (cash 9,768,
//   realized +8) → 800 left @ 0.30 cost, marked 0.35.
// ─────────────────────────────────────────────────────────────────────────
{
  const wallets: WalletRow[] = [
    { id: "w", label: "Prime", balance: 10000, balance_usdc: 9768, rewards_usdc: 0, pnl_24h: 8 },
  ];
  const positions: PositionRow[] = [
    { id: "p", wallet_id: "w", market_id: "m1", quantity: 800, avg_price: 0.30, last_mark: 0.35, entry_time: ago(3_600_000), side: "BUY", outcome: "YES", market_name: "BTC > 60k" },
  ];
  const trades: TradeRow[] = [
    { wallet_id: "w", pnl: 0, side: "BUY", price: 0.30, size: 1000, executed_at: ago(3_600_000) },
    { wallet_id: "w", pnl: 8, side: "SELL", price: 0.34, size: 200, executed_at: ago(1_800_000) },
  ];
  const p = aggregatePortfolio({ wallets, positions, trades, openOrders: [], now: NOW });

  approx(p.cash, 9768);
  approx(p.positionsCost, 240); // 800 × 0.30
  approx(p.marketValue, 280); // 800 × 0.35
  approx(p.unrealized, 40);
  approx(p.equity, 10048); // 9768 + 0 + 280

  // Single naked YES leg → directional exposure = full leg value (800 × 0.35).
  approx(p.netExposure, 280);

  // Identity 1: Equity = Cash + Rewards + Market Value
  approx(p.equity, p.cash + p.rewards + p.marketValue);
  // Identity 2: Equity = Starting + Realized(lifetime) + Unrealized + Rewards
  approx(p.equity, p.startingBalance + p.realized.lifetime + p.unrealized + p.rewards);
  // Balanced books → nothing unaccounted.
  approx(p.unaccounted, 0);
}

// ─────────────────────────────────────────────────────────────────────────
// Scenario A2 — LEAKY books: cash vanished without a matching trade. The
// unaccounted metric must expose the gap instead of hiding it.
//   Same as Scenario A but $5,000 of cash is missing (9768 → 4768).
// ─────────────────────────────────────────────────────────────────────────
{
  const wallets: WalletRow[] = [
    { id: "w", label: "Prime", balance: 10000, balance_usdc: 4768, rewards_usdc: 0, pnl_24h: 8 },
  ];
  const positions: PositionRow[] = [
    { id: "p", wallet_id: "w", market_id: "m1", quantity: 800, avg_price: 0.30, last_mark: 0.35, entry_time: ago(3_600_000), side: "BUY", outcome: "YES", market_name: "BTC > 60k" },
  ];
  const p = aggregatePortfolio({ wallets, positions, trades: [], openOrders: [], now: NOW });
  approx(p.unaccounted, -5000); // 5048 equity − (10000 + 8 + 40) = −5000
}

// ─────────────────────────────────────────────────────────────────────────
// Scenario B — two wallets: verify roll-ups, per-wallet reconciliation, PnL
// time-windowing, reserved cash and stats.
// ─────────────────────────────────────────────────────────────────────────
{
  const wallets: WalletRow[] = [
    { id: "w1", label: "Prime Maker", balance: 10000, balance_usdc: 7000, rewards_usdc: 12, pnl_24h: 150 },
    { id: "w2", label: "Directional Alpha", balance: 10000, balance_usdc: 9500, rewards_usdc: 0, pnl_24h: -30 },
  ];
  const positions: PositionRow[] = [
    { id: "p1", wallet_id: "w1", market_id: "mA", quantity: 1000, avg_price: 0.30, last_mark: 0.35, entry_time: ago(3_600_000), side: "BUY", outcome: "YES", market_name: "BTC > 60k" },
    { id: "p2", wallet_id: "w2", market_id: "mB", quantity: 500, avg_price: 1.00, last_mark: 0.90, entry_time: ago(7_200_000), side: "BUY", outcome: "NO", market_name: "ETH flip" },
  ];
  const trades: TradeRow[] = [
    { wallet_id: "w1", pnl: 40, side: "SELL", price: 0.34, size: 100, executed_at: ago(1_000_000) }, // today + all windows
    { wallet_id: "w2", pnl: -10, side: "SELL", price: 0.9, size: 50, executed_at: ago(2 * 86_400_000) }, // 7d/30d only
    { wallet_id: "w1", pnl: 25, side: "SELL", price: 0.5, size: 20, executed_at: ago(10 * 86_400_000) }, // 30d only
    { wallet_id: "w1", pnl: 0, side: "BUY", price: 0.3, size: 1000, executed_at: ago(3_600_000) },
  ];
  const openOrders: OpenOrderRow[] = [
    { wallet_id: "w1", side: "BUY", price: 0.20, size: 100, filled: 0 }, // reserves $20
    { wallet_id: "w1", side: "SELL", price: 0.40, size: 50, filled: 0 }, // SELL reserves nothing
    { wallet_id: "w2", side: "BUY", price: 0.10, size: 100, filled: 50 }, // remaining 50 × 0.10 = $5
  ];
  const p = aggregatePortfolio({ wallets, positions, trades, openOrders, now: NOW });

  approx(p.cash, 16500);
  approx(p.rewards, 12);
  approx(p.startingBalance, 20000);
  approx(p.positionsCost, 800);
  approx(p.marketValue, 800);
  approx(p.unrealized, 0);
  approx(p.reservedCash, 25);
  approx(p.equity, 17312);
  approx(p.equity, p.cash + p.rewards + p.marketValue);

  // Two naked legs in different markets → exposure = 350 (w1 YES) + 450 (w2 NO).
  approx(p.netExposure, 800);

  // Time windows
  approx(p.realized.today, 40);
  approx(p.realized.h24, 40);
  approx(p.realized.d7, 30);
  approx(p.realized.d30, 55);
  approx(p.realized.lifetime, 120);
  approx(p.netToday, 40);

  // Stats
  assert.equal(p.buyCount, 1);
  assert.equal(p.sellCount, 3);
  approx(p.winRate ?? -1, 100); // only the +40 SELL is inside 24h
  approx(p.bestTrade, 40);

  // Per-wallet equity sums to aggregate
  const sumEquity = p.wallets.reduce((a, w) => a + w.equity, 0);
  approx(sumEquity, p.equity);
  const w1 = p.wallets.find((w) => w.id === "w1")!;
  approx(w1.equity, 7362); // 7000 + 12 + 350
  // ROI is TRADING-only by design: estimated rewards are excluded so farming
  // credit can never inflate "edge" (portfolio.ts tradingEquity).
  approx(w1.roi, ((7362 - 12 - 10000) / 10000) * 100);
  approx(w1.realizedToday, 40);
  approx(w1.unrealized, 50);

  // Position detail
  assert.equal(p.positions.length, 2);
  const pos1 = p.positions.find((x) => x.id === "p1")!;
  approx(pos1.invested, 300);
  approx(pos1.marketValue, 350);
  approx(pos1.unrealized, 50);
  approx(pos1.roi, (50 / 300) * 100);
}

// ─────────────────────────────────────────────────────────────────────────
// Scenario C — a MATCHED YES+NO pair in one market is delta-neutral: zero
// directional exposure (the wobble source), even though each leg is marked.
// ─────────────────────────────────────────────────────────────────────────
{
  const wallets: WalletRow[] = [
    { id: "w", label: "Prime", balance: 10000, balance_usdc: 9400, rewards_usdc: 0, pnl_24h: 0 },
  ];
  const positions: PositionRow[] = [
    { id: "y", wallet_id: "w", market_id: "m", quantity: 1000, avg_price: 0.30, last_mark: 0.35, entry_time: ago(1000), side: "BUY", outcome: "YES", market_name: "M" },
    { id: "n", wallet_id: "w", market_id: "m", quantity: 1000, avg_price: 0.65, last_mark: 0.65, entry_time: ago(1000), side: "BUY", outcome: "NO", market_name: "M" },
  ];
  const p = aggregatePortfolio({ wallets, positions, trades: [], openOrders: [], now: NOW });
  approx(p.netExposure, 0); // yesQty === noQty → nothing directional

  // Add 200 extra YES (imbalance) → exposure = 200 × markYes (0.35) = 70.
  const p2 = aggregatePortfolio({
    wallets,
    positions: [...positions, { id: "y2", wallet_id: "w", market_id: "m", quantity: 200, avg_price: 0.34, last_mark: 0.35, entry_time: ago(1000), side: "BUY", outcome: "YES", market_name: "M" }],
    trades: [], openOrders: [], now: NOW,
  });
  approx(p2.netExposure, 70);
}

// ─────────────────────────────────────────────────────────────────────────
// Scenario D — realism-era split: only trades AFTER the realism engine
// shipped count as market-earned; legacy demo-era profit stays separate.
// ─────────────────────────────────────────────────────────────────────────
{
  const NOW2 = Date.UTC(2026, 6, 10, 12, 0, 0); // 2026-07-10
  const wallets: WalletRow[] = [
    { id: "w", label: "P", balance: 100, balance_usdc: 100, rewards_usdc: 0, pnl_24h: 8 },
  ];
  const trades: TradeRow[] = [
    // Legacy demo era (before 2026-07-04 10:30Z): manufactured profit.
    { wallet_id: "w", pnl: 3, side: "SELL", price: 0.5, size: 10, executed_at: new Date(Date.UTC(2026, 6, 1)).toISOString() },
    // Realism era: market-earned.
    { wallet_id: "w", pnl: 5, side: "SELL", price: 0.5, size: 10, executed_at: new Date(Date.UTC(2026, 6, 6)).toISOString() },
  ];
  const p = aggregatePortfolio({ wallets, positions: [], trades, openOrders: [], now: NOW2 });
  approx(p.realized.realismEra, 5); // only the post-era trade
  approx(p.realized.d30, 8); // both within 30d
}

// ── Empty input is safe ──
{
  const empty = aggregatePortfolio({ wallets: [], positions: [], trades: [], openOrders: [], now: NOW });
  approx(empty.equity, 0);
  approx(empty.netExposure, 0);
  assert.equal(empty.hasRealizedData, false);
}

console.log("✓ portfolio accounting: all assertions passed");
