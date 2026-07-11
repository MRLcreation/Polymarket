// Curated multi-chain token registry used for the wallet balance dialog and swap-to-USDT routing.
// Keep this list small and battle-tested — every entry below has deep LiFi liquidity.

export type ChainId = 137 | 1 | 8453;

export type TokenMeta = {
  symbol: string;
  name: string;
  // ERC-20 contract address; `null` means the chain's native gas token (MATIC/ETH).
  address: `0x${string}` | null;
  decimals: number;
  // Lightweight logo URL (LiFi CDN). Falls back to symbol initial in the UI on error.
  logoURI?: string;
};

export const NATIVE_PSEUDO_ADDRESS: `0x${string}` = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

export const CHAIN_META: Record<ChainId, { id: ChainId; name: string; explorer: string; nativeSymbol: string }> = {
  137: { id: 137, name: "Polygon", explorer: "https://polygonscan.com", nativeSymbol: "POL" },
  1: { id: 1, name: "Ethereum", explorer: "https://etherscan.io", nativeSymbol: "ETH" },
  8453: { id: 8453, name: "Base", explorer: "https://basescan.org", nativeSymbol: "ETH" },
};

// USDT addresses per supported chain. Used as the destination token for "Swap to USDT".
export const USDT_BY_CHAIN: Record<ChainId, `0x${string}`> = {
  137: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
  1: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  // Bridged USDT on Base (LiFi liquid).
  8453: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
};

export const TOKENS: Record<ChainId, TokenMeta[]> = {
  137: [
    { symbol: "POL", name: "Polygon", address: null, decimals: 18 },
    // Polymarket CLOB V2 trading collateral
    { symbol: "pUSD", name: "Polymarket USD", address: "0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB", decimals: 6 },
    { symbol: "USDC", name: "USD Coin", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
    { symbol: "USDC.e", name: "Bridged USD Coin", address: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", decimals: 6 },
    { symbol: "USDT", name: "Tether USD", address: USDT_BY_CHAIN[137], decimals: 6 },
    { symbol: "DAI", name: "Dai", address: "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063", decimals: 18 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", decimals: 18 },
    { symbol: "WBTC", name: "Wrapped Bitcoin", address: "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6", decimals: 8 },
  ],
  1: [
    { symbol: "ETH", name: "Ether", address: null, decimals: 18 },
    { symbol: "USDC", name: "USD Coin", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
    { symbol: "USDT", name: "Tether USD", address: USDT_BY_CHAIN[1], decimals: 6 },
    { symbol: "DAI", name: "Dai", address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", decimals: 18 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", decimals: 18 },
    { symbol: "WBTC", name: "Wrapped Bitcoin", address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", decimals: 8 },
  ],
  8453: [
    { symbol: "ETH", name: "Ether", address: null, decimals: 18 },
    { symbol: "USDC", name: "USD Coin", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
    { symbol: "USDT", name: "Tether USD (bridged)", address: USDT_BY_CHAIN[8453], decimals: 6 },
    { symbol: "DAI", name: "Dai", address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", decimals: 18 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x4200000000000000000000000000000000000006", decimals: 18 },
  ],
};

export const SUPPORTED_CHAINS: ChainId[] = [137, 1, 8453];

export type TokenBalance = TokenMeta & {
  chainId: ChainId;
  raw: string; // bigint as string (RPC-safe across the server boundary)
  formatted: string; // human number string
  isNative: boolean;
};
