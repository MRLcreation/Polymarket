// Realtime subscription helper — invalidate a React Query key
// whenever Supabase emits a postgres_changes event for the given table.
// Debounced invalidation + poll fallback = fast UI without refetch storms.
import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export function useRealtimeInvalidate(
  table: string,
  queryKey: readonly unknown[],
  opts: {
    schema?: string;
    filter?: string;
    pollMs?: number;
    enabled?: boolean;
    /** Debounce realtime invalidations (ms). Default 400. */
    debounceMs?: number;
  } = {},
) {
  const qc = useQueryClient();
  const pollMs = opts.pollMs ?? 22_000;
  const debounceMs = opts.debounceMs ?? 500;
  const enabled = opts.enabled ?? true;
  const queryKeyHash = JSON.stringify(queryKey);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const currentQueryKey = JSON.parse(queryKeyHash) as readonly unknown[];

    const invalidate = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        void qc.invalidateQueries({ queryKey: currentQueryKey });
      }, debounceMs);
    };

    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = setInterval(() => {
        void qc.invalidateQueries({ queryKey: currentQueryKey });
      }, pollMs);
    };
    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const channel = supabase
      .channel(`rt-${table}-${queryKeyHash}`)
      .on(
        "postgres_changes",
        { event: "*", schema: opts.schema ?? "public", table, filter: opts.filter },
        () => invalidate(),
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          stopPolling();
        } else if (
          status === "CHANNEL_ERROR" ||
          status === "TIMED_OUT" ||
          status === "CLOSED"
        ) {
          startPolling();
        }
      });

    const watchdog = setTimeout(() => {
      if (channel.state !== "joined") startPolling();
    }, 6000);

    return () => {
      clearTimeout(watchdog);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      stopPolling();
      void supabase.removeChannel(channel);
    };
  }, [qc, queryKeyHash, table, opts.schema, opts.filter, pollMs, debounceMs, enabled]);
}
