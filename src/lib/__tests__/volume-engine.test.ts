// Standalone runner — `bun run src/lib/__tests__/volume-engine.test.ts`.
// Covers the two pure pieces of the DN volume engine:
//   1. DeltaNeutralStrategy.rebalanceTrade — buys the SHORT leg for the FULL
//      drift so inventory returns to delta-neutral (no residual directional risk).
//   2. aggregatePortfolio volume windows — both BUY and SELL notional count as
//      traded volume, bucketed by time.
import { strict as assert } from "node:assert";
import { DeltaNeutralStrategy } from "../services";
import { aggregatePortfolio, type TradeRow, type WalletRow } from "../portfolio";

const approx = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `expected ${a} ≈ ${b}`);

// ── 1. Hedge sizing: buy the short leg for the FULL imbalance ──
{
  const r1 = DeltaNeutralStrategy.rebalanceTrade(100, 60); // YES-heavy → buy NO for 40
  assert.equal(r1?.side, "NO");
  approx(r1!.qty, 40);

  const r2 = DeltaNeutralStrategy.rebalanceTrade(20, 90); // NO-heavy → buy YES for 70
  assert.equal(r2?.side, "YES");
  approx(r2!.qty, 70);

  assert.equal(DeltaNeutralStrategy.rebalanceTrade(50, 50), null); // already neutral
  assert.equal(DeltaNeutralStrategy.rebalanceTrade(50, 49.5), null); // drift 0.5 < default minDrift 1
  assert.equal(DeltaNeutralStrategy.rebalanceTrade(50, 45, 10), null); // drift 5 < minDrift 10
  const r3 = DeltaNeutralStrategy.rebalanceTrade(50, 45, 3); // drift 5 ≥ minDrift 3 → hedge
  assert.equal(r3?.side, "NO");
  approx(r3!.qty, 5);
}

// ── 2. Volume windows: BUY and SELL notional both count, bucketed by time ──
{
  const NOW = Date.UTC(2026, 6, 2, 12, 0, 0);
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const wallets: WalletRow[] = [
    { id: "w", label: "P", role: "maker", balance: 100, balance_usdc: 100, rewards_usdc: 0, pnl_24h: 0 },
  ];
  const trades: TradeRow[] = [
    { wallet_id: "w", pnl: 0, side: "BUY", price: 0.5, size: 100, executed_at: ago(1_000) }, // 50, today
    { wallet_id: "w", pnl: 2, side: "SELL", price: 0.52, size: 100, executed_at: ago(2_000) }, // 52, today
    { wallet_id: "w", pnl: 0, side: "BUY", price: 0.4, size: 50, executed_at: ago(3 * 86_400_000) }, // 20, 7d only
  ];
  const p = aggregatePortfolio({ wallets, positions: [], trades, openOrders: [], now: NOW });
  approx(p.volume.today, 102); // 50 + 52 (both buy and sell count)
  approx(p.volume.h24, 102);
  approx(p.volume.d7, 122); // + 20
  approx(p.volume.d30, 122);
}

console.log("✓ volume + hedge sizing: all assertions passed");
