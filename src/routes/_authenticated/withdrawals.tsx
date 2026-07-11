import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpFromLine,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  RefreshCw,

  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { explorerTx, explorerAddress } from "@/lib/chains";
import {
  getTxDetails,
  listMyWithdrawals as listMyWithdrawalsFn,
  reconcilePendingTxs as reconcilePendingTxsFn,
} from "@/lib/wallet.functions";
import { listMyWallets as listMyWalletsFn } from "@/lib/portfolio.functions";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/withdrawals")({
  head: () => ({ meta: [{ title: "Withdrawals — Polymarket Liquidity Suite" }] }),
  component: WithdrawalsPage,
});

type Status = "pending" | "confirmed" | "failed";
type Filter = "all" | Status;
type Tx = {
  id: string;
  wallet_id: string;
  amount: number;
  token: string;
  status: Status | string;
  tx_hash: string | null;
  chain: string | null;
  to_address: string | null;
  created_at: string;
};
type Wallet = { id: string; label: string; address: string };

const card =
  "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";

function WithdrawalsPage() {
  const qc = useQueryClient();
  useRealtimeInvalidate("wallet_transactions", ["withdrawals"]);
  useRealtimeInvalidate("wallet_transactions", ["withdrawals-wallets"]);
  useRealtimeInvalidate("wallets", ["withdrawals-wallets"]);

  const [openTxId, setOpenTxId] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");

  const fetchWallets = useServerFn(listMyWalletsFn);
  const wallets = useQuery({
    queryKey: ["withdrawals-wallets"],
    queryFn: async () => {
      try {
        const rows = await fetchWallets({ data: {} });
        const list = Array.isArray(rows) ? rows : [];
        return list.map(
          (w) =>
            ({
              id: String(w.id),
              label: String(w.label ?? "Wallet"),
              address: String(w.address ?? ""),
            }) satisfies Wallet,
        );
      } catch (e) {
        console.warn("[withdrawals] wallets", (e as Error).message);
        return [] as Wallet[];
      }
    },
    staleTime: 10_000,
    placeholderData: (p) => p,
  });

  const listWithdrawalsFn = useServerFn(listMyWithdrawalsFn);
  const reconcileFn = useServerFn(reconcilePendingTxsFn);
  const txs = useQuery({
    queryKey: ["withdrawals"],
    queryFn: async () => {
      try {
        const rows = await listWithdrawalsFn({ data: { limit: 200 } });
        return (Array.isArray(rows) ? rows : []) as Tx[];
      } catch (e) {
        console.warn("[withdrawals] list", (e as Error).message);
        return [] as Tx[];
      }
    },
    refetchInterval: 15_000,
    staleTime: 5_000,
    placeholderData: (p) => p,
    retry: 1,
  });

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        setReconciling(true);
        const res = await reconcileFn();
        if (cancelled) return;
        if (res && ((res.confirmed ?? 0) > 0 || (res.failed ?? 0) > 0)) {
          void qc.invalidateQueries({ queryKey: ["withdrawals"] });
          void qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
          void qc.invalidateQueries({ queryKey: ["wallets"] });
        }
      } catch {
        /* non-fatal */
      } finally {
        if (!cancelled) setReconciling(false);
      }
    }
    void run();
    const hasPending = (txs.data ?? []).some((r) => r.status === "pending");
    if (!hasPending) {
      return () => {
        cancelled = true;
      };
    }
    const iv = setInterval(() => {
      if (document.visibilityState === "visible") void run();
    }, 20_000);
    return () => {
      cancelled = true;
      clearInterval(iv);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txs.data?.filter((r) => r.status === "pending").length]);

  const walletMap = useMemo(
    () => new Map((wallets.data ?? []).map((w) => [w.id, w])),
    [wallets.data],
  );
  const rows = useMemo(() => {
    const list = Array.isArray(txs.data) ? txs.data : [];
    return list.filter((r) => r && r.id);
  }, [txs.data]);

  const pending = rows.filter((r) => r.status === "pending");
  const confirmed = rows.filter((r) => r.status === "confirmed");
  const failed = rows.filter((r) => r.status === "failed");
  const totalConfirmed = confirmed.reduce((a, r) => a + Number(r.amount ?? 0), 0);

  const filtered = useMemo(() => {
    if (filter === "all") return rows;
    return rows.filter((r) => normalizeStatus(r.status) === filter);
  }, [rows, filter]);

  async function manualRefresh() {
    setReconciling(true);
    try {
      await reconcileFn();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["withdrawals"] }),
        qc.invalidateQueries({ queryKey: ["withdrawals-wallets"] }),
      ]);
      toast.success("Withdrawals refreshed");
    } catch (e) {
      toast.error((e as Error).message || "Refresh failed");
    } finally {
      setReconciling(false);
    }
  }

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      {/* Hero */}
      <section className={cn(card, "relative p-4 sm:p-6 border-primary/20 ring-1 ring-primary/10")}>
        <div className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent" />
        <div className="pointer-events-none absolute -right-12 -top-16 h-40 w-40 rounded-full bg-primary/10 blur-3xl" />

        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3 sm:gap-4 min-w-0">
            <span className="grid h-12 w-12 sm:h-14 sm:w-14 shrink-0 place-items-center rounded-2xl bg-primary/15 text-primary ring-1 ring-primary/30 shadow-sm">
              <ArrowUpFromLine className="h-6 w-6 sm:h-7 sm:w-7" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight font-display">
                  Withdrawals
                </h1>
                <span className="rounded-full bg-primary/12 text-primary ring-1 ring-primary/25 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                  Cash out
                </span>
                {pending.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-warning/15 text-warning ring-1 ring-warning/30 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                    <span className="h-1.5 w-1.5 rounded-full bg-warning animate-pulse" />
                    {pending.length} pending
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-xs sm:text-sm text-muted-foreground max-w-xl leading-relaxed">
                Paper ledger + on-chain pUSD transfers. Pending rows auto-reconcile with the chain.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              className="gap-1.5 h-10 rounded-xl"
              disabled={reconciling}
              onClick={() => void manualRefresh()}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", reconciling && "animate-spin")} />
              {reconciling ? "Syncing…" : "Refresh"}
            </Button>
            <Button size="sm" variant="outline" className="h-10 rounded-xl gap-1.5" asChild>
              <Link to="/wallets" preload="intent">
                <CustomWalletIcon className="h-3.5 w-3.5" />
                Open wallets
              </Link>
            </Button>
          </div>
        </div>

        {/* KPI strip */}
        <div className="relative mt-5 grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Kpi
            label="Pending"
            value={String(pending.length)}
            sub="awaiting chain"
            hue={pending.length > 0 ? "warning" : "slate"}
            icon={Clock}
          />
          <Kpi
            label="Confirmed"
            value={String(confirmed.length)}
            sub="settled"
            hue="success"
            icon={CheckCircle2}
          />
          <Kpi
            label="Failed"
            value={String(failed.length)}
            sub="refunded if on-chain"
            hue={failed.length > 0 ? "danger" : "slate"}
            icon={XCircle}
          />
          <Kpi
            label="Total out"
            value={`$${totalConfirmed.toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
            sub="confirmed amount"
            hue="primary"
            icon={ArrowUpFromLine}
          />
        </div>
      </section>

      {txs.isError && (
        <div className="rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3.5 text-sm text-destructive flex flex-wrap items-center gap-2">
          <span className="flex-1">Could not load withdrawals.</span>
          <button
            type="button"
            className="underline font-semibold text-xs"
            onClick={() => void txs.refetch()}
          >
            Retry
          </button>
        </div>
      )}

      {/* List card */}
      <section className={card}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border/40 px-4 sm:px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold font-display">Transactions</h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {pending.length > 0
                ? `${pending.length} pending · live updates + chain reconcile ~20s`
                : "Realtime + poll fallback · tap a row for details"}
            </p>
          </div>
          <div className="flex flex-wrap gap-1 p-1 rounded-xl border border-border/50 bg-background/40 w-fit max-w-full">
            {(
              [
                { id: "all" as const, label: "All", n: rows.length },
                { id: "pending" as const, label: "Pending", n: pending.length },
                { id: "confirmed" as const, label: "Confirmed", n: confirmed.length },
                { id: "failed" as const, label: "Failed", n: failed.length },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors font-display",
                  filter === f.id
                    ? "bg-primary/15 text-primary ring-1 ring-primary/30"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/40",
                )}
              >
                {f.label}
                <span className="font-num text-[10px] opacity-70 tabular-nums">{f.n}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="p-3 sm:p-4">
          {txs.isLoading && !txs.data ? (
            <div className="space-y-2 py-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-16 animate-pulse rounded-xl bg-muted/30" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div className="py-12 text-center space-y-3">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-muted/40 text-muted-foreground">
                <ArrowUpFromLine className="h-5 w-5" />
              </div>
              <p className="text-sm font-medium text-foreground/90">No withdrawals yet</p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                Paper: use <strong className="text-foreground">Withdraw</strong> on a paper wallet.
                Live: withdraw from a key wallet sends <strong className="text-foreground">pUSD</strong>{" "}
                on Polygon.
              </p>
              <Button size="sm" className="rounded-xl h-10" asChild>
                <Link to="/wallets" preload="intent">
                  Go to Wallets
                </Link>
              </Button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              No {filter} withdrawals.
            </div>
          ) : (
            <>
              {/* Mobile cards */}
              <div className="space-y-2 md:hidden">
                {filtered.map((r) => {
                  const w = walletMap.get(r.wallet_id);
                  const st = normalizeStatus(r.status);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setOpenTxId(r.id)}
                      className="w-full text-left rounded-xl border border-border/50 bg-background/35 p-3.5 space-y-2.5 hover:border-primary/30 hover:bg-background/50 transition-colors"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <StatusBadge status={st} />
                        <span className="text-[10px] text-muted-foreground font-num tabular-nums shrink-0">
                          {r.created_at
                            ? new Date(r.created_at).toLocaleString(undefined, {
                                month: "short",
                                day: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              })
                            : "—"}
                        </span>
                      </div>
                      <div className="flex items-end justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold truncate">
                            {w?.label ?? "Wallet"}
                          </div>
                          <div className="text-[11px] font-mono text-muted-foreground">
                            → {short(r.to_address)}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-base font-semibold font-num tabular-nums text-destructive">
                            −
                            {Number(r.amount ?? 0).toLocaleString(undefined, {
                              maximumFractionDigits: 4,
                            })}
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {r.token || "pUSD"}
                          </div>
                        </div>
                      </div>
                      <div className="text-[10px] text-muted-foreground font-mono">
                        {r.tx_hash ? short(r.tx_hash) : st === "confirmed" ? "ledger" : "awaiting hash"}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Desktop table */}
              <div
                className="hidden md:block mobile-table-scroll overflow-x-auto max-w-full"
                data-mobile-scroll="true"
              >
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-widest text-muted-foreground border-b border-border/60">
                      <th className="text-left font-semibold py-2.5 pr-3 font-display">Status</th>
                      <th className="text-left font-semibold py-2.5 pr-3 font-display">When</th>
                      <th className="text-left font-semibold py-2.5 pr-3 font-display">Wallet</th>
                      <th className="text-left font-semibold py-2.5 pr-3 font-display">To</th>
                      <th className="text-right font-semibold py-2.5 pr-3 font-display">Amount</th>
                      <th className="text-left font-semibold py-2.5 font-display">Tx</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((r) => {
                      const w = walletMap.get(r.wallet_id);
                      return (
                        <tr
                          key={r.id}
                          onClick={() => setOpenTxId(r.id)}
                          className="border-b border-border/30 hover:bg-accent/30 cursor-pointer transition-colors"
                        >
                          <td className="py-3 pr-3">
                            <StatusBadge status={normalizeStatus(r.status)} />
                          </td>
                          <td className="py-3 pr-3 text-muted-foreground whitespace-nowrap text-xs font-num">
                            {r.created_at ? new Date(r.created_at).toLocaleString() : "—"}
                          </td>
                          <td className="py-3 pr-3">
                            <div className="font-medium">{w?.label ?? "—"}</div>
                            <div className="text-[11px] text-muted-foreground font-mono">
                              {short(w?.address)}
                            </div>
                          </td>
                          <td className="py-3 pr-3 font-mono text-[12px]">{short(r.to_address)}</td>
                          <td className="py-3 pr-3 text-right tabular-nums font-semibold font-num">
                            −
                            {Number(r.amount ?? 0).toLocaleString(undefined, {
                              maximumFractionDigits: 6,
                            })}{" "}
                            <span className="text-muted-foreground text-xs font-normal">
                              {r.token || "pUSD"}
                            </span>
                          </td>
                          <td className="py-3">
                            {r.tx_hash && r.chain ? (
                              <a
                                href={explorerTx(r.chain, r.tx_hash)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 text-primary hover:underline font-mono text-[12px]"
                              >
                                {short(r.tx_hash)} <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <span className="text-muted-foreground text-xs">
                                {r.status === "confirmed" ? "ledger" : "awaiting hash"}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </section>

      <TxDetailsDrawer txId={openTxId} onClose={() => setOpenTxId(null)} />
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  hue = "primary",
  icon: Icon,
}: {
  label: string;
  value: string;
  sub: string;
  hue?: "primary" | "success" | "warning" | "danger" | "slate";
  icon: React.ComponentType<{ className?: string }>;
}) {
  const box = {
    primary: "border-primary/25 bg-primary/5",
    success: "border-success/25 bg-success/5",
    warning: "border-warning/25 bg-warning/5",
    danger: "border-destructive/30 bg-destructive/5",
    slate: "border-border/50 bg-muted/20",
  };
  const val = {
    primary: "text-primary",
    success: "text-success",
    warning: "text-warning",
    danger: "text-destructive",
    slate: "text-foreground",
  };
  const ic = {
    primary: "text-primary",
    success: "text-success",
    warning: "text-warning",
    danger: "text-destructive",
    slate: "text-muted-foreground",
  };
  return (
    <div className={cn("rounded-xl border px-3 py-2.5 min-w-0", box[hue])}>
      <div className="flex items-center justify-between gap-1">
        <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
          {label}
        </div>
        <Icon className={cn("h-3.5 w-3.5 shrink-0 opacity-70", ic[hue])} />
      </div>
      <div className={cn("mt-0.5 text-lg font-semibold font-num tabular-nums truncate", val[hue])}>
        {value}
      </div>
      <div className="text-[10px] text-muted-foreground truncate">{sub}</div>
    </div>
  );
}

function normalizeStatus(s: string | null | undefined): Status {
  if (s === "pending" || s === "confirmed" || s === "failed") return s;
  return "pending";
}

function TxDetailsDrawer({ txId, onClose }: { txId: string | null; onClose: () => void }) {
  const fetchDetails = useServerFn(getTxDetails);
  const q = useQuery({
    queryKey: ["tx-details", txId],
    queryFn: async () => {
      return await fetchDetails({ data: { tx_id: txId! } });
    },
    enabled: !!txId,
    retry: 1,
    refetchInterval: (query) => {
      const d = query.state.data as
        | { onchain: { status: string } | null; tx?: { status?: string } }
        | undefined;
      if (d?.tx?.status === "pending") return 5_000;
      return d?.onchain?.status === "pending" ? 5_000 : false;
    },
  });

  const tx = q.data?.tx;
  const onchain = q.data?.onchain;
  const status = normalizeStatus(tx?.status);

  function copy(value: string, label: string) {
    void navigator.clipboard.writeText(value).then(() => toast.success(`${label} copied`));
  }

  return (
    <Sheet open={!!txId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2 font-display">
            Withdrawal details
            {tx && <StatusBadge status={status} />}
          </SheetTitle>
          <SheetDescription>
            On-chain breakdown when a hash exists — refreshes live while pending.
          </SheetDescription>
        </SheetHeader>

        {q.isError ? (
          <div className="py-12 text-center text-sm text-destructive">
            {(q.error as Error)?.message ?? "Failed to load details"}
          </div>
        ) : !tx ? (
          <div className="py-12 text-center text-sm text-muted-foreground">Loading…</div>
        ) : (
          <div className="mt-6 space-y-4">
            <div className="rounded-xl border border-border/50 bg-muted/20 p-4">
              <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground font-display mb-1">
                Amount
              </div>
              <span className="text-2xl font-bold tabular-nums font-num text-destructive">
                −{Number(tx.amount).toLocaleString(undefined, { maximumFractionDigits: 6 })}{" "}
                <span className="text-muted-foreground text-sm font-normal">{tx.token}</span>
              </span>
            </div>

            <Field label="Submitted">
              {tx.created_at ? new Date(tx.created_at).toLocaleString() : "—"}
            </Field>

            {onchain?.status === "reverted" && onchain.reason && (
              <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3">
                <div className="text-[10px] font-bold uppercase tracking-widest text-destructive mb-1 font-display">
                  Revert reason
                </div>
                <div className="text-sm text-destructive">{onchain.reason}</div>
              </div>
            )}
            {status === "failed" && !onchain?.reason && (
              <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                Transaction failed. Balance was refunded automatically when on-chain.
              </div>
            )}
            {status === "confirmed" && !tx.tx_hash && (
              <div className="rounded-xl border border-success/30 bg-success/10 p-3 text-sm text-success">
                Paper / ledger withdraw — confirmed in app balance (no chain hash).
              </div>
            )}

            <Field label="From">
              <AddressLine
                value={onchain?.from ?? null}
                chain={tx.chain}
                onCopy={(v) => copy(v, "Address")}
              />
            </Field>
            <Field label="To">
              <AddressLine
                value={onchain?.to ?? tx.to_address ?? null}
                chain={tx.chain}
                onCopy={(v) => copy(v, "Address")}
              />
            </Field>

            <div className="grid grid-cols-2 gap-2">
              <MiniStat
                label="Gas used"
                value={onchain?.gasUsed ? Number(onchain.gasUsed).toLocaleString() : "—"}
              />
              <MiniStat
                label="Gas price"
                value={onchain?.gasPriceGwei ? `${onchain.gasPriceGwei} gwei` : "—"}
              />
              <MiniStat
                label="Network fee"
                value={onchain?.feeMatic ? `${onchain.feeMatic} MATIC` : "—"}
              />
              <MiniStat
                label="Block"
                value={onchain?.blockNumber ? `#${onchain.blockNumber.toLocaleString()}` : "—"}
              />
            </div>

            <Field label="Transaction hash">
              {tx.tx_hash && tx.chain ? (
                <div className="flex items-start gap-2">
                  <a
                    href={explorerTx(tx.chain, tx.tx_hash)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-[11px] text-primary hover:underline break-all min-w-0"
                  >
                    {tx.tx_hash}
                  </a>
                  <button
                    type="button"
                    onClick={() => copy(tx.tx_hash!, "Tx hash")}
                    className="shrink-0 grid h-8 w-8 place-items-center rounded-lg border border-border/50 hover:bg-accent/40 text-muted-foreground"
                    title="Copy"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <span className="text-muted-foreground text-sm">
                  {status === "confirmed" ? "Ledger only (paper)" : "awaiting hash"}
                </span>
              )}
            </Field>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border/50 bg-background/40 p-2.5">
      <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div className="mt-1 font-mono text-xs tabular-nums">{value}</div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground mb-1.5 font-display">
        {label}
      </div>
      <div>{children}</div>
    </div>
  );
}

function AddressLine({
  value,
  chain,
  onCopy,
}: {
  value: string | null;
  chain: string | null;
  onCopy: (v: string) => void;
}) {
  if (!value) return <span className="text-muted-foreground text-sm">—</span>;
  return (
    <div className="flex items-start gap-2">
      <span className="font-mono text-[11px] break-all min-w-0">{value}</span>
      <button
        type="button"
        onClick={() => onCopy(value)}
        className="shrink-0 grid h-8 w-8 place-items-center rounded-lg border border-border/50 hover:bg-accent/40 text-muted-foreground"
        title="Copy"
      >
        <Copy className="h-3.5 w-3.5" />
      </button>
      {chain && (
        <a
          href={explorerAddress(chain, value)}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 grid h-8 w-8 place-items-center rounded-lg border border-border/50 hover:bg-accent/40 text-muted-foreground"
          title="View on explorer"
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: Status }) {
  const map = {
    pending: {
      Icon: Clock,
      label: "Pending",
      cls: "text-warning bg-warning/10 border-warning/30",
    },
    confirmed: {
      Icon: CheckCircle2,
      label: "Confirmed",
      cls: "text-success bg-success/10 border-success/30",
    },
    failed: {
      Icon: XCircle,
      label: "Failed",
      cls: "text-destructive bg-destructive/10 border-destructive/30",
    },
  } as const;
  const cfg = map[status] ?? map.pending;
  const { Icon, label, cls } = cfg;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold",
        cls,
      )}
    >
      {status === "pending" && (
        <span className="relative flex h-2 w-2">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-warning opacity-75" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-warning" />
        </span>
      )}
      {status !== "pending" && <Icon className="h-3 w-3" />}
      {label}
    </span>
  );
}

function short(s?: string | null) {
  if (!s) return "—";
  return s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s;
}
