// Server-only deposit poller logic. Workers-safe (uses fetch + JSON-RPC, no Node SDKs).
import { CHAINS, type ChainConfig, type ChainKey } from "@/lib/chains";

const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function rpcUrls(cfg: ChainConfig): string[] {
  const primary = process.env[cfg.rpcEnv] || cfg.defaultRpc;
  return Array.from(new Set([primary, ...cfg.fallbackRpcs].filter(Boolean)));
}

async function rpc<T>(cfg: ChainConfig, method: string, params: unknown[]): Promise<T> {
  let lastError: Error | null = null;
  for (const url of rpcUrls(cfg)) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { result?: T; error?: { message: string } };
      if (json.error) throw new Error(json.error.message);
      return json.result as T;
    } catch (e) {
      lastError = e as Error;
    }
  }
  throw new Error(`${cfg.name} RPC: ${lastError?.message ?? "all endpoints failed"}`);
}

export async function getLatestBlock(cfg: ChainConfig): Promise<number> {
  const hex = await rpc<string>(cfg, "eth_blockNumber", []);
  return parseInt(hex, 16);
}

export type IncomingTransfer = {
  token: string; // canonical symbol (USDC, USDT, ...)
  txHash: string;
  logIndex: number;
  blockNumber: number;
  from: string;
  to: string;
  amount: string; // human-readable decimal string
};

function addrToTopic(addr: string): string {
  return "0x" + addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

function topicToAddr(topic: string): string {
  return "0x" + topic.slice(-40);
}

function formatUnits(raw: bigint, decimals: number): string {
  const s = raw.toString().padStart(decimals + 1, "0");
  const i = s.length - decimals;
  const whole = s.slice(0, i);
  const frac = s.slice(i).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

/**
 * Fetch incoming stablecoin Transfer logs (USDC, USDC.e, USDT, ...) for an
 * address on a chain, between blocks (inclusive). Each returned log carries
 * its canonical token symbol so callers can credit the right balance.
 */
export async function getIncomingStableTransfers(
  chainKey: ChainKey,
  address: string,
  fromBlock: number,
  toBlock: number,
): Promise<IncomingTransfer[]> {
  const cfg = CHAINS[chainKey];
  const tokenByAddress = new Map(cfg.tokens.map((tok) => [tok.address.toLowerCase(), tok]));
  const logs = await rpc<
    Array<{
      address: string;
      transactionHash: string;
      logIndex: string;
      blockNumber: string;
      topics: string[];
      data: string;
    }>
  >(cfg, "eth_getLogs", [
    {
      address: cfg.tokens.map((tok) => tok.address),
      fromBlock: "0x" + fromBlock.toString(16),
      toBlock: "0x" + toBlock.toString(16),
      topics: [TRANSFER_TOPIC, null, addrToTopic(address)],
    },
  ]);
  if (!Array.isArray(logs)) return [];
  const raw = logs.flatMap((l) => {
    const tok = tokenByAddress.get(l.address.toLowerCase());
    if (!tok) return [];
    return [{
      token: tok.symbol,
      txHash: l.transactionHash,
      logIndex: parseInt(l.logIndex, 16),
      blockNumber: parseInt(l.blockNumber, 16),
      from: topicToAddr(l.topics[1]),
      to: topicToAddr(l.topics[2]),
      amount: formatUnits(BigInt(l.data), tok.decimals),
    }];
  });
  if (raw.length === 0) return raw;
  // Only credit transfers that originate from an EOA (no code at `from`).
  // Contract-origin transfers are typically DEX router intermediates, swap
  // outputs or fee refunds — not user-initiated deposits.
  const uniqueFrom = Array.from(new Set(raw.map((r) => r.from.toLowerCase())));
  const eoa = new Set<string>();
  await Promise.all(uniqueFrom.map(async (addr) => {
    try {
      const code = await rpc<string>(cfg, "eth_getCode", [addr, "latest"]);
      if (!code || code === "0x" || code === "0x0") eoa.add(addr);
    } catch { /* on error, be conservative and skip */ }
  }));
  return raw.filter((r) => eoa.has(r.from.toLowerCase()));
}

/** @deprecated use getIncomingStableTransfers */
export const getIncomingUsdcTransfers = getIncomingStableTransfers;
