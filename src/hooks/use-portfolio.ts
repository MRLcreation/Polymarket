// Single source of truth for balances, PnL and equity across the dashboard.
// Paper mode  → wallets.balance_usdc (simulated ledger)
// Live mode   → on-chain pUSD when available, positions from DB
//
// Performance: both modes are prefetched so Paper ↔ Live switches use cache
// instantly (no flash to $0 while the other mode loads).
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { fetchMyPortfolio } from "@/lib/portfolio.functions";
import { EMPTY_PORTFOLIO, type Portfolio } from "@/lib/portfolio";

export type { Portfolio } from "@/lib/portfolio";
export { fmtUsd, fmtSignedUsd, fmtPct } from "@/lib/portfolio";

export function usePortfolio(mode: "paper" | "live", opts: { realtime?: boolean } = {}) {
  const isPaper = mode === "paper";
  const fetchPortfolio = useServerFn(fetchMyPortfolio);
  const qc = useQueryClient();
  const realtime = opts.realtime ?? true;

  // Prefetch the OTHER mode so toggle is instant
  useEffect(() => {
    const other: "paper" | "live" = mode === "paper" ? "live" : "paper";
    void qc.prefetchQuery({
      queryKey: ["portfolio", other],
      queryFn: async () => {
        try {
          return await fetchPortfolio({ data: { mode: other } });
        } catch {
          return EMPTY_PORTFOLIO;
        }
      },
      staleTime: 10_000,
    });
  }, [mode, qc, fetchPortfolio]);

  const q = useQuery<Portfolio>({
    queryKey: ["portfolio", mode],
    refetchInterval: isPaper ? 6_000 : 12_000,
    staleTime: 3_000,
    // Instant switch: show cached data for this mode; never inherit the other mode's numbers
    placeholderData: (prev) => prev,
    queryFn: async () => {
      try {
        return await fetchPortfolio({ data: { mode } });
      } catch (e) {
        console.error("[usePortfolio]", (e as Error).message);
        // Keep last good cache on transient errors — never flash empty $0
        const prev = qc.getQueryData<Portfolio>(["portfolio", mode]);
        return prev ?? EMPTY_PORTFOLIO;
      }
    },
  });

  useRealtimeInvalidate("wallets", ["portfolio", mode], { enabled: realtime, debounceMs: 300, pollMs: 12_000 });
  useRealtimeInvalidate("positions", ["portfolio", mode], { enabled: realtime, debounceMs: 300, pollMs: 12_000 });
  useRealtimeInvalidate("orders", ["portfolio", mode], { enabled: realtime, debounceMs: 400, pollMs: 12_000 });
  useRealtimeInvalidate("trades", ["portfolio", mode], {
    enabled: realtime && isPaper,
    debounceMs: 300,
    pollMs: 10_000,
  });
  useRealtimeInvalidate("rewards", ["portfolio", mode], {
    enabled: realtime,
    debounceMs: 400,
    pollMs: 15_000,
  });

  // Prefer this mode's cache (even while fetching) so the top bar flips immediately
  const cached = qc.getQueryData<Portfolio>(["portfolio", mode]);
  return q.data ?? cached ?? EMPTY_PORTFOLIO;
}
