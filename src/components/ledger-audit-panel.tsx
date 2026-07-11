// Reconciliation Audit — runs the forensic ledger audit and renders per-wallet
// expected-vs-actual so a broken Total Account Value can be traced to a
// concrete cause (cash leak / inventory leak / real trading loss).
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, CheckCircle2, HeartPulse, Loader2, Search, Wrench } from "lucide-react";
import { toast } from "sonner";
import { PanelCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { auditPaperLedger, rebuildPositionsFromLedger, repairPnlAccumulator, type WalletAudit } from "@/lib/audit.functions";
import { fmtUsd } from "@/lib/portfolio";
import { cn } from "@/lib/utils";

export function LedgerAuditPanel() {
  const runAudit = useServerFn(auditPaperLedger);
  const runRepair = useServerFn(repairPnlAccumulator);
  const [rows, setRows] = useState<WalletAudit[] | null>(null);

  const audit = useMutation({
    mutationFn: async () => {
      const res = await runAudit({});
      const wallets = (res as { wallets?: WalletAudit[] })?.wallets;
      if (!Array.isArray(wallets)) throw new Error("Audit returned no wallet list");
      return wallets;
    },
    onSuccess: (w) => {
      setRows(w);
      if (w.length === 0) toast.message("No paper wallets to audit");
      else toast.success(`Audit complete · ${w.length} paper wallet(s)`);
    },
    onError: (e: Error) => toast.error(`Audit failed: ${e.message}`),
  });

  const repair = useMutation({
    mutationFn: async () => runRepair({}),
    onSuccess: (r: { repaired: number }) => {
      toast.success(
        `Realized-PnL accumulator rebuilt for ${r.repaired} wallet(s) — re-running audit…`,
      );
      audit.mutate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const runRebuild = useServerFn(rebuildPositionsFromLedger);
  const rebuild = useMutation({
    mutationFn: async () => runRebuild({}),
    onSuccess: (r: { created: number; updated: number; restoredCost: number }) => {
      toast.success(
        `Positions rebuilt from ledger: ${r.created} created, ${r.updated} corrected — ${fmtUsd(r.restoredCost)} of inventory restored.`,
        { duration: 10000 },
      );
      audit.mutate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const totals = (rows ?? []).reduce(
    (a, r) => ({
      starting: a.starting + r.startingBalance,
      cash: a.cash + r.actualCash,
      buys: a.buys + r.buyCost,
      sells: a.sells + r.sellProceeds,
      pnl: a.pnl + r.tradesPnlSum,
      open: a.open + r.openCostBasis,
      cashDelta: a.cashDelta + r.cashDelta,
      invDelta: a.invDelta + r.inventoryDelta,
    }),
    { starting: 0, cash: 0, buys: 0, sells: 0, pnl: 0, open: 0, cashDelta: 0, invDelta: 0 },
  );

  const sgn = (n: number) => (n >= 0 ? "+" : "") + fmtUsd(n);
  const dCls = (n: number) => (Math.abs(n) > 1 ? "text-destructive font-semibold" : "text-success");

  return (
    <PanelCard
      title="Reconciliation Audit"
      subtitle="Rebuilds each paper wallet's cash flow from the trades ledger and compares with actual balances — pinpoints where money went."
      right={
        <div className="flex gap-2">
          {rows?.some((r) => Math.abs(r.pnlAccumDelta) > 1) && (
            <Button size="sm" variant="outline" disabled={repair.isPending} onClick={() => repair.mutate()}>
              {repair.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Wrench className="mr-1.5 h-3.5 w-3.5" />}
              Repair realized accumulator
            </Button>
          )}
          {rows?.some((r) => Math.abs(r.inventoryDelta) > 1) && (
            <Button size="sm" variant="outline" disabled={rebuild.isPending} onClick={() => rebuild.mutate()}>
              {rebuild.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <HeartPulse className="mr-1.5 h-3.5 w-3.5" />}
              Rebuild positions from ledger
            </Button>
          )}
          <Button size="sm" disabled={audit.isPending} onClick={() => audit.mutate()}>
            {audit.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Search className="mr-1.5 h-3.5 w-3.5" />}
            Run ledger audit
          </Button>
        </div>
      }
    >
      {!rows ? (
        <div className="flex h-24 items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground">
          Run the audit to reconstruct every dollar from the trade ledger.
        </div>
      ) : (
        <div className="space-y-4">
          <div className="mobile-table-scroll overflow-x-auto max-w-full" data-mobile-scroll="true">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/60 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <th className="py-2 pr-2 text-left font-medium">Wallet</th>
                  <th className="px-2 py-2 text-right font-medium">Start</th>
                  <th className="px-2 py-2 text-right font-medium">Buys Σ</th>
                  <th className="px-2 py-2 text-right font-medium">Sells Σ</th>
                  <th className="px-2 py-2 text-right font-medium">PnL Σ (ledger)</th>
                  <th className="px-2 py-2 text-right font-medium">PnL accum</th>
                  <th className="px-2 py-2 text-right font-medium">Expected cash</th>
                  <th className="px-2 py-2 text-right font-medium">Actual cash</th>
                  <th className="px-2 py-2 text-right font-medium">Cash Δ</th>
                  <th className="px-2 py-2 text-right font-medium">Open cost</th>
                  <th className="px-2 py-2 text-right font-medium">Inventory Δ</th>
                  <th className="px-2 py-2 text-right font-medium">Trades</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.walletId} className="border-b border-border/30 tabular-nums">
                    <td className="py-2 pr-2 font-medium">{r.label}{r.truncated ? " ⚠︎(truncated)" : ""}</td>
                    <td className="px-2 text-right text-muted-foreground">{fmtUsd(r.startingBalance)}</td>
                    <td className="px-2 text-right">{fmtUsd(r.buyCost)}</td>
                    <td className="px-2 text-right">{fmtUsd(r.sellProceeds)}</td>
                    <td className={cn("px-2 text-right", r.tradesPnlSum < -1 ? "text-destructive" : "text-success")}>{sgn(r.tradesPnlSum)}</td>
                    <td className={cn("px-2 text-right", dCls(r.pnlAccumDelta))}>{sgn(r.pnl24hAccumulator)}</td>
                    <td className="px-2 text-right">{fmtUsd(r.expectedCash)}</td>
                    <td className="px-2 text-right">{fmtUsd(r.actualCash)}</td>
                    <td className={cn("px-2 text-right", dCls(r.cashDelta))}>{sgn(r.cashDelta)}</td>
                    <td className="px-2 text-right">{fmtUsd(r.openCostBasis)}</td>
                    <td className={cn("px-2 text-right", dCls(r.inventoryDelta))}>{sgn(r.inventoryDelta)}</td>
                    <td className="px-2 text-right text-muted-foreground">{r.tradeCount}</td>
                  </tr>
                ))}
                <tr className="border-t-2 border-border font-semibold tabular-nums">
                  <td className="py-2 pr-2">Totals</td>
                  <td className="px-2 text-right">{fmtUsd(totals.starting)}</td>
                  <td className="px-2 text-right">{fmtUsd(totals.buys)}</td>
                  <td className="px-2 text-right">{fmtUsd(totals.sells)}</td>
                  <td className={cn("px-2 text-right", totals.pnl < -1 ? "text-destructive" : "text-success")}>{sgn(totals.pnl)}</td>
                  <td />
                  <td /><td />
                  <td className={cn("px-2 text-right", dCls(totals.cashDelta))}>{sgn(totals.cashDelta)}</td>
                  <td className="px-2 text-right">{fmtUsd(totals.open)}</td>
                  <td className={cn("px-2 text-right", dCls(totals.invDelta))}>{sgn(totals.invDelta)}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>

          <div className="space-y-1.5">
            {rows.map((r) => (
              <div key={r.walletId} className="flex items-start gap-2 text-xs">
                {r.verdict.startsWith("OK") ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                )}
                <span><span className="font-medium">{r.label}:</span> {r.verdict}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </PanelCard>
  );
}
