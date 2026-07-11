import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  Activity,
  BarChart3,
  Boxes,
  BrainCircuit,
  CircuitBoard,
  Coins,
  Cpu,
  Fingerprint,
  Gauge,
  GitBranch,
  Globe,
  LayoutDashboard,
  Layers,
  Network,
  Radio,
  Rocket,
  ShieldCheck,
  Target,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/modules")({
  head: () => ({ meta: [{ title: "Module Map — Polymarket Liquidity Suite" }] }),
  component: ModulesPage,
});

type Status = "Live" | "QA" | "Build";
type Mod = {
  id: string;
  name: string;
  layer: string;
  resp: string;
  status: Status;
  icon: LucideIcon;
  what: string;
  why: string;
  io: string;
};

const modules: Mod[] = [
  {
    id: "M0",
    name: "Scaffolding & DevOps",
    layer: "Cross-cutting",
    icon: GitBranch,
    status: "Live",
    resp: "Repo, Docker, CI/CD, env config",
    what: "Bootstraps the project: monorepo layout, containers, lint/test pipelines, secrets.",
    why: "A clean foundation lets every other module ship safely with one command.",
    io: "git push → CI runs tests → image deployed",
  },
  {
    id: "M1a",
    name: "REST API Client",
    layer: "Layer 6",
    icon: Globe,
    status: "Live",
    resp: "Auth (L1/L2), market fetch, retry",
    what: "Talks to Polymarket REST: signs L1 EIP-712, uses L2 API keys, fetches markets.",
    why: "Everything that isn't realtime (markets, balances, history) flows through here.",
    io: "HTTPS → typed market objects",
  },
  {
    id: "M1b",
    name: "WebSocket Client",
    layer: "Layer 1",
    icon: Radio,
    status: "Live",
    resp: "Feed, heartbeat, reconnect",
    what: "Maintains a live socket with backoff, heartbeats and channel subscriptions.",
    why: "Latency is alpha — without a stable feed, quotes are stale and rewards drop.",
    io: "wss:// stream → normalized book events",
  },
  {
    id: "M1c",
    name: "Market Engine",
    layer: "Layer 2",
    icon: CircuitBoard,
    status: "Live",
    resp: "Order book, mid-price, spread",
    what: "Maintains L2 book per market and derives mid-price, spread and reward params.",
    why: "Single source of truth for pricing decisions across all strategies.",
    io: "book deltas → mid, spread, σ",
  },
  {
    id: "M2a",
    name: "Delta-Neutral Strategy",
    layer: "Layer 3",
    icon: Target,
    status: "Live",
    resp: "50/50 allocation, YES/NO placement",
    what: "Quotes both sides symmetrically to harvest spread without directional exposure.",
    why: "Lowest-risk earning mode — pure reward farming.",
    io: "mid, spread → paired YES/NO orders",
  },
  {
    id: "M2b",
    name: "Directional Strategy",
    layer: "Layer 3",
    icon: BrainCircuit,
    status: "Live",
    resp: "100/0 allocation, λ multiplier",
    what: "Skews quotes one side and applies λ_dir to boost incentive capture.",
    why: "Higher reward, higher inventory risk — use when conviction is high.",
    io: "signal + mid → one-sided orders",
  },
  {
    id: "M2c",
    name: "Mode State Machine",
    layer: "Layer 3",
    icon: GitBranch,
    status: "Live",
    resp: "Toggle, guard, extreme odds override",
    what: "Binary switch between Delta-Neutral and Directional with safe transitions.",
    why: "Prevents mid-flight strategy changes from leaving orphan orders.",
    io: "user/auto trigger → mode change event",
  },
  {
    id: "M3",
    name: "Order Manager",
    layer: "Layer 4",
    icon: Boxes,
    status: "Live",
    resp: "Post-only, cancel-replace, fills",
    what: "Owns the order lifecycle: placement, requote, cancel, fill confirmation.",
    why: "Post-only avoids taker fees; cancel-replace keeps quotes on the inside.",
    io: "intent → order id → fill event",
  },
  {
    id: "M4a",
    name: "Reward Scoring",
    layer: "Layer 7",
    icon: Coins,
    status: "Live",
    resp: "S, Q, M, R_base, I, λ, R",
    what: "Computes the live Polymarket reward formula in real time.",
    why: "Tells the engine which markets are worth quoting right now.",
    io: "book + params → reward score R",
  },
  {
    id: "M4b",
    name: "Extreme Odds Override",
    layer: "Layer 3",
    icon: ShieldCheck,
    status: "Live",
    resp: "Price guard, auto-revert",
    what: "Detects extreme prices (>0.95 / <0.05) and switches to safer behavior.",
    why: "Reward curves collapse at the tails — quoting there burns capital.",
    io: "mid → override flag",
  },
  {
    id: "M5",
    name: "Risk Engine",
    layer: "Layer 5",
    icon: ShieldCheck,
    status: "Live",
    resp: "Loss cap, exposure cap, order cap",
    what: "Pre-trade checks every order against loss, exposure and count limits.",
    why: "Hard stops protect capital when models or feeds misbehave.",
    io: "order intent → allow / halt",
  },
  {
    id: "M6a",
    name: "Portfolio Tracker",
    layer: "Layer 7",
    icon: BarChart3,
    status: "Live",
    resp: "Inventory q, P&L, wallet balance",
    what: "Aggregates fills into positions, realized & unrealized P&L per wallet.",
    why: "Drives risk math, reward attribution and UI panels.",
    io: "fills → q, P&L snapshots",
  },
  {
    id: "M6b",
    name: "Volatility Monitor",
    layer: "Layer 7",
    icon: Activity,
    status: "QA",
    resp: "σ estimator, loss function L",
    what: "Estimates σ per market and computes L = σ·q·|m−p| inventory cost.",
    why: "Turns abstract exposure into a dollar number strategies can optimize.",
    io: "price history → σ, L",
  },
  {
    id: "M7",
    name: "Web Dashboard",
    layer: "Presentation",
    icon: LayoutDashboard,
    status: "Live",
    resp: "Live UI, order book, reward panel",
    what: "The operator console — every other module surfaces through these screens.",
    why: "Humans need to see and intervene; the dashboard makes that one click away.",
    io: "websocket/db → React panels",
  },
  {
    id: "M8",
    name: "Analytics & Reporting",
    layer: "Presentation",
    icon: Gauge,
    status: "Live",
    resp: "24h charts, trade log, health panel",
    what: "Time-series charts, trade history, and alerts (Telegram/email).",
    why: "Tells you whether yesterday was good and why today is different.",
    io: "fills + rewards → charts, alerts",
  },
  {
    id: "M10",
    name: "Wallet Manager",
    layer: "Security",
    icon: Wallet,
    status: "Live",
    resp: "Creation, encryption, custody, approval",
    what: "HD wallet generation, AES-256 storage, scoped L2 keys, approvals.",
    why: "Keys are the crown jewels — isolation here protects everything else.",
    io: "user action → signed tx / key event",
  },
  {
    id: "M11",
    name: "Identity Layer",
    layer: "Security",
    icon: Fingerprint,
    status: "QA",
    resp: "VPS, proxy, RPC, behavioural isolation",
    what: "Per-wallet network identity: dedicated VPS, proxy, RPC and PRNG cadence.",
    why: "Stops sybil-detection from linking your wallets together.",
    io: "wallet → routed network egress",
  },
  {
    id: "M9",
    name: "QA & Deployment",
    layer: "Cross-cutting",
    icon: Rocket,
    status: "Build",
    resp: "Tests, staging, production, alerts",
    what: "End-to-end tests, paper trading, staged rollout and runtime alerting.",
    why: "Confidence to flip from paper → live without breaking the bank.",
    io: "release tag → production cluster",
  },
];

