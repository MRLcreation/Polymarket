import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { paperTradingTick } from "@/lib/paper-trading.functions";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";

type RunInfo = { at: number; fills: number; rewards: number };

/**
 * When any paper wallet has engine_running=true, tick the paper engine on an
 * interval. Stops immediately when engine_running is cleared (fast stop).
 * Skips ticks while document is hidden to avoid stacking work.
 */
export function usePaperAutopilot(opts: { intervalSec?: number } = {}) {
  const intervalSec = Math.max(5, opts.intervalSec ?? 12);
  const qc = useQueryClient();
  const tick = useServerFn(paperTradingTick);
  const inFlight = useRef(false);
  const timer = useRef<number | null>(null);
  const stopRequested = useRef(false);
  const [lastRun, setLastRun] = useState<RunInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const status = useQuery({
    queryKey: ["paper-autopilot-status"],
    refetchInterval: 4_000,
    staleTime: 1_500,
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return { active: false, walletCount: 0 };
      const { data } = await supabase
        .from("wallets")
        .select("id,paper_mode,strategy_settings(engine_running)")
        .eq("user_id", auth.user.id)
        .eq("paper_mode", true);
      const active = (data ?? []).some((w) => {
        const ss = (w as { strategy_settings?: unknown }).strategy_settings;
        const row = Array.isArray(ss) ? ss[0] : ss;
        return !!(row as { engine_running?: boolean } | null)?.engine_running;
      });
      return { active, walletCount: (data ?? []).length };
    },
  });

  const active = !!status.data?.active;
  useRealtimeInvalidate("strategy_settings", ["paper-autopilot-status"], {
    pollMs: 4_000,
    debounceMs: 200,
  });

  useEffect(() => {
    stopRequested.current = !active;
    const clearTimer = () => {
      if (timer.current) {
        window.clearInterval(timer.current);
        timer.current = null;
      }
    };
    if (!active) {
      clearTimer();
      return;
    }

    const run = async () => {
      if (stopRequested.current || inFlight.current || document.hidden) return;
      inFlight.current = true;
      try {
        const r = await tick({ data: { ticks: 1 } });
        // If user paused mid-tick, drop results and skip invalidation storms
        if (stopRequested.current) return;
        setLastRun({ at: Date.now(), fills: r.fills, rewards: r.rewards });
        setError(null);
        // Single batched invalidation prefix refresh
        void qc.invalidateQueries({
          predicate: (q) => {
            const k = q.queryKey[0];
            return (
              k === "bot-fills-feed" ||
              k === "dashboard-fills-24h" ||
              k === "orders-active" ||
              k === "wallets" ||
              k === "portfolio" ||
              k === "positions-by-market" ||
              k === "bot-status" ||
              k === "bot-preflight" ||
              k === "rewards-dashboard" ||
              k === "paper-autopilot-status"
            );
          },
        });
      } catch (e) {
        if (!stopRequested.current) {
          const msg = e instanceof Error ? e.message : String(e);
          setError(msg);
          console.error("[paper-autopilot] tick failed:", msg);
        }
      } finally {
        inFlight.current = false;
      }
    };

    void run();
    timer.current = window.setInterval(() => void run(), intervalSec * 1000);
    const onVis = () => {
      if (document.visibilityState === "visible" && !stopRequested.current) void run();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopRequested.current = true;
      clearTimer();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [active, intervalSec, qc, tick]);

  return {
    active,
    paperWallets: status.data?.walletCount ?? 0,
    lastRun,
    error,
    intervalSec,
  };
}
