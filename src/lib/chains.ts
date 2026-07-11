// EVM chains where stablecoin deposits are detected.
// Polymarket CLOB V2 collateral on Polygon is **pUSD** (not USDC).
// We still accept USDC / USDC.e deposits into app ledger; live CLOB needs pUSD.
// `chainId` doubles as the canonical `chain` string stored in the DB.
export type ChainKey =
  | "polygon"
  | "ethereum"
  | "base"
  | "arbitrum"
  | "optimism";

export type TokenConfig = {
  symbol: string; // canonical symbol stored in wallet_transactions.token
  address: `0x${string}`;
  decimals: number;
  /** If true, deposit credits wallets.balance_usdc (cash ledger). */
  creditsLedger?: boolean;
};

export type ChainConfig = {
  key: ChainKey;
  chainId: number;
  name: string;
  rpcEnv: string;
  defaultRpc: string;
  fallbackRpcs: string[];
  /** Primary stable shown in deposit QR (Polygon → pUSD for Polymarket). */
  usdc: `0x${string}`;
  usdcDecimals: number;
  /** Polymarket CLOB V2 collateral (Polygon only). */
  pUsd?: `0x${string}`;
  /** All stablecoin token contracts scanned for incoming deposits. */
  tokens: TokenConfig[];
  explorer: string;
  confirmations: number;
  // Inclusive safety cap for eth_getLogs windows; current public RPCs enforce 50 blocks max.
  maxBlockRange: number;
};

/** Polymarket pUSD (CollateralToken proxy) — Polygon mainnet. */
export const PUSD_POLYGON = "0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB" as const;
/** Native USDC on Polygon */
export const USDC_POLYGON = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" as const;
/** Bridged USDC.e on Polygon */
export const USDCE_POLYGON = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174" as const;

export const CHAINS: Record<ChainKey, ChainConfig> = {
  polygon: {
    key: "polygon",
    chainId: 137,
    name: "Polygon",
    rpcEnv: "POLYGON_RPC_URL",
    defaultRpc: "https://polygon-bor-rpc.publicnode.com",
    fallbackRpcs: [
      "https://polygon-bor-rpc.publicnode.com",
      "https://polygon.drpc.org",
      "https://polygon-pokt.nodies.app",
      "https://1rpc.io/matic",
    ],
    // Primary deposit token for Polymarket live = pUSD
    usdc: PUSD_POLYGON,
    usdcDecimals: 6,
    pUsd: PUSD_POLYGON,
    tokens: [
      // CLOB V2 trading collateral — credits app cash ledger
      { symbol: "pUSD", address: PUSD_POLYGON, decimals: 6, creditsLedger: true },
      // Still accepted for app ledger (not CLOB-native after V2)
      { symbol: "USDC", address: USDC_POLYGON, decimals: 6, creditsLedger: true },
      { symbol: "USDC", address: USDCE_POLYGON, decimals: 6, creditsLedger: true }, // USDC.e
      { symbol: "USDT", address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", decimals: 6, creditsLedger: false },
    ],
    explorer: "https://polygonscan.com",
    confirmations: 20,
    maxBlockRange: 50,
  },
  ethereum: {
    key: "ethereum",
    chainId: 1,
    name: "Ethereum",
    rpcEnv: "ETHEREUM_RPC_URL",
    defaultRpc: "https://eth.llamarpc.com",
    fallbackRpcs: ["https://eth.llamarpc.com", "https://rpc.ankr.com/eth", "https://1rpc.io/eth"],
    usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    usdcDecimals: 6,
    tokens: [
      { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
      { symbol: "USDT", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
    ],
    explorer: "https://etherscan.io",
    confirmations: 12,
    maxBlockRange: 50,
  },
  base: {
    key: "base",
    chainId: 8453,
    name: "Base",
    rpcEnv: "BASE_RPC_URL",
    defaultRpc: "https://mainnet.base.org",
    fallbackRpcs: ["https://mainnet.base.org", "https://base.llamarpc.com", "https://1rpc.io/base"],
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    usdcDecimals: 6,
    tokens: [
      { symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
      { symbol: "USDT", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", decimals: 6 },
    ],
    explorer: "https://basescan.org",
    confirmations: 12,
    maxBlockRange: 50,
  },
  arbitrum: {
    key: "arbitrum",
    chainId: 42161,
    name: "Arbitrum",
    rpcEnv: "ARBITRUM_RPC_URL",
    defaultRpc: "https://arb1.arbitrum.io/rpc",
    fallbackRpcs: ["https://arb1.arbitrum.io/rpc", "https://arbitrum.llamarpc.com", "https://1rpc.io/arb"],
    usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    usdcDecimals: 6,
    tokens: [
      { symbol: "USDC", address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
      { symbol: "USDT", address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6 },
    ],
    explorer: "https://arbiscan.io",
    confirmations: 12,
    maxBlockRange: 50,
  },
  optimism: {
    key: "optimism",
    chainId: 10,
    name: "Optimism",
    rpcEnv: "OPTIMISM_RPC_URL",
    defaultRpc: "https://mainnet.optimism.io",
    fallbackRpcs: ["https://mainnet.optimism.io", "https://optimism.llamarpc.com", "https://1rpc.io/op"],
    usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
    usdcDecimals: 6,
    tokens: [
      { symbol: "USDC", address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", decimals: 6 },
      { symbol: "USDT", address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", decimals: 6 },
    ],
    explorer: "https://optimistic.etherscan.io",
    confirmations: 12,
    maxBlockRange: 50,
  },
};

export const CHAIN_LIST: ChainConfig[] = Object.values(CHAINS);

export function explorerAddress(chainKey: string, address: string): string {
  const cfg = CHAINS[chainKey as ChainKey];
  if (!cfg) return "#";
  return `${cfg.explorer}/address/${address}`;
}

export function explorerTx(chainKey: string, txHash: string): string {
  const cfg = CHAINS[chainKey as ChainKey];
  if (!cfg) return "#";
  return `${cfg.explorer}/tx/${txHash}`;
}
