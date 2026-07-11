import { createFileRoute } from "@tanstack/react-router";
import {
  Activity,
  BarChart3,
  ChartArea,
  Cog,
  Layers,
  Network,
  Shield,
  ShieldCheck,
} from "lucide-react";
import { PanelCard } from "@/components/stat-card";
import { PageHeader } from "@/components/page-chrome";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";

export const Route = createFileRoute("/_authenticated/architecture")({
  head: () => ({ meta: [{ title: "Architecture — Polymarket Liquidity Suite" }] }),
  component: ArchitecturePage,
});

const layers = [
  {
    n: 1,
    name: "Market Data",
    icon: Activity,
    color: "var(--chart-2)",
    desc: "Persistent WebSocket to Polymarket CLOB. Heartbeat, exponential backoff, REST snapshot validation.",
    tags: ["WebSocket", "Heartbeat", "Backoff"],
    deps: "→ Layer 2",
  },
  {
    n: 2,
    name: "Market Engine",
    icon: BarChart3,
    color: "var(--chart-1)",
    desc: "Live sorted order book, mid-price, spread (¢), per-market rewardsMaxSpread / rewardsMinSize.",
    tags: ["Order Book", "Mid-price", "Spread"],
    deps: "← L1  → L3",
  },
  {
    n: 3,
    name: "Strategy Engine",
    icon: Layers,
    color: "var(--chart-5)",
    desc: "Binary state machine: Delta-Neutral (50/50) ↔ Directional (100/0). Extreme odds override.",
    tags: ["50/50", "100/0", "Override"],
    deps: "← L2  → L4",
  },
  {
    n: 4,
    name: "Order Manager",
    icon: Cog,
    color: "var(--chart-2)",
    desc: "Post-only limit orders. Continuous cancel-and-replace on every mid-price move.",
    tags: ["Post-only", "Cancel/Replace"],
    deps: "← L3  → L5/L6",
  },
  {
    n: 5,
    name: "Risk Engine",
    icon: Shield,
    color: "var(--chart-4)",
    desc: "Daily loss cap ($500 default), exposure cap ($5,000 default), open-order cap (200). Halts on breach.",
    tags: ["Loss cap", "Exposure", "Halt"],
    deps: "guards L4",
  },
  {
    n: 6,
    name: "Polymarket API",
    icon: Network,
    color: "var(--chart-3)",
    desc: "L1 EIP-712 wallet signing, L2 API key, nonce tracking, rate-limit compliance.",
    tags: ["EIP-712", "L2 Key", "Rate-limit"],
    deps: "I/O boundary",
  },
  {
    n: 7,
    name: "Analytics & Rewards",
    icon: ChartArea,
    color: "var(--chart-1)",
    desc: "Real-time quadratic reward scoring S·Q·M·I·λ, 24h rolling window, dashboard bridge.",
    tags: ["S·Q·M·I·λ", "24h", "Dashboard"],
    deps: "← all",
  },
];

