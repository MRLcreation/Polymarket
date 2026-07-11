import type { ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { wagmiConfig } from "@/lib/wagmi";

/**
 * Always provide Wagmi context so any child that calls useAccount / useConnect
 * (token swap dialog, connect button) never crashes with "WagmiProvider Not Found".
 *
 * Must sit *inside* the app's QueryClientProvider (see __root.tsx).
 * Do NOT nest another QueryClientProvider here — that would shadow the app cache.
 *
 * Config uses `ssr: true` so first paint is safe under TanStack Start.
 */
export function WalletProvider({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={typeof window !== "undefined"}>
      {children}
    </WagmiProvider>
  );
}
