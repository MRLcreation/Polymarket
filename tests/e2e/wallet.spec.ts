import { test, expect, type Page, type ConsoleMessage } from "@playwright/test";

// Routes the test will visit. Authenticated routes redirect to /auth when
// not signed in — that redirect itself must hydrate cleanly.
const ROUTES = [
  "/",
  "/auth",
  "/wallet-test",
  "/analytics",
  "/architecture",
  "/copy-trading",
  "/engine",
  "/markets",
  "/modules",
  "/profile",
  "/reward-engine",
  "/rewards",
  "/risk",
  "/roadmap",
  "/strategy",
  "/wallets",
];

// Inject a minimal EIP-1193 stub so wagmi's `injected` connector can resolve
// without a real browser wallet extension.
async function installMockWallet(page: Page) {
  await page.addInitScript(() => {
    const address = "0x1111111111111111111111111111111111111111";
    const listeners: Record<string, Array<(...a: unknown[]) => void>> = {};
    const provider = {
      isMetaMask: true,
      request: async ({ method }: { method: string }) => {
        switch (method) {
          case "eth_chainId":
          case "net_version":
            return "0x89"; // polygon
          case "eth_requestAccounts":
          case "eth_accounts":
            return [address];
          case "wallet_switchEthereumChain":
            return null;
          default:
            return null;
        }
      },
      on: (event: string, cb: (...a: unknown[]) => void) => {
        (listeners[event] ||= []).push(cb);
      },
      removeListener: (event: string, cb: (...a: unknown[]) => void) => {
        listeners[event] = (listeners[event] || []).filter((f) => f !== cb);
      },
    };
    Object.defineProperty(window, "ethereum", { value: provider, configurable: true });
  });
}

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg: ConsoleMessage) => {
    if (msg.type() === "error") {
      const text = msg.text();
      // Ignore well-known noise unrelated to hydration / wallet provider
      if (/Failed to load resource|net::ERR_/i.test(text)) return;
      errors.push(`console: ${text}`);
    }
  });
  return errors;
}

test.describe("wallet provider hydration", () => {
  for (const path of ROUTES) {
    test(`hydrates without error on ${path}`, async ({ page }) => {
      await installMockWallet(page);
      const errors = collectErrors(page);
      const response = await page.goto(path, { waitUntil: "networkidle" });
      expect(response, `no response for ${path}`).not.toBeNull();
      // Either the page renders or it redirects to /auth — both must be < 400.
      expect(response!.status()).toBeLessThan(400);
      // Hydration-specific errors must not appear.
      const hydrationErrors = errors.filter((e) => /Hydration|#418|#419|#421|#423/i.test(e));
      expect(hydrationErrors, hydrationErrors.join("\n")).toHaveLength(0);
    });
  }
});

test("connect flow links the mock wallet", async ({ page }) => {
  await installMockWallet(page);
  const errors = collectErrors(page);
  await page.goto("/wallet-test", { waitUntil: "networkidle" });

  const connect = page.getByRole("button", { name: /connect wallet/i });
  await expect(connect).toBeVisible();
  await connect.click();

  // After a successful connect the button is replaced by the shortened
  // address inside a dropdown trigger: e.g. "0x1111…1111".
  await expect(page.locator("text=/0x1111.+1111/")).toBeVisible({ timeout: 15_000 });

  const hydrationErrors = errors.filter((e) => /Hydration|#418/i.test(e));
  expect(hydrationErrors, hydrationErrors.join("\n")).toHaveLength(0);
});
