// Balance Statement — a bank-statement view of a wallet's cash. Every trade is
// one ledger line: BUY = money out (−cost), SELL = money in (+proceeds), with
// the running balance AFTER each entry reconstructed backwards from the
// wallet's current cash. Answers "why did my balance go down/up?" at a glance.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { PanelCard } from "@/components/stat-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { fmtUsd } from "@/lib/portfolio";
import { ModeBadge } from "@/hooks/use-trading-mode";
import { cn } from "@/lib/utils";

const LIMIT = 60;

type StatementRow = {
  id: string;
  at: string;
  side: string;
  market: string;
  qty: number;
  price: number;
  pnl: number;
  amount: number; // signed cash movement: BUY −cost, SELL +proceeds
  balanceAfter: number;
};

export function BalanceStatement({ mode }: { mode: "paper" | "live" }) {
  const isPaper = mode === "paper";
  const [walletId, setWalletId] = useState<string | null>(null);

  const wallets = useQuery({
    queryKey: ["statement-wallets", mode],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [];
      const { data } = await supabase
        .from("wallets")
        .select("id,label,balance_usdc")
        .eq("user_id", auth.user.id)
        .eq("paper_mode", isPaper)
        .order("created_at");
      return data ?? [];
    },
  });
  useEffect(() => { setWalletId(null); }, [mode]);
  const activeWalletId = walletId ?? wallets.data?.[0]?.id ?? null;
  const activeWallet = (wallets.data ?? []).find((w) => w.id === activeWalletId);

  const statement = useQuery({
    queryKey: ["balance-statement", activeWalletId],
    enabled: !!activeWalletId,
    refetchInterval: 10_000,
    queryFn: async (): Promise<StatementRow[]> => {
      // Fresh cash + newest trades, then walk BACKWARDS: the newest row's
      // balance-after is the current cash; undo each trade to get the one before.
      const [{ data: w }, { data: trades }] = await Promise.all([
        supabase.from("wallets").select("balance_usdc").eq("id", activeWalletId!).single(),
        supabase
          .from("trades")
          .select("id, side, price, size, fee_usdc, pnl, executed_at, markets(name)")
          .eq("wallet_id", activeWalletId!)
          .order("executed_at", { ascending: false })
          .limit(LIMIT),
      ]);
      let running = Number(w?.balance_usdc ?? 0);
      const rows: StatementRow[] = [];
      for (const t of trades ?? []) {
        const notional = Number(t.price) * Number(t.size);
        const fee = Number(t.fee_usdc ?? 0);
        const isBuy = String(t.side).toUpperCase() === "BUY";
        const amount = isBuy ? -(notional + fee) : notional - fee;
        rows.push({
          id: t.id,
          at: t.executed_at,
          side: isBuy ? "BUY" : "SELL",
          market: (t.markets as { name?: string } | null)?.name ?? "—",
          qty: Number(t.size),
          price: Number(t.price),
          pnl: Number(t.pnl ?? 0),
          amount,
          balanceAfter: running,
        });
        running -= amount; // undo → balance before this trade
      }
      return rows;
    },
  });
  useRealtimeInvalidate("trades", ["balance-statement", activeWalletId], { pollMs: 10_000 });

  const rows = statement.data ?? [];

  return (
    <PanelCard
      title={isPaper ? "Paper pUSD Statement" : "Live pUSD Statement"}
      subtitle={
        isPaper
          ? "Paper ledger: BUY = pUSD out, SELL = pUSD in, running balance after each entry."
          : "Live wallet ledger movements (app credits). On-chain pUSD is shown on the Portfolio Summary."
      }
      right={
        <div className="flex items-center gap-2">
          <Select value={activeWalletId ?? undefined} onValueChange={setWalletId}>
            <SelectTrigger className="h-8 w-[180px] text-xs"><SelectValue placeholder="Wallet" /></SelectTrigger>
            <SelectContent>
              {(wallets.data ?? []).map((w) => (
                <SelectItem key={w.id} value={w.id}>{w.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ModeBadge mode={mode} />
        </div>
      }
    >
      {rows.length === 0 ? (
        <div className="flex h-24 items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground">
          No trades yet for this wallet.
        </div>
      ) : (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-card">
              <tr className="border-b border-border/60 text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="py-2 pr-2 text-left font-medium">Time</th>
                <th className="px-2 py-2 text-left font-medium">Type</th>
                <th className="px-2 py-2 text-left font-medium">Market</th>
                <th className="px-2 py-2 text-right font-medium">Qty @ Price</th>
                <th className="px-2 py-2 text-right font-medium">Amount</th>
                <th className="px-2 py-2 text-right font-medium">Balance after</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-border/20 tabular-nums hover:bg-accent/20">
                  <td className="py-1.5 pr-2 whitespace-nowrap text-muted-foreground">
                    {new Date(r.at).toLocaleTimeString()}
                  </td>
                  <td className="px-2">
                    <span className={cn(
                      "inline-flex items-center gap-0.5 font-semibold",
                      r.side === "BUY" ? "text-destructive" : "text-success",
                    )}>
                      {r.side === "BUY" ? <ArrowDownRight className="h-3 w-3" /> : <ArrowUpRight className="h-3 w-3" />}
                      {r.side}
                    </span>
                  </td>
                  <td className="max-w-[220px] truncate px-2 text-muted-foreground">{r.market}</td>
                  <td className="px-2 text-right whitespace-nowrap">{r.qty.toFixed(2)} @ ${r.price.toFixed(3)}</td>
                  <td className={cn("px-2 text-right font-medium whitespace-nowrap", r.amount < 0 ? "text-destructive" : "text-success")}>
                    {r.amount >= 0 ? "+" : ""}{fmtUsd(r.amount)}
                    {r.side === "SELL" && r.pnl !== 0 && (
                      <span className="ml-1 text-[10px] text-muted-foreground">({r.pnl > 0 ? "+" : ""}{fmtUsd(r.pnl)} pnl)</span>
                    )}
                  </td>
                  <td className="px-2 text-right font-semibold whitespace-nowrap">{fmtUsd(r.balanceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 text-[10px] text-muted-foreground">
            Last {rows.length} movements · current pUSD {fmtUsd(Number(activeWallet?.balance_usdc ?? 0))} ·
            money that left as BUYs is held as position value until sold (see Wallet Reconciliation).
          </div>
        </div>
      )}
    </PanelCard>
  );
}
