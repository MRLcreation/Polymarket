// Live order book subscription via Polymarket CLOB WebSocket.
// Invalidates the ["orderbook", tokenId] query whenever a book/price_change
// event arrives so the cached snapshot is re-fetched immediately.
// Falls back gracefully if WS fails (the page also polls every 3s).
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

const WS_URL = "wss://ws-subscriptions-clob.polymarket.com/ws/market";

export function useOrderBookLive(tokenId: string | undefined | null) {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<number>(0);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!tokenId || typeof window === "undefined") return;
    let cancelled = false;
    let retry = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const connect = () => {
      if (cancelled) return;
      let ws: WebSocket;
      try {
        ws = new WebSocket(WS_URL);
      } catch {
        scheduleReconnect();
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        retry = 0;
        setConnected(true);
        try {
          ws.send(JSON.stringify({ type: "Market", assets_ids: [tokenId] }));
        } catch {}
        pingTimer = setInterval(() => {
          try { ws.send("PING"); } catch {}
        }, 25_000);
      };

      ws.onmessage = (evt) => {
        if (typeof evt.data !== "string" || evt.data === "PONG") return;
        setLastEventAt(Date.now());
        qc.invalidateQueries({ queryKey: ["orderbook", tokenId] });
      };

      ws.onerror = () => { /* handled by onclose */ };
      ws.onclose = () => {
        setConnected(false);
        if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      if (cancelled) return;
      retry = Math.min(retry + 1, 6);
      const delay = Math.min(1000 * 2 ** retry, 15_000);
      retryTimer = setTimeout(connect, delay);
    };

    connect();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (pingTimer) clearInterval(pingTimer);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
        try { ws.close(); } catch {}
      }
    };
  }, [tokenId, qc]);

  return { connected, lastEventAt };
}
