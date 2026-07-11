import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check, Loader2, Rocket } from "lucide-react";
import { toast } from "sonner";
import { PanelCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { startLiveTradingEngines, startPaperTradingEngines } from "@/lib/live-trading.functions";
import { cn } from "@/lib/utils";

type Wallet = {
  id: string;
  label: string;
  paper_mode: boolean;
  balance_usdc: number | null;
  strategy_settings:
    | {
        engine_running: boolean | null;
        mode: string | null;
        daily_loss_limit: number | null;
        exposure_limit: number | null;
      }
    | {
        engine_running: boolean | null;
        mode: string | null;
        daily_loss_limit: number | null;
        exposure_limit: number | null;
      }[]
    | null;
};

// Defaults for upsert when a settings row is missing — engine stays OFF until Start.
const PAPER_DEFAULTS = {
  mode: "delta_neutral" as const,
  engine_running: false,
  exposure_limit: 5000,
  daily_loss_limit: 500,
  order_cap: 200,
  extreme_odds_override: true,
};

const LIVE_DEFAULTS = {
  mode: "delta_neutral" as const,
  engine_running: false,
  exposure_limit: 500,
  daily_loss_limit: 50,
  order_cap: 50,
  extreme_odds_override: true,
};

function settingsRow(wallet: Wallet | undefined) {
  if (!wallet) return undefined;
  const raw = wallet.strategy_settings;
  return Array.isArray(raw) ? raw[0] : raw ?? undefined;
}

export function BotPreflightCard({
  walletId,
  mode = "paper",
}: {
  walletId: string | null;
  mode?: "paper" | "live";
}) {
  const qc = useQueryClient();
  const isPaper = mode === "paper";

  const q = useQuery({
    queryKey: ["bot-preflight", mode],
    queryFn: async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return [] as Wallet[];
      const { data } = await supabase
        .from("wallets")
        .select(
          "id,label,paper_mode,balance_usdc,strategy_settings(engine_running,mode,daily_loss_limit,exposure_limit)",
        )
        .eq("user_id", auth.user.id)
        .eq("paper_mode", isPaper)
        .eq("status", "active");
      return (data ?? []) as unknown as Wallet[];
    },
    refetchInterval: 8000,
  });

  const wallets = q.data ?? [];
  const wallet = wallets.find((w) => w.id === walletId) ?? wallets[0];

  const startLive = useServerFn(startLiveTradingEngines);
  const startPaper = useServerFn(startPaperTradingEngines);
  const start = useMutation({
    mutationFn: async () => {
      if (wallets.length === 0) {
        throw new Error(
          isPaper
            ? "No paper wallets — open Wallets or refresh"
            : "No live wallets — import or generate on Wallets first",
        );
      }
      // Server-side start (service role) so engine_running always lands
      if (!isPaper) {
        const r = await startLive({ data: {} });
        return r.started;
      }
      const r = await startPaper({ data: {} });
      return r.started;
    },
    onMutate: async () => {
      if (isPaper) {
        await qc.cancelQueries({ queryKey: ["paper-autopilot-status"] });
        qc.setQueryData(["paper-autopilot-status"], {
          active: true,
          walletCount: wallets.length,
        });
      }
    },
    onSuccess: (n) => {
      toast.success(
        isPaper ? `Paper bot started (${n})` : `Live bot started (${n})`,
      );
      void qc.invalidateQueries({
        predicate: (q) => {
          const k = q.queryKey[0];
          return (
            k === "bot-preflight" ||
            k === "bot-status" ||
            k === "paper-autopilot-status" ||
            k === "live-autopilot-status" ||
            k === "live-trading-readiness" ||
            k === "wallets"
          );
        },
      });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (q.isLoading) {
    return (
      <PanelCard title={isPaper ? "Paper bot" : "Live bot"} subtitle="Loading…">
        <div className="flex items-center gap-2 text-sm text-muted-foreground p-3">
          <Loader2 className="h-4 w-4 animate-spin" /> Checking wallets…
        </div>
      </PanelCard>
    );
  }

  if (!wallet) {
    return (
      <PanelCard
        title={isPaper ? "Paper bot" : "Live bot"}
        subtitle={isPaper ? "No paper wallets" : "No live wallets"}
      >
        <div className="flex items-center justify-between gap-3 rounded-lg border border-dashed border-border p-4">
          <span className="text-sm text-muted-foreground">
            {isPaper
              ? "Wallets are created automatically — refresh or open Wallets."
              : "Import or generate a live wallet first."}
          </span>
          <Link to="/wallets" className="text-xs font-semibold uppercase tracking-wider text-primary hover:underline">
            Wallets →
          </Link>
        </div>
      </PanelCard>
    );
  }

  const s = settingsRow(wallet);
  const balance = Number(wallet.balance_usdc ?? 0);
  const running = wallets.some((w) => !!settingsRow(w)?.engine_running);
  const modeLabel = s?.mode ? humanMode(s.mode) : "Delta Neutral";

  // Live: allow Start even with $0 app ledger — real gate is CLOB pUSD on tick.
  let fundLabel = "Funded";
  let fundValue = "$0.00 sim pUSD";
  let fundDone = true;
  if (isPaper) {
    fundLabel = "Paper balance";
    fundValue = balance > 0 ? `$${balance.toFixed(2)} sim pUSD` : "$0.00 sim pUSD";
    fundDone = balance > 0;
  } else {
    fundLabel = "Live wallet";
    fundValue =
      balance > 0
        ? `Ledger $${balance.toFixed(2)} · CLOB checked on tick`
        : "Ledger $0 · fund CLOB pUSD on Polymarket";
    fundDone = wallets.length > 0;
  }

  const limitsValue =
    s?.exposure_limit && s?.daily_loss_limit
      ? `Cap $${Number(s.exposure_limit).toLocaleString()} · Stop $${Number(s.daily_loss_limit).toLocaleString()}`
      : "Safe defaults apply";

  const steps = [
    {
      key: "fund",
      label: fundLabel,
      value: fundValue,
      done: fundDone,
      to: "/wallets" as const,
      cta: "Wallets",
    },
    {
      key: "mode",
      label: "Strategy",
      value: modeLabel,
      done: true,
      to: "/strategy" as const,
      cta: "Edit",
    },
    {
      key: "limits",
      label: "Risk limits",
      value: limitsValue,
      done: true,
      to: "/strategy" as const,
      cta: "Edit",
    },
  ];

  if (running) return null;

  return (
    <PanelCard
      title={isPaper ? "Start paper bot" : "Start live bot"}
      subtitle={isPaper ? undefined : "Real pUSD · CLOB"}
      right={
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {wallets.length}w
        </span>
      }
    >
      <div className="space-y-2">
        {steps.map((st, i) => (
          <div
            key={st.key}
            className={cn(
              "flex items-center gap-3 rounded-lg border p-3 transition-colors",
              st.done ? "border-success/30 bg-success/5" : "border-border bg-card",
            )}
          >
            <span
              className={cn(
                "grid h-7 w-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold",
                st.done ? "bg-success/20 text-success" : "bg-muted text-muted-foreground",
              )}
            >
              {st.done ? <Check className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{st.label}</div>
              <div className="text-[11px] text-muted-foreground font-num">{st.value}</div>
            </div>
            <Link
              to={st.to}
              className="text-[11px] font-semibold uppercase tracking-wider text-primary hover:underline shrink-0"
            >
              {st.cta} →
            </Link>
          </div>
        ))}

        <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-primary/40 bg-primary/5 p-4 shadow-[0_0_24px_-8px_var(--primary)]">
          <div className="flex items-center gap-3 min-w-0">
            <Rocket className="h-5 w-5 text-primary shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold">Ready to start</div>
              <div className="text-[11px] text-muted-foreground truncate">
                <span className="font-num">
                  {wallets.map((w) => w.label).join(", ")}
                </span>
              </div>
            </div>
          </div>
          <Button size="sm" disabled={start.isPending} onClick={() => start.mutate()} className="shrink-0">
            {start.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Rocket className="h-4 w-4 mr-2" />
            )}
            Start
          </Button>
        </div>
      </div>
    </PanelCard>
  );
}

function humanMode(mode: string) {
  if (mode === "delta_neutral") return "Delta Neutral 50/50";
  if (mode === "directional") return "Directional 100/0";
  return mode;
}
