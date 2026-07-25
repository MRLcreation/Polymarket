// Ledger reconciliation — the spec's "unaccounted = $0" hard rule, as arithmetic.
//
// WHY THIS EXISTS
// ---------------
// Every other safety rule in this engine is about not LOSING money. This one is
// about not MISCOUNTING it. A fill that moves cash without creating a position, a
// double-counted merge, a settle that credits twice — none of those show up as a
// loss, they show up as a wallet whose balance no longer matches its own history.
// Silent accounting drift is the one failure that makes every other measurement
// (P&L, reward-vs-loss, acceptance) meaningless, so it gets its own check.
//
// THE IDENTITY
// ------------
// Only three things ever move value in or out of a paper wallet:
//
//     equity(now)  =  seed  +  realized P&L  +  rewards credited
//
// where  equity(now) = cash + inventory valued AT COST.
//
// Inventory is valued at cost, not at mark, on purpose: a BUY moves value from
// cash into inventory without changing equity (spend $60 of cash, receive $60 of
// shares), and a SELL converts it back plus/minus the realized P&L. Marking to
// market would inject unrealized moves that the trade ledger has not booked yet
// and the identity would never close. (Unrealized P&L is still shown to the user
// elsewhere — the spec requires that — it just has no place in a ledger identity.)
//
// `pnl` on a trade row already includes that trade's fee (verified live: a leg
// sold at exactly its cost booked pnl = −fee), so fees need no separate term.
//
// Anything left over is `unaccounted`, and it must be zero.

/** Cent-level tolerance. Prices and sizes are stored as numerics and rounded at
 *  several boundaries, so a few hundredths of a cent of float noise per trade is
 *  expected; a real accounting bug is orders of magnitude larger. */
export const RECONCILE_TOLERANCE_USD = 0.01;

export type WalletLedgerInput = {
  label: string;
  /** Starting capital for this wallet (paper seed). */
  seedUsd: number;
  /** Cash on hand now. */
  cashUsd: number;
  /** Open inventory valued AT COST: Σ quantity × avg_price. */
  inventoryAtCostUsd: number;
  /** Σ pnl over every trade ever booked (already net of fees). */
  realizedPnlUsd: number;
  /** Reward USDC actually credited into cash by daily settlement. */
  rewardsCreditedUsd: number;
};

export type WalletLedgerResult = {
  label: string;
  /** cash + inventory at cost. */
  actualEquityUsd: number;
  /** seed + realized P&L + rewards credited. */
  expectedEquityUsd: number;
  /** actual − expected. MUST be ~0. */
  unaccountedUsd: number;
  ok: boolean;
};

/** Reconcile one wallet against its own history. Pure arithmetic. */
export function reconcileWallet(w: WalletLedgerInput): WalletLedgerResult {
  const actual = w.cashUsd + w.inventoryAtCostUsd;
  const expected = w.seedUsd + w.realizedPnlUsd + w.rewardsCreditedUsd;
  const unaccounted = +(actual - expected).toFixed(6);
  return {
    label: w.label,
    actualEquityUsd: +actual.toFixed(6),
    expectedEquityUsd: +expected.toFixed(6),
    unaccountedUsd: unaccounted,
    ok: Math.abs(unaccounted) <= RECONCILE_TOLERANCE_USD,
  };
}

export type LedgerReport = {
  wallets: WalletLedgerResult[];
  /** Σ |unaccounted| — the single number the spec wants at $0. */
  totalUnaccountedUsd: number;
  /** True only when EVERY wallet reconciles. */
  ok: boolean;
  /** One-line summary for the tick log. */
  summary: string;
};

/** Reconcile a set of wallets and produce a loggable report. */
export function reconcileLedger(wallets: WalletLedgerInput[]): LedgerReport {
  const rows = wallets.map(reconcileWallet);
  // Absolute values: two wallets off by +$5 and −$5 is TWO bugs, not zero.
  const total = +rows.reduce((a, r) => a + Math.abs(r.unaccountedUsd), 0).toFixed(6);
  const bad = rows.filter((r) => !r.ok);
  const ok = bad.length === 0;
  const summary = ok
    ? `LEDGER OK: ${rows.length} wallet(s) reconcile, unaccounted $${total.toFixed(6)}`
    : `LEDGER DRIFT: unaccounted $${total.toFixed(4)} across ${bad.length}/${rows.length} wallet(s) — ` +
      bad
        .map(
          (r) =>
            `${r.label} actual $${r.actualEquityUsd.toFixed(2)} vs expected ` +
            `$${r.expectedEquityUsd.toFixed(2)} (${r.unaccountedUsd >= 0 ? "+" : ""}${r.unaccountedUsd.toFixed(4)})`,
        )
        .join("; ");
  return { wallets: rows, totalUnaccountedUsd: total, ok, summary };
}

/**
 * Reward USDC actually CREDITED to cash, replayed from the accrual samples.
 *
 * `settleDailyRewards` pays a day's bucket into cash only when it reached the
 * venue's $1/day minimum, and only once that day has CLOSED; anything less is
 * forfeited and the bucket resets either way. So the credited total is not the
 * sum of all samples — it is the sum of the CLOSED days that individually
 * cleared the floor. Replaying that rule here keeps the reconciler independent
 * of the settler (if they ever disagree, the report says so instead of quietly
 * absorbing the difference into `unaccounted`).
 *
 * `samples` are (dayKey, usd) pairs; the caller supplies today's key so the
 * still-open day is excluded.
 */
export function rewardsCreditedFromSamples(
  samples: { dayKey: string; usd: number }[],
  todayKey: string,
  minDailyPayoutUsd = 1,
): number {
  const byDay = new Map<string, number>();
  for (const s of samples) {
    if (s.dayKey === todayKey) continue; // still accruing — not settled yet
    byDay.set(s.dayKey, (byDay.get(s.dayKey) ?? 0) + s.usd);
  }
  let credited = 0;
  for (const total of byDay.values()) {
    if (total >= minDailyPayoutUsd) credited += total;
  }
  return +credited.toFixed(8);
}
