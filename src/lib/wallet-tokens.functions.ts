// Multi-chain ERC-20 balance reader. Uses viem multicall against public RPCs for
// Polygon (137), Ethereum (1) and Base (8453). Returns RPC-safe strings (no bigint
// in transport) so the client can render and the swap UI can rebuild bigints locally.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { createPublicClient, fallback, http, erc20Abi, formatUnits, isAddress, type Address, type Chain } from "viem";
import { polygon, mainnet, base } from "viem/chains";
import { TOKENS, SUPPORTED_CHAINS, type ChainId, type TokenBalance } from "./token-registry";

const CHAINS: Record<ChainId, { chain: Chain; rpcEnv: string; fallbackRpcs: string[] }> = {
  137: { chain: polygon, rpcEnv: "POLYGON_RPC_URL", fallbackRpcs: ["https://1rpc.io/matic", "https://polygon-pokt.nodies.app"] },
  1: { chain: mainnet, rpcEnv: "ETHEREUM_RPC_URL", fallbackRpcs: ["https://eth.llamarpc.com"] },
  8453: { chain: base, rpcEnv: "BASE_RPC_URL", fallbackRpcs: ["https://mainnet.base.org"] },
};

function rpcUrls(chainId: ChainId) {
  const cfg = CHAINS[chainId];
  return [process.env[cfg.rpcEnv], ...cfg.fallbackRpcs].filter((url): url is string => !!url);
}

async function fetchChain(chainId: ChainId, address: Address): Promise<TokenBalance[]> {
  const { chain } = CHAINS[chainId];
  const client = createPublicClient({
    chain,
    transport: fallback(
      rpcUrls(chainId).map((url) => http(url, { batch: true, retryCount: 0, timeout: 10_000 })),
      { rank: false },
    ),
  });
  const tokens = TOKENS[chainId];
  const erc20Tokens = tokens.filter((t) => t.address !== null);
  const nativeToken = tokens.find((t) => t.address === null)!;

  const [nativeBal, ...erc20Results] = await Promise.all([
    client.getBalance({ address }).catch(() => 0n),
    ...erc20Tokens.map((t) =>
      client.readContract({
        address: t.address as Address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [address],
      }).catch(() => 0n),
    ),
  ]);

  const out: TokenBalance[] = [];
  out.push({
    ...nativeToken,
    chainId,
    raw: nativeBal.toString(),
    formatted: formatUnits(nativeBal, nativeToken.decimals),
    isNative: true,
  });
  erc20Tokens.forEach((t, i) => {
    const raw = erc20Results[i] as bigint;
    out.push({
      ...t,
      chainId,
      raw: raw.toString(),
      formatted: formatUnits(raw, t.decimals),
      isNative: false,
    });
  });
  return out;
}

export const getWalletTokens = createServerFn({ method: "POST" })
  .inputValidator((data: { address: string }) => {
    if (!isAddress(data.address)) throw new Error("Invalid address");
    return { address: data.address as Address };
  })
  .handler(async ({ data }) => {
    const results = await Promise.all(SUPPORTED_CHAINS.map((c) => fetchChain(c, data.address)));
    return {
      address: data.address,
      fetchedAt: new Date().toISOString(),
      tokens: results.flat(),
    };
  });
