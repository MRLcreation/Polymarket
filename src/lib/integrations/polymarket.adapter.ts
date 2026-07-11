// Adapter interface for Polymarket. Swap the mock implementation for a real
// CLOB client (requires API key + signer) without changing call sites.
export type AdapterOrderSide = "BUY" | "SELL";
export type AdapterOrderStatus = "Open" | "Filled" | "PartiallyFilled" | "Cancelled" | "Rejected";

export interface AdapterMarket {
  id: string;
  question: string;
  midpoint: number;
  spread: number;
  active: boolean;
}

export interface AdapterOrderBook {
  marketId: string;
  bids: Array<{ price: number; size: number }>;
  asks: Array<{ price: number; size: number }>;
  midpoint: number;
  fetchedAt: string;
}

export interface AdapterPlaceOrderInput {
  marketId: string;
  side: AdapterOrderSide;
  price: number;
  size: number;
  outcome: "YES" | "NO";
}

export interface PolymarketAdapter {
  /** Fetch top markets ordered by 24h volume / liquidity. */
  listMarkets(limit?: number): Promise<AdapterMarket[]>;
  /** Fetch orderbook for a market. Read-only. */
  getOrderBook(marketId: string): Promise<AdapterOrderBook>;
  /** Place an order. Throws when read-only credentials are configured. */
  placeOrder(input: AdapterPlaceOrderInput): Promise<{ id: string; status: AdapterOrderStatus }>;
  /** Cancel an order. Throws when read-only. */
  cancelOrder(orderId: string): Promise<{ ok: true }>;
  /** Whether write operations are available with the current credentials. */
  readonly mode: "readonly" | "live";
}