const layerOrder = [
  "Cross-cutting",
  "Layer 1",
  "Layer 2",
  "Layer 3",
  "Layer 4",
  "Layer 5",
  "Layer 6",
  "Layer 7",
  "Presentation",
  "Security",
];

const layerMeta: Record<
  string,
  { icon: LucideIcon; blurb: string; accent: string; tint: string }
> = {
  "Cross-cutting": {
    icon: GitBranch,
    blurb: "Foundations every layer relies on",
    accent: "text-slate-300",
    tint: "from-slate-500/20 to-slate-500/5",
  },
  "Layer 1": {
    icon: Radio,
    blurb: "Realtime transport — the raw firehose",
    accent: "text-sky-400",
    tint: "from-sky-500/20 to-sky-500/5",
  },
  "Layer 2": {
    icon: CircuitBoard,
    blurb: "Market state — books and pricing",
    accent: "text-cyan-400",
    tint: "from-cyan-500/20 to-cyan-500/5",
  },
  "Layer 3": {
    icon: BrainCircuit,
    blurb: "Strategy logic — what to quote and when",
    accent: "text-violet-400",
    tint: "from-violet-500/20 to-violet-500/5",
  },
  "Layer 4": {
    icon: Boxes,
    blurb: "Execution — how orders reach the venue",
    accent: "text-indigo-400",
    tint: "from-indigo-500/20 to-indigo-500/5",
  },
  "Layer 5": {
    icon: ShieldCheck,
    blurb: "Risk — safety net around every trade",
    accent: "text-amber-400",
    tint: "from-amber-500/20 to-amber-500/5",
  },
  "Layer 6": {
    icon: Network,
    blurb: "REST integrations — control plane",
    accent: "text-blue-400",
    tint: "from-blue-500/20 to-blue-500/5",
  },
  "Layer 7": {
    icon: Cpu,
    blurb: "Quant — rewards, P&L, volatility",
    accent: "text-emerald-400",
    tint: "from-emerald-500/20 to-emerald-500/5",
  },
  Presentation: {
    icon: LayoutDashboard,
    blurb: "Operator surfaces — UI and analytics",
    accent: "text-primary",
    tint: "from-primary/20 to-primary/5",
  },
  Security: {
    icon: Fingerprint,
    blurb: "Keys, identity, isolation",
    accent: "text-rose-400",
    tint: "from-rose-500/20 to-rose-500/5",
  },
};

