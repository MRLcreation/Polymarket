// Mock Polymarket client — implements the PolymarketClient interface.
// Real CLOB / Gamma integration drops in here without touching callers.
import type { PolymarketClient, PlaceOrderRequest, OrderBookSnapshot } from "../services";
import { MarketDataService } from "../services";

export class MockPolymarketClient implements PolymarketClient {
  async getMidpoint(marketId: string): Promise<number> {
    return MarketDataService.getMidpoint(marketId);
  }
  async getOrderBook(marketId: string): Promise<OrderBookSnapshot> {
    return MarketDataService.orderBook(await this.getMidpoint(marketId));
  }
  async placeOrder(o: PlaceOrderRequest) {
    return { orderId: `mock-${Date.now()}-${Math.floor(Math.random() * 1e6)}` };
  }
  async cancelOrder(_orderId: string) { return { ok: true }; }
  async cancelAll(_walletAddress: string) { return { cancelled: 0 }; }
}

// Mock in-memory cache implementing the CacheClient interface.
export class MemoryCache {
  private store = new Map<string, { v: unknown; exp: number }>();
  async get<T>(k: string): Promise<T | null> {
    const r = this.store.get(k);
    if (!r) return null;
    if (r.exp && r.exp < Date.now()) { this.store.delete(k); return null; }
    return r.v as T;
  }
  async set(k: string, v: unknown, ttlSec = 0) {
    this.store.set(k, { v, exp: ttlSec ? Date.now() + ttlSec * 1000 : 0 });
  }
  async del(k: string) { this.store.delete(k); }
}

// Mock BullMQ-style queue adapter.
export class MemoryQueue {
  private jobs: { queue: string; payload: Record<string, unknown>; jobId: string }[] = [];
  async enqueue(queue: string, payload: Record<string, unknown>) {
    const jobId = `job-${Date.now()}-${this.jobs.length + 1}`;
    this.jobs.push({ queue, payload, jobId });
    return { jobId };
  }
  list() { return [...this.jobs]; }
}
