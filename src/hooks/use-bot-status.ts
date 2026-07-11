import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type BotStatus = {
  running: number;
  total: number;
  equity: number;
  lastTick: string | null;
  state: "running" | "partial" | "paused" | "idle";
};

export function useBotStatus() {
  return useQuery<BotStatus>({
    queryKey: ["bot-status"],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return { running: 0, total: 0, equity: 0, lastTick: null, state: "idle" };
      const { data: wallets } = await supabase
        .from("wallets")
        .select("id,balance_usdc")
        .eq("user_id", auth.user.id);
      const ids = (wallets ?? []).map((w) => w.id);
      if (ids.length === 0) return { running: 0, total: 0, equity: 0, lastTick: null, state: "idle" };
      const [settingsRes, lastOrderRes, lastTradeRes] = await Promise.all([
        supabase.from("strategy_settings").select("wallet_id,engine_running").in("wallet_id", ids),
        supabase.from("orders").select("created_at").in("wallet_id", ids).order("created_at", { ascending: false }).limit(1).maybeSingle(),
        supabase.from("trades").select("executed_at").in("wallet_id", ids).order("executed_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      const settings = settingsRes.data ?? [];
      const running = settings.filter((s) => s.engine_running).length;
      const equity = (wallets ?? []).reduce((a, w) => a + Number(w.balance_usdc ?? 0), 0);
      const candidates = [lastOrderRes.data?.created_at, lastTradeRes.data?.executed_at].filter(Boolean) as string[];
      const lastTick = candidates.sort().slice(-1)[0] ?? null;
      const total = ids.length;
      const state: BotStatus["state"] =
        running === 0 ? (total === 0 ? "idle" : "paused")
          : running === total ? "running"
          : "partial";
      return { running, total, equity, lastTick, state };
    },
    refetchInterval: 5000,
    staleTime: 4000,
  });
}