const statusStyles: Record<Status, string> = {
  Live: "bg-success/15 text-success ring-success/35",
  QA: "bg-warning/15 text-warning ring-warning/35",
  Build: "bg-muted text-muted-foreground ring-border/60",
};

const statusDot: Record<Status, string> = {
  Live: "bg-success shadow-[0_0_8px_var(--color-success)]",
  QA: "bg-warning shadow-[0_0_8px_oklch(0.75_0.15_85)]",
  Build: "bg-muted-foreground/50",
};

type Filter = "All" | Status;

function ModulesPage() {
  const [filter, setFilter] = useState<Filter>("All");

  const counts = useMemo(
    () =>
      modules.reduce(
        (a, m) => {
          a[m.status] = (a[m.status] ?? 0) + 1;
          return a;
        },
        {} as Record<Status, number>,
      ),
    [],
  );

  const livePct = Math.round(((counts.Live ?? 0) / modules.length) * 100);

  const filtered = useMemo(
    () => (filter === "All" ? modules : modules.filter((m) => m.status === filter)),
    [filter],
  );

  const grouped = useMemo(
    () =>
      layerOrder
        .map((layer) => ({ layer, items: filtered.filter((m) => m.layer === layer) }))
        .filter((g) => g.items.length > 0),
    [filtered],
  );

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      {/* Hero */}
      <section className="relative overflow-hidden rounded-2xl border border-border/55 bg-card/90 shadow-sm p-4 sm:p-6">
        <div className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-primary/55 to-transparent" />
        <div className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-primary/10 blur-3xl" />
        <div className="pointer-events-none absolute -left-10 bottom-0 h-36 w-36 rounded-full bg-chart-2/10 blur-3xl" />

        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0 flex items-start gap-3 sm:gap-4">
            <span className="grid h-12 w-12 sm:h-14 sm:w-14 shrink-0 place-items-center rounded-2xl bg-primary/15 text-primary ring-1 ring-primary/30 shadow-sm">
              <Layers className="h-6 w-6 sm:h-7 sm:w-7" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight font-display">
                  Module Map
                </h1>
                <span className="rounded-full bg-primary/12 text-primary ring-1 ring-primary/25 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                  System atlas
                </span>
              </div>
              <p className="mt-1.5 text-xs sm:text-sm text-muted-foreground max-w-xl leading-relaxed">
                {modules.length} production modules across {layerOrder.length} domains — single
                responsibility, clear I/O, operator-ready status.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link
                  to="/architecture"
                  preload="intent"
                  className="inline-flex h-8 items-center rounded-lg border border-border/50 bg-background/40 px-2.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:border-primary/30 transition-colors"
                >
                  Architecture →
                </Link>
                <Link
                  to="/roadmap"
                  preload="intent"
                  className="inline-flex h-8 items-center rounded-lg border border-border/50 bg-background/40 px-2.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:border-primary/30 transition-colors"
                >
                  Roadmap →
                </Link>
              </div>
            </div>
          </div>

          {/* KPI strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 w-full lg:w-auto lg:min-w-[22rem]">
            <Kpi label="Modules" value={String(modules.length)} sub="total" />
            <Kpi label="Live" value={String(counts.Live ?? 0)} sub={`${livePct}%`} hue="success" />
            <Kpi label="QA" value={String(counts.QA ?? 0)} sub="in review" hue="warning" />
            <Kpi label="Build" value={String(counts.Build ?? 0)} sub="shipping" hue="slate" />
          </div>
        </div>

        {/* Progress */}
        <div className="relative mt-5 space-y-2">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-muted-foreground font-display">
            <span>Production readiness</span>
            <span className="font-num tabular-nums text-foreground/80">{livePct}% Live</span>
          </div>
          <div className="h-2 rounded-full bg-muted/60 overflow-hidden ring-1 ring-border/40">
            <div
              className="h-full rounded-full bg-gradient-to-r from-primary via-emerald-400 to-success shadow-[0_0_16px_oklch(0.7_0.15_160/0.45)] transition-all duration-500"
              style={{ width: `${livePct}%` }}
            />
          </div>
        </div>
      </section>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl border border-border/50 bg-card/70 w-fit max-w-full">
        {(["All", "Live", "QA", "Build"] as Filter[]).map((f) => {
          const active = filter === f;
          const n = f === "All" ? modules.length : counts[f as Status] ?? 0;
          return (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors font-display",
                active
                  ? "bg-primary/15 text-primary ring-1 ring-primary/30"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/40",
              )}
            >
              {f !== "All" && (
                <span className={cn("h-1.5 w-1.5 rounded-full", statusDot[f as Status])} />
              )}
              {f}
              <span className="font-num text-[10px] opacity-70 tabular-nums">{n}</span>
            </button>
          );
        })}
      </div>

      {/* Layers */}
      {grouped.map(({ layer, items }) => {
        const Meta = layerMeta[layer];
        const Icon = Meta?.icon ?? Boxes;
        return (
          <section key={layer} className="space-y-3">
            <header
              className={cn(
                "flex items-center gap-3 rounded-xl border border-border/45 bg-gradient-to-r p-2.5 sm:p-3",
                Meta?.tint ?? "from-muted/30 to-transparent",
              )}
            >
              <div
                className={cn(
                  "grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-background/50 ring-1 ring-border/50",
                  Meta?.accent,
                )}
              >
                <Icon className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold tracking-tight font-display">{layer}</h2>
                <p className="text-[11px] text-muted-foreground truncate">{Meta?.blurb}</p>
              </div>
              <span className="shrink-0 rounded-lg bg-background/40 px-2 py-1 text-[10px] font-mono tabular-nums text-muted-foreground ring-1 ring-border/40">
                {items.length} mod
              </span>
            </header>

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {items.map((m) => (
                <ModuleCard key={m.id} m={m} />
              ))}
            </div>
          </section>
        );
      })}

      {grouped.length === 0 && (
        <div className="rounded-2xl border border-dashed border-border/50 bg-card/50 px-4 py-16 text-center text-sm text-muted-foreground">
          No modules match this filter.
        </div>
      )}
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  hue = "primary",
}: {
  label: string;
  value: string;
  sub: string;
  hue?: "primary" | "success" | "warning" | "slate";
}) {
  const tones = {
    primary: "border-primary/25 bg-primary/5",
    success: "border-success/25 bg-success/5",
    warning: "border-warning/25 bg-warning/5",
    slate: "border-border/50 bg-muted/20",
  };
  const vals = {
    primary: "text-primary",
    success: "text-success",
    warning: "text-warning",
    slate: "text-foreground",
  };
  return (
    <div className={cn("rounded-xl border px-3 py-2.5 min-w-0", tones[hue])}>
      <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div className={cn("mt-0.5 text-lg font-semibold font-num tabular-nums", vals[hue])}>
        {value}
      </div>
      <div className="text-[10px] text-muted-foreground font-num">{sub}</div>
    </div>
  );
}

