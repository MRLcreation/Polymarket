// Global realtime listener: surfaces a sonner toast when a new confirmed
// on-chain deposit is credited to any of the current user's wallets.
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
  from_address: string | null;
};

function shortAddr(a: string | null) {
  if (!a) return "";
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

export function useDepositNotifications() {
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
      if (!active || !userId) return;

      const handle = (row: Row, kind: "INSERT" | "UPDATE") => {
        if (row.type !== "deposit") return;
        if (row.status !== "confirmed") return;
        if (!row.tx_hash) return; // on-chain only

        const amt = `${Number(row.amount).toLocaleString(undefined, {
          maximumFractionDigits: 6,
        })} ${row.token}`;
        const from = row.from_address ? ` from ${shortAddr(row.from_address)}` : "";
        const link =
          row.tx_hash && row.chain
            ? {
                label: "View on explorer",
                onClick: () =>
                  window.open(explorerTx(row.chain!, row.tx_hash!), "_blank", "noopener"),
              }
            : undefined;

        toast.success("Deposit received", {
          description: `${amt}${from} confirmed on-chain.`,
          action: link,
          id: `deposit-${row.id}-${kind}`,
        });

        qc.invalidateQueries({ queryKey: ["wallet-transactions"] });
        qc.invalidateQueries({ queryKey: ["wallet-activity"] });
        qc.invalidateQueries({ queryKey: ["wallets"] });
      };

      channel = supabase
        .channel(`deposit-notifications-${userId}-${crypto.randomUUID()}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "wallet_transactions",
            filter: `user_id=eq.${userId}`,
          },
          (payload) => handle(payload.new as Row, "INSERT"),
        )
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
            if (prev.status === "confirmed") return;
            handle(next, "UPDATE");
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