function ArchitecturePage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Architecture"
        subtitle="Seven independent layers, single-responsibility, communicating via well-defined internal interfaces"
      />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {layers.map((l) => (
          <article
            key={l.n}
            className="group glass relative overflow-hidden rounded-2xl p-5 transition-all duration-300 hover:-translate-y-0.5"
            style={{ ["--lc" as string]: l.color }}
          >
            {/* glow */}
            <div
              className="pointer-events-none absolute -right-12 -top-12 h-36 w-36 rounded-full blur-3xl opacity-40 transition-opacity duration-300 group-hover:opacity-70"
              style={{ background: l.color }}
            />
            {/* accent rail */}
            <span
              className="pointer-events-none absolute left-0 top-0 h-full w-1"
              style={{ background: `linear-gradient(to bottom, ${l.color}, transparent)` }}
            />
            {/* hover ring */}
            <span className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-transparent transition-colors duration-300 group-hover:ring-[color:var(--lc)]/40" />

            <header className="relative flex items-start gap-3">
              <div
                className="grid h-11 w-11 shrink-0 place-items-center rounded-xl ring-1 transition-transform group-hover:scale-105"
                style={{
                  background: `${l.color}1f`,
                  borderColor: l.color,
                  color: l.color,
                  boxShadow: `0 0 24px -8px ${l.color}`,
                }}
              >
                <l.icon className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span
                    className="font-mono text-[10px] font-semibold tracking-wider rounded-md px-1.5 py-0.5 ring-1"
                    style={{
                      background: `${l.color}1a`,
                      color: l.color,
                      borderColor: `${l.color}55`,
                    }}
                  >
                    L{l.n}
                  </span>
                  <span className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground truncate">
                    {l.deps}
                  </span>
                </div>
                <h3 className="mt-1 text-base font-semibold leading-tight">{l.name}</h3>
              </div>
            </header>

            <p className="relative mt-3 text-xs leading-relaxed text-muted-foreground">{l.desc}</p>

            <div className="relative mt-4 flex flex-wrap gap-1.5">
              {l.tags.map((t) => (
                <span
                  key={t}
                  className="rounded-full bg-muted/40 ring-1 ring-border/60 px-2 py-0.5 text-[10px] font-medium text-foreground/80"
                >
                  {t}
                </span>
              ))}
            </div>
          </article>
        ))}
      </div>

      <PanelCard title="Reward Objective" subtitle="Computed every order cycle by Layer 7">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 text-xs">
          <Formula k="Spread" v="S = max(0, 1 − (s / s_max)²)" />
          <Formula k="Size" v="Q = min(1, min(q_b, q_a) / q_min)" />
          <Formula k="Midpoint" v="M = max(0, 1 − (|m − p| / s_max)²)" />
          <Formula k="Inventory" v="I = 1 − |w − 0.5| · 2" />
          <Formula k="Reward" v="R = S · Q · M · I · λ" />
          <Formula k="Loss" v="L = σ · q · |m − p|" />
        </div>
        <div className="mt-4 rounded-lg bg-primary/10 ring-1 ring-primary/30 p-3 text-sm">
          <span className="text-muted-foreground">Objective:</span>{" "}
          <span className="font-semibold text-primary">Maximise (R − L)</span>
        </div>
      </PanelCard>

      <div className="grid gap-4 md:grid-cols-2">
        <PanelCard title="Strategy Modes" subtitle="Binary state machine">
          <div className="space-y-3 text-sm">
            <div className="rounded-lg border border-border/60 p-3">
              <div className="flex items-center gap-2">
                <span className="rounded bg-success/20 text-success px-2 py-0.5 text-[10px] uppercase tracking-wider">
                  50 / 50
                </span>
                <span className="font-medium">Delta-Neutral</span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Simultaneous YES/NO resting orders at midpoint. Pure reward farming, zero
                directional bias. I maximised at w = 0.5.
              </p>
            </div>
            <div className="rounded-lg border border-border/60 p-3">
              <div className="flex items-center gap-2">
                <span className="rounded bg-warning/20 text-warning px-2 py-0.5 text-[10px] uppercase tracking-wider">
                  100 / 0
                </span>
                <span className="font-medium">Directional</span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Full capital one side to capture λ_dir &gt; 1, accepting inventory risk.
              </p>
            </div>
            <div className="rounded-lg border border-border/60 p-3">
              <div className="flex items-center gap-2">
                <span className="rounded bg-destructive/20 text-destructive px-2 py-0.5 text-[10px] uppercase tracking-wider">
                  Override
                </span>
                <span className="font-medium">Extreme Odds Guard</span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Forces Delta-Neutral when p &lt; 0.10 or p &gt; 0.90. Auto-reverts on normalisation.
              </p>
            </div>
          </div>
        </PanelCard>

        <PanelCard title="Risk Limits" subtitle="Always-on guards">
          <ul className="space-y-3 text-sm">
            <LimitRow
              icon={<Shield className="h-4 w-4 text-warning" />}
              label="Daily loss cap"
              v="$500 default"
            />
            <LimitRow
              icon={<CustomWalletIcon className="h-4 w-4 text-primary" />}
              label="Total exposure cap"
              v="$5,000 / market"
            />
            <LimitRow
              icon={<Cog className="h-4 w-4 text-chart-2" />}
              label="Open-order cap"
              v="200"
            />
            <LimitRow
              icon={<ShieldCheck className="h-4 w-4 text-success" />}
              label="Halt on breach"
              v="cancel-all + alert"
            />
          </ul>
        </PanelCard>
      </div>
    </div>
  );
}

function Formula({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-lg border border-border/60 p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{k}</div>
      <div className="mt-1 text-tabular font-mono text-[11px]">{v}</div>
    </div>
  );
}

function LimitRow({ icon, label, v }: { icon: React.ReactNode; label: string; v: string }) {
  return (
    <li className="flex items-center gap-3">
      {icon}
      <span>{label}</span>
      <span className="ml-auto text-tabular text-xs text-muted-foreground">{v}</span>
    </li>
  );
}
