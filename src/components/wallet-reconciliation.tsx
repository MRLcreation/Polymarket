// Per-wallet reconciliation — dense pro desk layout (paper & live).
// Seed → cash + positions → equity; totals match Portfolio Summary.
// Desktop: aligned table (one header row, right-aligned tabular numbers).
// Mobile: stacked wallet cards.
import { Scale } from "lucide-react";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import { usePortfolio, fmtUsd, fmtSignedUsd, fmtPct } from "@/hooks/use-portfolio";
import { cn } from "@/lib/utils";

// Shared column template so header, rows and totals line up perfectly.
const COLS =
  "sm:grid sm:grid-cols-[minmax(0,1.9fr)_repeat(5,minmax(0,0.95fr))_minmax(0,1.1fr)] sm:items-center sm:gap-x-3";

export function WalletReconciliation({ mode }: { mode: "paper" | "live" }) {
  const p = usePortfolio(mode, { realtime: false });
  const isPaper = mode === "paper";
  const dash = "—";

  return (
    <section className="relative isolate z-0 overflow-hidden rounded-2xl border border-border/55 bg-card/90 shadow-sm">
      <div className="relative p-3 sm:p-4 space-y-3">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg ring-1 bg-muted/50 text-muted-foreground ring-border/40">
              <Scale className="h-3.5 w-3.5" />
            </span>
            <h2 className="text-sm font-semibold tracking-tight font-display">Wallets</h2>
          </div>
          <span className="text-[10px] text-muted-foreground font-num">
            {p.wallets.length}
          </span>
        </header>

        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
          <MiniKpi label="Equity" value={fmtUsd(p.equity)} accent="primary" />
          <MiniKpi label={isPaper ? "Cash" : "pUSD"} value={fmtUsd(p.cash)} />
          <MiniKpi label="Mark" value={fmtUsd(p.marketValue)} />
          <MiniKpi
            label="Unrealized"
            value={fmtSignedUsd(p.unrealized)}
            accent={p.unrealized >= 0 ? "success" : "danger"}
          />
          <MiniKpi
            label="Realized"
            value={isPaper ? fmtSignedUsd(p.realized.lifetime) : dash}
            accent={isPaper ? (p.realized.lifetime >= 0 ? "success" : "danger") : undefined}
          />
          <MiniKpi
            label="ROI"
            value={p.startingBalance > 0 ? fmtPct(p.roi) : dash}
            accent={p.startingBalance > 0 ? (p.roi >= 0 ? "success" : "danger") : undefined}
          />
        </div>

        {p.wallets.length === 0 ? (
          <div className="flex h-16 items-center justify-center rounded-xl border border-dashed border-border/60 bg-background/20 text-xs text-muted-foreground">
            No {isPaper ? "paper" : "live"} wallets yet
          </div>
        ) : (
          <div className="rounded-xl border border-border/50 bg-background/25 overflow-hidden">
            {/* Column headers — desktop only */}
            <div
              className={cn("hidden px-3 py-1.5 border-b border-border/40 bg-background/40", COLS)}
            >
              <HeadCell left>Wallet</HeadCell>
              <HeadCell>Seed</HeadCell>
              <HeadCell>Cash</HeadCell>
              <HeadCell>Mark</HeadCell>
              <HeadCell>Realized</HeadCell>
              <HeadCell>Unrealized</HeadCell>
              <HeadCell>Equity · ROI</HeadCell>
            </div>

            <div className="divide-y divide-border/40">
              {p.wallets.map((w) => (
                <WalletRow
                  key={w.id}
                  label={w.label}
                  role={w.role}
                  starting={w.startingBalance}
                  cash={w.cash}
                  marketValue={w.marketValue}
                  positionsCost={w.positionsCost}
                  realized={w.realizedLifetime}
                  unrealized={w.unrealized}
                  equity={w.equity}
                  roi={w.roi}
                  isPaper={isPaper}
                />
              ))}
            </div>

            {/* Totals row — same columns as the table */}
            <div
              className={cn(
                "px-3 py-2.5 border-t",
                isPaper
                  ? "border-primary/30 bg-primary/[0.07]"
                  : "border-warning/30 bg-warning/[0.07]",
                COLS,
              )}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-foreground font-display">
                  Totals
                </span>
                <span className="text-[10px] text-muted-foreground">
                  · {p.wallets.length} wallet{p.wallets.length === 1 ? "" : "s"}
                </span>
              </div>
              <NumCell value={fmtUsd(p.startingBalance)} muted strong />
              <NumCell value={fmtUsd(p.cash)} strong />
              <NumCell value={fmtUsd(p.marketValue)} strong />
              <NumCell
                value={isPaper ? fmtSignedUsd(p.realized.lifetime) : dash}
                cls={isPaper ? signCls(p.realized.lifetime) : "text-muted-foreground"}
                strong
              />
              <NumCell value={fmtSignedUsd(p.unrealized)} cls={signCls(p.unrealized)} strong />
              <div className="mt-1 sm:mt-0 flex items-baseline justify-between sm:block sm:text-right">
                <span className="text-sm font-num text-foreground">{fmtUsd(p.equity)}</span>
                <span
                  className={cn(
                    "sm:block text-[10px] font-num leading-tight",
                    p.startingBalance > 0 ? signCls(p.roi) : "text-muted-foreground",
                  )}
                >
                  {p.startingBalance > 0 ? `${fmtPct(p.roi)} ROI` : dash}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function WalletRow({
  label,
  role,
  starting,
  cash,
  marketValue,
  positionsCost,
  realized,
  unrealized,
  equity,
  roi,
  isPaper,
}: {
  label: string;
  role?: string | null;
  starting: number;
  cash: number;
  marketValue: number;
  positionsCost: number;
  realized: number;
  unrealized: number;
  equity: number;
  roi: number;
  isPaper: boolean;
}) {
  const dash = "—";
  const markTitle = positionsCost > 0 ? `Position cost ${fmtUsd(positionsCost)}` : undefined;

  return (
    <div className={cn("px-3 py-2.5 hover:bg-background/40 transition-colors", COLS)}>
      {/* Name + role */}
      <div className="flex items-center justify-between gap-2 sm:justify-start min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <CustomWalletIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-foreground leading-tight truncate">
              {label}
            </div>
            {role && (
              <div className="text-[9px] uppercase tracking-wider text-muted-foreground font-display leading-tight truncate">
                {role}
              </div>
            )}
          </div>
        </div>
        {/* Equity — mobile only (top right) */}
        <div className="text-right shrink-0 sm:hidden">
          <div className="text-sm font-num leading-none">{fmtUsd(equity)}</div>
          <div
            className={cn(
              "mt-0.5 text-[10px] font-num",
              starting > 0 ? signCls(roi) : "text-muted-foreground",
            )}
          >
            {starting > 0 ? fmtPct(roi) : dash}
          </div>
        </div>
      </div>

      {/* Numbers — desktop columns */}
      <NumCell value={fmtUsd(starting)} muted mobileLabel="Seed" />
      <NumCell value={fmtUsd(cash)} mobileLabel="Cash" />
      <NumCell value={fmtUsd(marketValue)} title={markTitle} mobileLabel="Mark" />
      <NumCell
        value={isPaper ? fmtSignedUsd(realized) : dash}
        cls={isPaper ? signCls(realized) : "text-muted-foreground"}
        mobileLabel="Realized"
      />
      <NumCell
        value={fmtSignedUsd(unrealized)}
        cls={signCls(unrealized)}
        mobileLabel="Unrealized"
      />

      {/* Equity — desktop column (right) */}
      <div className="hidden sm:block text-right">
        <div className="text-[13px] font-num leading-tight text-foreground">{fmtUsd(equity)}</div>
        <div
          className={cn(
            "text-[10px] font-num leading-tight",
            starting > 0 ? signCls(roi) : "text-muted-foreground",
          )}
        >
          {starting > 0 ? fmtPct(roi) : dash}
        </div>
      </div>
    </div>
  );
}

function HeadCell({ children, left }: { children: React.ReactNode; left?: boolean }) {
  return (
    <div
      className={cn(
        "text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display",
        left ? "text-left" : "text-right",
      )}
    >
      {children}
    </div>
  );
}

/**
 * One numeric cell. Desktop: right-aligned value in its grid column.
 * Mobile: rendered as a label/value pair inside a 3-up grid handled by the
 * parent flow (cells wrap naturally since the row is a block on mobile).
 */
function NumCell({
  value,
  cls,
  muted,
  strong,
  title,
  mobileLabel,
}: {
  value: string;
  cls?: string;
  muted?: boolean;
  strong?: boolean;
  title?: string;
  mobileLabel?: string;
}) {
  return (
    <div
      title={title}
      className={cn(
        "sm:text-right",
        mobileLabel ? "mt-1.5 inline-block w-1/3 sm:mt-0 sm:inline sm:w-auto" : "hidden sm:block",
      )}
    >
      {mobileLabel && (
        <div className="sm:hidden text-[8px] uppercase tracking-wider text-muted-foreground font-display">
          {mobileLabel}
        </div>
      )}
      <span
        className={cn(
          "font-num leading-tight",
          strong ? "text-xs" : "text-[11px]",
          cls ?? (muted ? "text-muted-foreground" : "text-foreground"),
        )}
      >
        {value}
      </span>
    </div>
  );
}

function MiniKpi({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: "primary" | "warning" | "success" | "danger";
}) {
  return (
    <div className="rounded-lg border border-border/40 bg-background/30 px-1.5 py-1.5 sm:px-2 text-center">
      <div className="text-[8px] sm:text-[9px] font-semibold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div
        className={cn(
          "mt-0.5 text-[11px] sm:text-[13px] font-num leading-tight truncate",
          accent === "primary" && "text-primary",
          accent === "warning" && "text-warning",
          accent === "success" && "text-success",
          accent === "danger" && "text-destructive",
          !accent && "text-foreground",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function signCls(n: number) {
  return n > 0 ? "text-success" : n < 0 ? "text-destructive" : "text-muted-foreground";
}
