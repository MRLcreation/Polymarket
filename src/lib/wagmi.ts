import { http, createConfig } from "wagmi";
import { polygon, mainnet, base } from "wagmi/chains";
import { injected } from "wagmi/connectors";

// Browser-only wagmi config. Polygon (primary) + Ethereum + Base so the wallet-tokens
// dialog can execute LiFi swap transactions on whichever chain the user holds the asset.
export const wagmiConfig = createConfig({
  chains: [polygon, mainnet, base],
  connectors: [injected({ shimDisconnect: true })],
  transports: {
    [polygon.id]: http(),
    [mainnet.id]: http(),
    [base.id]: http(),
  },
  ssr: true,
});

export const POLYGON_CHAIN_ID = polygon.id;
