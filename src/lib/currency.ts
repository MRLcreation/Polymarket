/**
 * App-wide cash branding for Polymarket CLOB V2.
 *
 * DB column remains `balance_usdc` for compatibility, but the product currency
 * is **pUSD** (Polymarket USD) on Polygon. Native USDC / USDC.e still credit the
 * same ledger when deposited.
 */

/** Primary cash ticker shown in the UI */
export const CASH_SYMBOL = "pUSD" as const;

/** Short label for cards / stats */
export const CASH_LABEL = "pUSD";

/** Longer helper under balances */
export const CASH_HINT = "Polymarket USD · primary trading cash";

/** Format a number as cash with symbol, e.g. "1,234.56 pUSD" */
export function formatCash(amount: number | null | undefined, digits = 2): string {
  const n = Number(amount ?? 0);
  return `${n.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 })} ${CASH_SYMBOL}`;
}

/** Format as $ with pUSD tag for headers */
export function formatCashUsd(amount: number | null | undefined, digits = 2): string {
  const n = Number(amount ?? 0);
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 })} ${CASH_SYMBOL}`;
}

/** Tokens that credit the cash ledger (balance_usdc column) */
export function isCashToken(symbol: string | null | undefined): boolean {
  const s = String(symbol ?? "")
    .toUpperCase()
    .replace(/\./g, "");
  return s === "PUSD" || s === "USDC" || s === "USDCE";
}

/** Normalize history token for cash deposits/withdrawals */
export function cashHistoryToken(symbol?: string | null): string {
  const s = String(symbol ?? "pUSD")
    .toUpperCase()
    .replace(/\./g, "");
  if (s === "PUSD") return "pUSD";
  if (s === "USDC" || s === "USDCE") return "USDC"; // keep legacy USDC label for those deposits
  return symbol || "pUSD";
}
