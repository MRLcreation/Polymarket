// Shared paper/live wallet scope — every page should use header mode the same way.
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { useTradingMode, type TradingMode } from "@/hooks/use-trading-mode";

export type ModeWallet = {
  id: string;
  label: string;
  paper_mode: boolean;
  status?: string;
  balance_usdc?: number | null;
  address?: string | null;
};

/** Query keys / tables that must refresh after any paper or live trade. */
export const TRADING_SURFACE_KEYS = [
  "trading-wallets-all",
  "trading-wallet",
  "mode-wallets",
  "wallets",
  "wallets-active",
  "strategy-wallets",
  "reward-engine-wallets",
  "orders",
  "orders-active",
  "bot-fills-feed",
  "bot-activity-feed",
  "bot-activity-real",
  "bot-activity-status-v2",
  "positions",
  "positions-by-market",
  "portfolio",
  "dashboard-fills-24h",
  "event-recent-orders",
  "risk-events-24h",
  "live-trading-readiness",
] as const;

export function invalidateTradingSurfaces(qc: QueryClient) {
  void qc.invalidateQueries({
    predicate: (q) => {
      const k = String(q.queryKey[0] ?? "");
      return (TRADING_SURFACE_KEYS as readonly string[]).includes(k);
    },
  });
}

/**
 * Active wallets for the current header Paper/Live mode only.
 * Same filter as Dashboard / Engine / Markets / Event.
 */
export function useModeWallets(opts?: {
  select?: string;
  queryKey?: string;
}) {
  const { mode, isPaper } = useTradingMode();
  const select =
    opts?.select ?? "id,label,paper_mode,status,balance_usdc,address";
  const key = opts?.queryKey ?? "mode-wallets";

  const q = useQuery({
    queryKey: [key, mode],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [] as ModeWallet[];
      const { data, error } = await supabase
        .from("wallets")
        .select(select)
        .eq("user_id", auth.user.id)
        .eq("status", "active")
        .eq("paper_mode", isPaper)
        .order("created_at");
      if (error) throw error;
      return (data ?? []) as unknown as ModeWallet[];
    },
    staleTime: 5_000,
    placeholderData: (p) => p,
  });

  useRealtimeInvalidate("wallets", [key, mode], { pollMs: 8_000 });

  const wallets = q.data ?? [];
  const [walletId, setWalletId] = useState<string | null>(null);

  useEffect(() => {
    if (!wallets.length) {
      setWalletId(null);
      return;
    }
    if (walletId && wallets.some((w) => w.id === walletId)) return;
    setWalletId(wallets[0].id);
  }, [wallets, walletId, mode]);

  const selected = useMemo(
    () => wallets.find((w) => w.id === walletId) ?? null,
    [wallets, walletId],
  );

  return {
    mode: mode as TradingMode,
    isPaper,
    isLive: !isPaper,
    wallets,
    walletId,
    setWalletId,
    selected,
    isLoading: q.isLoading,
    isError: q.isError,
    error: q.error,
    refetch: q.refetch,
  };
}

/** Filter client rows to header mode (paper flag or wallet map). */
export function filterOrdersByMode<T extends { paper?: boolean | null }>(
  rows: T[],
  isPaper: boolean,
): T[] {
  return rows.filter((r) => !!r.paper === isPaper);
}
