import { createFileRoute } from "@tanstack/react-router";
import { ConnectWalletButton } from "@/components/connect-wallet-button";

// Public route used by the Playwright e2e suite to exercise the wallet
// provider hydration + connect flow. Safe to leave in production: it only
// renders the same connect button used elsewhere in the app.
export const Route = createFileRoute("/wallet-test")({
  component: WalletTestPage,
});

function WalletTestPage() {
  return (
    <main className="min-h-screen flex items-center justify-center p-8">
      <div data-testid="wallet-test-root" className="flex flex-col items-center gap-4">
        <h1 className="text-lg font-semibold">Wallet Test Harness</h1>
        <ConnectWalletButton />
      </div>
    </main>
  );
}
