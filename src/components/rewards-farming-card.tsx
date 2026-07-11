import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Gift, ArrowUpRight, Sparkles, Wallet } from "lucide-react";
import { getModeRewardsSummary } from "@/lib/reward-engine.functions";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { useTradingMode } from "@/hooks/use-trading-mode";
import { cn } from "@/lib/utils";
import { fmtUsd } from "@/hooks/use-portfolio";

/**
 * Farming visibility — identical shape for Paper and Live.
 * Shows ledger rewards bucket + window earnings + per-wallet breakdown.
 */
export function RewardsFarmingCard() {
  const { mode, isPaper } = useTradingMode();
  const fetchSummary = useServerFn(getModeRewardsSummary);

  const q = useQuery({
    queryKey: ["rewards-farming-summary", mode],
    queryFn: () =>
      fetchSummary({
        data: { paper_mode: isPaper, hours: 24 },
      }),
    refetchInterval: 15_000,
    staleTime: 5_000,
    placeholderData: (p) => p,
  });

  useRealtimeInvalidate("rewards", ["rewards-farming-summary", mode]);
  useRealtimeInvalidate("wallets", ["rewards-farming-summary", mode]);

  const s = q.data;
  const ledger = Number(s?.ledgerRewards ?? 0);
  const earned = Number(s?.earnedWindow ?? 0);
  const ticks = Number(s?.ticks ?? 0);
  const byWallet = s?.byWallet ?? [];

  return (
    <section
      className={cn(
        "relative overflow-hidden rounded-2xl border shadow-sm",
        isPaper
          ? "border-primary/30 bg-gradient-to-br from-primary/[0.10] via-card/90 to-card/80 ring-1 ring-primary/15"
          : "border-success/35 bg-gradient-to-br from-success/[0.10] via-card/90 to-card/80 ring-1 ring-success/20",
      )}
    >
      <div
        className={cn(
          "pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent to-transparent",
          isPaper ? "via-primary/60" : "via-success/70",
        )}
      />
      <div
        className={cn(
          "pointer-events-none absolute -right-10 -top-12 h-32 w-32 rounded-full blur-3xl opacity-40",
          isPaper ? "bg-primary/30" : "bg-success/25",
        )}
      />

      <div className="relative p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <span
              className={cn(
                "grid h-11 w-11 shrink-0 place-items-center rounded-xl ring-1 shadow-sm",
                isPaper
                  ? "bg-primary/15 text-primary ring-primary/30"
                  : "bg-success/15 text-success ring-success/35",
              )}
            >
              <Gift className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="text-sm sm:text-base font-semibold font-display tracking-tight">
                  Reward farming
                </h2>
                <span className="rounded-full bg-muted/60 text-muted-foreground ring-1 ring-border/50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider">
                  Estimated credit
                </span>
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ring-1",
                    isPaper
                      ? "bg-primary/12 text-primary ring-primary/25"
                      : "bg-success/12 text-success ring-success/30",
                  )}
                >
                  {isPaper ? "Paper" : "Live"}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground leading-snug max-w-lg">
                {isPaper
                  ? "Estimated LP farming credit (not Polymarket cash). Capped ~$50/wallet/day. Same ledger shape as live. Claim moves credit into paper cash."
                  : "Estimated farming credit while live engines quote (venue payout is separate). Same ledger as paper. Fund pUSD on CLOB funder for real orders."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Link
              to="/rewards"
              preload="intent"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-border/50 bg-background/40 px-2.5 text-[11px] font-semibold hover:bg-accent/40"
            >
              Full audit <ArrowUpRight className="h-3 w-3" />
            </Link>
            <Link
              to="/reward-engine"
              preload="intent"
              className={cn(
                "inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold ring-1",
                isPaper
                  ? "bg-primary/15 text-primary ring-primary/30"
                  : "bg-success/15 text-success ring-success/30",
              )}
            >
              Engine <Sparkles className="h-3 w-3" />
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Kpi
            label="Est. rewards ledger"
            value={fmtUsd(ledger)}
            sub="claimable credit"
            accent={isPaper ? "primary" : "success"}
          />
          <Kpi
            label="Est. earned 24h"
            value={fmtUsd(earned)}
            sub={`${ticks} ticks · capped`}
            accent="success"
          />
          <Kpi
            label="Unclaimed 24h"
            value={fmtUsd(Number(s?.unclaimedWindow ?? 0))}
            sub="not yet claimed"
          />
          <Kpi
            label="Wallets"
            value={String(s?.walletCount ?? 0)}
            sub={isPaper ? "paper farming" : "live farming"}
          />
        </div>

        {byWallet.length > 0 && (
          <div className="rounded-xl border border-border/40 bg-background/30 divide-y divide-border/30 overflow-hidden">
            {byWallet.map((w) => (
              <div
                key={w.id}
                className="flex items-center gap-2 px-3 py-2 text-[11px] sm:text-xs"
              >
                <Wallet className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="font-medium truncate flex-1 min-w-0">{w.label}</span>
                <span className="text-muted-foreground font-num tabular-nums shrink-0">
                  {w.ticks} ticks
                </span>
                <span className="font-num tabular-nums text-success font-semibold shrink-0 w-[4.5rem] text-right">
                  {fmtUsd(w.earned)}
                </span>
                <span className="font-num tabular-nums text-foreground/90 shrink-0 w-[4.5rem] text-right">
                  {fmtUsd(w.ledger)}
                </span>
              </div>
            ))}
            <div className="flex items-center justify-end gap-2 px-3 py-1.5 text-[9px] uppercase tracking-wider text-muted-foreground font-display">
              <span className="w-[4.5rem] text-right">24h earned</span>
              <span className="w-[4.5rem] text-right">Ledger</span>
            </div>
          </div>
        )}

        {ticks === 0 && !q.isLoading && (
          <p className="text-[11px] text-muted-foreground text-center py-2">
            No farming ticks yet in {isPaper ? "Paper" : "Live"}. Start the bot on reward markets —
            earnings appear here and on each wallet card.
          </p>
        )}
      </div>
    </section>
  );
}

function Kpi({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub: string;
  accent?: "primary" | "success";
}) {
  return (
    <div
      className={cn(
        "rounded-xl border px-3 py-2.5 min-w-0",
        accent === "primary" && "border-primary/25 bg-primary/5",
        accent === "success" && "border-success/25 bg-success/5",
        !accent && "border-border/50 bg-background/40",
      )}
    >
      <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div
        className={cn(
          "mt-1 text-lg font-semibold font-num tabular-nums tracking-tight truncate",
          accent === "primary" && "text-primary",
          accent === "success" && "text-success",
        )}
      >
        {value}
      </div>
      <div className="text-[10px] text-muted-foreground mt-0.5 truncate">{sub}</div>
    </div>
  );
}
