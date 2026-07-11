import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { liveTradingPreflight, liveTradingTick } from "@/lib/live-trading.functions";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";

type LiveRun = { at: number; placed: number; errors: string[] };

/**
 * Live wallet autopilot. Only runs when preflight says eligible > 0
 * (engine_running + key + balance). Stops immediately when engines are paused.
 */
export function useLiveAutopilot(opts: { intervalSec?: number; enabled?: boolean } = {}) {
  const intervalSec = Math.max(15, opts.intervalSec ?? 30);
  const enabled = opts.enabled !== false;
  const qc = useQueryClient();
  const tick = useServerFn(liveTradingTick);
  const preflight = useServerFn(liveTradingPreflight);
  const inFlight = useRef(false);
  const timer = useRef<number | null>(null);
  const stopRequested = useRef(false);
  const [lastRun, setLastRun] = useState<LiveRun | null>(null);
  const [error, setError] = useState<string | null>(null);

  const status = useQuery({
    queryKey: ["live-autopilot-status"],
    refetchInterval: 12_000,
    staleTime: 6_000,
    enabled,
    queryFn: () => preflight(),
    placeholderData: (prev) => prev,
  });

  useRealtimeInvalidate("strategy_settings", ["live-autopilot-status"], {
    pollMs: 8_000,
    debounceMs: 400,
    enabled,
  });

  const eligible = status.data?.eligible ?? 0;
  const active = enabled && eligible > 0;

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
        const r = await tick({ data: {} });
        if (stopRequested.current) return;
        setLastRun({ at: Date.now(), placed: r.placed, errors: r.errors ?? [] });
        if (r.errors && r.errors.length > 0) setError(r.errors[0]);
        else setError(null);
        // Do NOT invalidate live-trading-readiness every tick (CLOB probes are heavy).
        void qc.invalidateQueries({
          predicate: (q) => {
            const k = q.queryKey[0];
            return (
              k === "orders-active" ||
              k === "bot-fills-feed" ||
              k === "portfolio" ||
              k === "bot-status" ||
              k === "positions-by-market"
            );
          },
        });
      } catch (e) {
        if (!stopRequested.current) {
          setError(e instanceof Error ? e.message : String(e));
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
    eligible,
    totalLive: status.data?.total ?? 0,
    blockers: status.data?.blockers ?? [],
    lastRun,
    error,
    intervalSec,
  };
}
