// Subscribe to live order/trade/position/wallet changes for the signed-in user
// and invalidate the React Query caches the trading UI reads from. Mount once
// at the authenticated shell so every page gets real-time updates without
// re-subscribing per route.
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

// Tables WITH a user_id column (safe to filter by user_id)
const TABLES_BY_USER = ["wallet_activity", "wallet_transactions", "external_fills"] as const;
// Tables WITHOUT a user_id column — subscribe unfiltered; RLS scopes rows.
const TABLES_UNFILTERED = ["orders", "trades", "positions"] as const;
const INVALIDATE_KEYS: string[][] = [
  ["orders"], ["trades"], ["positions"],
  ["wallets"], ["wallet_transactions"], ["wallet_activity"],
  ["my-trading-wallet"], ["portfolio"], ["risk_trades_24h"], ["risk_logs_24h"],
];

export function useTradingRealtime() {
  const qc = useQueryClient();
  const [userId, setUserId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Local session first (fast) — no network wait on shell mount
    void supabase.auth.getSession().then(({ data }) => {
      if (!cancelled) setUserId(data.session?.user?.id ?? null);
    });
    const sub = supabase.auth.onAuthStateChange((_e, session) => {
      setUserId(session?.user?.id ?? null);
    });
    return () => {
      cancelled = true;
      sub.data.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!userId) return;
    // Debounce storms of postgres_changes so navigation stays snappy
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const invalidateAll = () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        for (const k of INVALIDATE_KEYS) {
          void qc.invalidateQueries({ queryKey: k });
        }
      }, 600);
    };
    const channel = supabase.channel(`rt-trading-${userId}`);
    for (const table of TABLES_BY_USER) {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table, filter: `user_id=eq.${userId}` },
        invalidateAll,
      );
    }
    for (const table of TABLES_UNFILTERED) {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table },
        invalidateAll,
      );
    }
    // wallets table: scope by user_id too (RLS already restricts but filter trims noise).
    channel.on(
      "postgres_changes",
      { event: "*", schema: "public", table: "wallets", filter: `user_id=eq.${userId}` },
      invalidateAll,
    );

    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      if (pollTimer) return;
      // Slower poll fallback — realtime is preferred
      pollTimer = setInterval(invalidateAll, 25_000);
    };
    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") stopPolling();
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED")
        startPolling();
    });

    const watchdog = setTimeout(() => {
      if (channel.state !== "joined") startPolling();
    }, 8000);

    return () => {
      clearTimeout(watchdog);
      if (debounce) clearTimeout(debounce);
      stopPolling();
      supabase.removeChannel(channel);
    };
  }, [qc, userId]);
}