function ModuleCard({ m }: { m: Mod }) {
  const Icon = m.icon;
  return (
    <article
      className={cn(
        "group relative h-full flex flex-col overflow-hidden rounded-2xl border border-border/55 bg-card/90 p-4 shadow-sm",
        "transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-md hover:shadow-primary/5",
      )}
    >
      <div className="pointer-events-none absolute left-0 top-0 h-full w-1 bg-gradient-to-b from-primary via-primary/40 to-transparent opacity-70" />
      <div className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-primary/10 blur-3xl opacity-40 transition-opacity group-hover:opacity-80" />

      <header className="relative flex items-start gap-3">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25 transition-transform group-hover:scale-105">
          <Icon className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] font-semibold tracking-wider text-muted-foreground">
              {m.id}
            </span>
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ring-1",
                statusStyles[m.status],
              )}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", statusDot[m.status])} />
              {m.status}
            </span>
          </div>
          <h3 className="mt-0.5 text-[13px] sm:text-sm font-semibold leading-snug font-display line-clamp-2">
            {m.name}
          </h3>
        </div>
      </header>

      <p className="relative mt-3 text-[12px] leading-relaxed text-foreground/85 line-clamp-3">
        {m.what}
      </p>

      <div className="relative my-3 h-px bg-gradient-to-r from-border/80 via-border/40 to-transparent" />

      <dl className="relative space-y-2 text-[11px] mt-auto">
        <Row k="Why" v={m.why} />
        <Row
          k="Flow"
          v={
            <code className="font-mono text-[10px] text-foreground/75 break-words leading-snug">
              {m.io}
            </code>
          }
        />
        <Row k="Owns" v={m.resp} />
      </dl>
    </article>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[2.4rem_minmax(0,1fr)] gap-2">
      <dt className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground/80 pt-0.5 font-display">
        {k}
      </dt>
      <dd className="min-w-0 text-muted-foreground leading-snug">{v}</dd>
    </div>
  );
}
