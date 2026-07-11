import { createFileRoute } from "@tanstack/react-router";
import { CheckCircle2, Circle, Clock } from "lucide-react";
import { PanelCard } from "@/components/stat-card";
import { PageHeader } from "@/components/page-chrome";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/roadmap")({
  head: () => ({ meta: [{ title: "Roadmap — Polymarket Liquidity Suite" }] }),
  component: RoadmapPage,
});

type Day = { d: string; date: string; task: string; mod: string; state: "done" | "active" | "todo" };

const week1: Day[] = [
  { d: "1", date: "13 Jun", task: "Repo init, monorepo, Docker/Compose, env config", mod: "M0", state: "done" },
  { d: "2", date: "14 Jun", task: "CI/CD pipeline: GitHub Actions, lint, test runner", mod: "M0", state: "done" },
  { d: "3", date: "15 Jun", task: "L1 wallet signature auth (EIP-712)", mod: "M1a", state: "done" },
  { d: "4", date: "16 Jun", task: "L2 API key auth, REST client, market metadata", mod: "M1a", state: "done" },
  { d: "5", date: "17 Jun", task: "WebSocket connection manager, subscribe, backoff", mod: "M1b", state: "done" },
  { d: "6", date: "18 Jun", task: "Order book, mid-price, spread, reward params", mod: "M1c", state: "done" },
  { d: "7", date: "19 Jun", task: "Integration tests: WS vs REST snapshot, review", mod: "M1b/c", state: "done" },
];

const week2: Day[] = [
  { d: "8", date: "20 Jun", task: "Delta-Neutral: 50/50 allocation, YES/NO orders", mod: "M2a", state: "done" },
  { d: "9", date: "21 Jun", task: "Directional: 100/0 allocation, λ_dir multiplier", mod: "M2b", state: "done" },
  { d: "10", date: "22 Jun", task: "Mode state machine, binary toggle, enforcement", mod: "M2c", state: "done" },
  { d: "11", date: "23 Jun", task: "Order Manager: post-only, cancel-replace, fills", mod: "M3", state: "done" },
  { d: "12", date: "24 Jun", task: "Reward pipeline S/Q/M/I/λ/R + Extreme Odds", mod: "M4a/b", state: "done" },
  { d: "13", date: "25 Jun", task: "Risk engine: loss cap, exposure, order cap, halt", mod: "M5", state: "done" },
  { d: "14", date: "26 Jun", task: "Wallet Manager: HD gen, AES-256, scoped L2 key", mod: "M10", state: "done" },
  { d: "15", date: "27 Jun", task: "Identity Layer: VPS, proxy, RPC, behavioural PRNG", mod: "M11", state: "done" },
];

const week3: Day[] = [
  { d: "16", date: "28 Jun", task: "Portfolio tracker: inventory q, balance, P&L", mod: "M6a", state: "done" },
  { d: "17", date: "29 Jun", task: "Volatility σ, loss function L = σ·q·|m−p|", mod: "M6b", state: "done" },
  { d: "18", date: "30 Jun", task: "Dashboard scaffold, routing, WS bridge", mod: "M7", state: "done" },
  { d: "19", date: "1 Jul", task: "Live order book, reward panel, wallet UI", mod: "M7/10", state: "done" },
  { d: "20", date: "2 Jul", task: "Health panel, mode toggle, orders, Emergency Stop", mod: "M7/8", state: "done" },
  { d: "21", date: "3 Jul", task: "24h P&L chart, trade log, Telegram/email alerts", mod: "M8", state: "done" },
  { d: "22", date: "5 Jul", task: "Full QA, paper-trade, production launch, handover", mod: "M9", state: "active" },
];

