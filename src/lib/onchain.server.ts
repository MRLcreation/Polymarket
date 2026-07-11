// Server-only Polygon read client (viem). Never import from client code.
import { createPublicClient, fallback, http, erc20Abi, formatUnits, isAddress, type Address } from "viem";
import { polygon } from "viem/chains";
import { PUSD_POLYGON, USDC_POLYGON, USDCE_POLYGON } from "@/lib/chains";

// Primary RPC comes from env; the rest are free public fallbacks ordered by reliability.
// Prefer Ankr (higher rate limits) → drpc → LlamaRPC → 1rpc → nodies.
const RPC_URLS = [
  process.env.POLYGON_RPC_URL,          // set to https://rpc.ankr.com/polygon in .env
  "https://polygon.drpc.org",
  "https://polygon.llamarpc.com",
  "https://1rpc.io/matic",
  "https://polygon-pokt.nodies.app",
].filter((url): url is string => !!url);

export { USDC_POLYGON, USDCE_POLYGON as USDC_E_POLYGON, PUSD_POLYGON };

let _client: ReturnType<typeof createPublicClient> | null = null;
function client() {
  if (!_client) {
    _client = createPublicClient({
      chain: polygon,
      transport: fallback(
        // retryCount:1 lets viem self-heal transient blips without hammering logs;
        // timeout:12s gives slower public nodes a fair chance before fallback kicks in.
        RPC_URLS.map((url) => http(url, { batch: true, retryCount: 1, timeout: 12_000 })),
        { rank: false },
      ),
    });
  }
  return _client;
}

export type OnchainBalances = {
  address: Address;
  matic: string;
  /** Polymarket CLOB V2 collateral */
  pUsd: string;
  usdcNative: string;
  usdcBridged: string;
  /**
   * Combined cash-like stables on Polygon:
   * pUSD + native USDC + USDC.e (all 6 decimals, 1:1 for app ledger).
   */
  usdc: string;
  blockNumber: string;
  fetchedAt: string;
};

async function balOf(c: ReturnType<typeof client>, token: Address, holder: Address): Promise<bigint> {
  try {
    return (await c.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [holder],
    })) as bigint;
  } catch (e) {
    // Demoted to debug: the caller already handles 0n gracefully, and these RPC
    // failures create log spam when all public nodes are rate-limiting.
    console.debug(`[onchain] balanceOf skipped (RPC unavail) token=${token.slice(0, 10)}…`);
    return 0n;
  }
}

export async function fetchPolygonBalances(addr: string): Promise<OnchainBalances> {
  if (!isAddress(addr)) throw new Error("Invalid address");
  const c = client();
  const a = addr as Address;
  // Isolate each call so one bad token contract never blanks the whole panel
  const [native, pUsd, nativeUsdc, bridgedUsdc, block] = await Promise.all([
    c.getBalance({ address: a }).catch(() => 0n),
    balOf(c, PUSD_POLYGON as Address, a),
    balOf(c, USDC_POLYGON as Address, a),
    balOf(c, USDCE_POLYGON as Address, a),
    c.getBlockNumber(),
  ]);
  // pUSD is the Polymarket trading token; USDC/USDC.e still count for app ledger.
  const combined = pUsd + nativeUsdc + bridgedUsdc;
  return {
    address: a,
    matic: formatUnits(native, 18),
    pUsd: formatUnits(pUsd, 6),
    usdcNative: formatUnits(nativeUsdc, 6),
    usdcBridged: formatUnits(bridgedUsdc, 6),
    usdc: formatUnits(combined, 6),
    blockNumber: block.toString(),
    fetchedAt: new Date().toISOString(),
  };
}
