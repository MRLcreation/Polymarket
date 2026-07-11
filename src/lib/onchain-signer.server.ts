import { CHAINS, type ChainKey } from "./chains";

const USDC_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

function rpcUrls(chain: ChainKey): string[] {
  const cfg = CHAINS[chain];
  const envUrl = process.env[cfg.rpcEnv];
  const list = [envUrl, ...cfg.fallbackRpcs, cfg.defaultRpc].filter(
    (u): u is string => !!u,
  );
  return Array.from(new Set(list));
}

async function viemChain(chain: ChainKey) {
  const chains = await import("viem/chains");
  const map: Record<ChainKey, unknown> = {
    polygon: chains.polygon,
    ethereum: chains.mainnet,
    base: chains.base,
    arbitrum: chains.arbitrum,
    optimism: chains.optimism,
  };
  return map[chain];
}

async function makeTransport(chain: ChainKey) {
  const { fallback, http } = await import("viem");
  const urls = rpcUrls(chain);
  return fallback(
    urls.map((url) => http(url, { batch: false, retryCount: 1, timeout: 15_000 })),
    { rank: false },
  );
}

/**
 * Sign + broadcast a stablecoin transfer. On Polygon prefers pUSD (Polymarket
 * CLOB collateral), then falls back to native USDC / USDC.e / configured primary.
 * Returns the tx hash and the token symbol sent.
 */
export async function sendUsdc(opts: {
  chain: ChainKey;
  privateKey: `0x${string}`;
  to: `0x${string}`;
  amount: number; // human units (6 decimals)
  /** Force a specific token; default auto-picks pUSD when funded. */
  preferToken?: "pUSD" | "USDC";
}): Promise<`0x${string}`> {
  const { createWalletClient, createPublicClient, parseUnits, erc20Abi } = await import("viem");
  const { privateKeyToAccount } = await import("viem/accounts");
  const cfg = CHAINS[opts.chain];
  const chain = (await viemChain(opts.chain)) as Parameters<typeof createWalletClient>[0]["chain"];
  const account = privateKeyToAccount(opts.privateKey);
  const transport = await makeTransport(opts.chain);
  const wallet = createWalletClient({ account, chain, transport });
  const pub = createPublicClient({ chain, transport });

  const candidates: { symbol: string; address: `0x${string}` }[] = [];
  if (opts.chain === "polygon" && cfg.pUsd) {
    candidates.push({ symbol: "pUSD", address: cfg.pUsd });
  }
  // Native USDC + any other ledger tokens (skip USDT)
  for (const t of cfg.tokens) {
    if (t.creditsLedger === false) continue;
    if (candidates.some((c) => c.address.toLowerCase() === t.address.toLowerCase())) continue;
    candidates.push({ symbol: t.symbol, address: t.address });
  }
  if (candidates.length === 0) {
    candidates.push({ symbol: "USDC", address: cfg.usdc });
  }

  if (opts.preferToken === "USDC") {
    candidates.sort((a, b) => (a.symbol === "USDC" ? -1 : b.symbol === "USDC" ? 1 : 0));
  }

  const need = parseUnits(opts.amount.toString(), cfg.usdcDecimals);
  let tokenAddr = candidates[0].address;
  let tokenSym = candidates[0].symbol;
  for (const c of candidates) {
    try {
      const bal = (await pub.readContract({
        address: c.address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [account.address],
      })) as bigint;
      if (bal >= need) {
        tokenAddr = c.address;
        tokenSym = c.symbol;
        break;
      }
    } catch {
      /* try next */
    }
  }

  const hash = await wallet.writeContract({
    account,
    chain,
    address: tokenAddr,
    abi: USDC_ABI,
    functionName: "transfer",
    args: [opts.to, need],
  });
  // Attach symbol for callers via logging; return type stays hash for compatibility
  console.log(`[sendUsdc] sent ${opts.amount} ${tokenSym} from ${account.address} → ${opts.to} tx=${hash}`);
  return hash;
}

/** Fetch a transaction receipt with confirmation count. */
export async function getReceiptStatus(opts: {
  chain: ChainKey;
  txHash: `0x${string}`;
}): Promise<{ status: "pending" | "success" | "reverted"; confirmations: number }> {
  const { createPublicClient } = await import("viem");
  const chain = (await viemChain(opts.chain)) as Parameters<typeof createPublicClient>[0]["chain"];
  const transport = await makeTransport(opts.chain);
  const client = createPublicClient({ chain, transport });
  try {
    const receipt = await client.getTransactionReceipt({ hash: opts.txHash });
    const head = await client.getBlockNumber();
    const confs = Math.max(0, Number(head - receipt.blockNumber));
    return { status: receipt.status === "success" ? "success" : "reverted", confirmations: confs };
  } catch {
    return { status: "pending", confirmations: 0 };
  }
}

export function houseKey(): `0x${string}` {
  const k = process.env.HOUSE_WALLET_PRIVATE_KEY;
  if (!k) throw new Error("HOUSE_WALLET_PRIVATE_KEY is not configured");
  return (k.startsWith("0x") ? k : `0x${k}`) as `0x${string}`;
}
