// Global realtime listener: surfaces a sonner toast when any of the current
// user's withdrawals flips from pending → confirmed or failed.
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { explorerTx } from "@/lib/chains";

type Row = {
  id: string;
  user_id: string;
  type: string;
  status: "pending" | "confirmed" | "failed";
  amount: number;
  token: string;
  tx_hash: string | null;
  chain: string | null;
};

export function useWithdrawalNotifications() {
  const qc = useQueryClient();
  useEffect(() => {
    let active = true;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    (async () => {
      let userId: string | null = null;
      try {
        const { data } = await supabase.auth.getUser();
        userId = data.user?.id ?? null;
      } catch {
        // Network blips must never surface as uncaught page errors
        return;
      }
      if (!active) return;
      if (!userId) return;
      channel = supabase
        .channel(`withdrawal-notifications-${userId}-${crypto.randomUUID()}`)
        .on(
          "postgres_changes",
          {
            event: "UPDATE",
            schema: "public",
            table: "wallet_transactions",
            filter: `user_id=eq.${userId}`,
          },
          (payload) => {
            const next = payload.new as Row;
            const prev = payload.old as Row;
            if (next.type !== "withdraw") return;
            if (next.status === prev.status) return;

            const amt = `${Number(next.amount).toLocaleString(undefined, { maximumFractionDigits: 6 })} ${next.token}`;
            const link =
              next.tx_hash && next.chain
                ? { label: "View on explorer", onClick: () => window.open(explorerTx(next.chain!, next.tx_hash!), "_blank", "noopener") }
                : undefined;

            if (next.status === "confirmed") {
              toast.success(`Withdrawal confirmed`, {
                description: `${amt} settled on-chain.`,
                action: link,
              });
            } else if (next.status === "failed") {
              toast.error(`Withdrawal failed`, {
                description: `${amt} was reverted — funds refunded to your wallet.`,
                action: link,
              });
            }
            qc.invalidateQueries({ queryKey: ["withdrawals"] });
            qc.invalidateQueries({ queryKey: ["wallets"] });
            qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
          },
        )
        .subscribe();
    })();

    return () => {
      active = false;
      if (channel) supabase.removeChannel(channel);
    };
  }, [qc]);
}