function RoadmapPage() {
  const total = week1.length + week2.length + week3.length;
  const done = [...week1, ...week2, ...week3].filter((d) => d.state === "done").length;
  const pct = Math.round((done / total) * 100);

  return (
    <div className="space-y-6">
      <PageHeader title="22-Day Roadmap" subtitle="13 June → 5 July 2026 — Infrastructure, Strategy, Production" />

      <PanelCard>
        <div className="flex flex-wrap items-center gap-4">
          <div className="shrink-0">
            <div className="text-3xl font-semibold text-tabular bg-gradient-to-br from-primary to-chart-2 bg-clip-text text-transparent">{pct}%</div>
            <div className="text-xs text-muted-foreground">{done} of {total} days complete</div>
          </div>
          <div className="relative flex-1 min-w-[160px] h-2 rounded-full bg-muted overflow-hidden">
            <div className="h-full bg-gradient-to-r from-primary to-chart-2 shadow-[0_0_12px_hsl(var(--primary)/0.5)] transition-all" style={{ width: `${pct}%` }} />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Milestone k="Infra" v="19 Jun" />
            <Milestone k="80%" v="27 Jun" />
            <Milestone k="Launch" v="5 Jul" />
          </div>
        </div>
      </PanelCard>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Week title="Week 1 — Infrastructure" subtitle="WebSocket & Market Engine" days={week1} />
        <Week title="Week 2 — Strategy & Risk" subtitle="80% milestone — engine + wallet live" days={week2} />
        <Week title="Week 3 — Dashboard & Launch" subtitle="Production handover" days={week3} />
      </div>
    </div>
  );
}

const stateStyles = {
  done: {
    rail: "bg-success/70",
    card: "bg-success/[0.04] border-success/20",
    icon: "text-success",
    task: "text-foreground/80",
    badge: "bg-success/15 text-success ring-success/30",
    label: "DONE",
  },
  active: {
    rail: "bg-warning shadow-[0_0_10px_hsl(var(--warning)/0.6)]",
    card: "bg-warning/[0.06] border-warning/40 ring-1 ring-warning/30",
    icon: "text-warning animate-pulse",
    task: "text-foreground font-medium",
    badge: "bg-warning/15 text-warning ring-warning/30",
    label: "ACTIVE",
  },
  todo: {
    rail: "bg-border",
    card: "bg-muted/20 border-border/60",
    icon: "text-muted-foreground",
    task: "text-muted-foreground",
    badge: "bg-muted/40 text-muted-foreground ring-border/60",
    label: "TODO",
  },
} as const;

function Week({ title, subtitle, days }: { title: string; subtitle: string; days: Day[] }) {
  const done = days.filter((d) => d.state === "done").length;
  return (
    <PanelCard
      title={title}
      subtitle={subtitle}
      right={
        <span className="text-[10px] font-mono tabular-nums text-muted-foreground">
          {done}/{days.length}
        </span>
      }
    >
      <ol className="space-y-2">
        {days.map((d) => {
          const s = stateStyles[d.state];
          return (
            <li
              key={d.d}
              className={cn(
                "relative flex items-start gap-3 overflow-hidden rounded-xl border p-3 pl-4 transition-all hover:translate-x-0.5",
                s.card,
              )}
            >
              <span className={cn("absolute left-0 top-0 h-full w-1", s.rail)} />
              <div className="mt-0.5 shrink-0">
                {d.state === "done" && <CheckCircle2 className={cn("h-4 w-4", s.icon)} />}
                {d.state === "active" && <Clock className={cn("h-4 w-4", s.icon)} />}
                {d.state === "todo" && <Circle className={cn("h-4 w-4", s.icon)} />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <span className="font-semibold text-foreground/70">Day {d.d}</span>
                  <span>·</span>
                  <span>{d.date}</span>
                  <span className={cn("ml-auto rounded-full px-1.5 py-0.5 font-mono text-[9px] ring-1", s.badge)}>
                    {d.mod}
                  </span>
                </div>
                <div className={cn("mt-1 text-sm leading-snug", s.task)}>{d.task}</div>
              </div>
            </li>
          );
        })}
      </ol>
    </PanelCard>
  );
}

function Milestone({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-lg bg-muted/30 border border-border/60 px-3 py-1.5 text-center">
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{k}</div>
      <div className="text-xs font-medium text-tabular">{v}</div>
    </div>
  );
}
