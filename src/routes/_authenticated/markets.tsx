import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  BarChart3,
  Search,
  TrendingUp,
  Clock,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Droplet,
  ArrowRight,
  Wallet,
  Loader2,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getPolymarketEvents, type PolymarketEvent } from "@/lib/polymarket.functions";
import { getMyTradingWallet } from "@/lib/trade.functions";
import { ModeBadge, useTradingMode } from "@/hooks/use-trading-mode";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { SafeImage } from "@/components/safe-image";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/markets")({
  head: () => ({ meta: [{ title: "Markets — Polymarket Liquidity Suite" }] }),
  component: MarketsPage,
});

type SortKey = "volume" | "liquidity" | "ending";
type MinTier = 0 | 10_000 | 100_000 | 1_000_000;
type EndingWindow = "all" | "24h" | "7d" | "30d";

const TIERS: { label: string; value: MinTier }[] = [
  { label: "Any", value: 0 },
  { label: "≥ $10K", value: 10_000 },
  { label: "≥ $100K", value: 100_000 },
  { label: "≥ $1M", value: 1_000_000 },
];
const SORTS: { label: string; value: SortKey }[] = [
  { label: "Volume", value: "volume" },
  { label: "Liquidity", value: "liquidity" },
  { label: "Ending soon", value: "ending" },
];
const ENDING: { label: string; value: EndingWindow }[] = [
  { label: "All", value: "all" },
  { label: "24h", value: "24h" },
  { label: "7d", value: "7d" },
  { label: "30d", value: "30d" },
];

function MarketsPage() {
  const { mode, isPaper } = useTradingMode();
  const [q, setQ] = useState("");
  const [minVolume, setMinVolume] = useState<MinTier>(0);
  const [minLiquidity, setMinLiquidity] = useState<MinTier>(0);
  const [ending, setEnding] = useState<EndingWindow>("all");
  const [sort, setSort] = useState<SortKey>("volume");
  const [category, setCategory] = useState<string>("all");

  const fetchEvents = useServerFn(getPolymarketEvents);
  const fetchWallet = useServerFn(getMyTradingWallet);
  const walletQ = useQuery({
    queryKey: ["trading-wallet", mode],
    queryFn: () => fetchWallet({ data: { mode } }),
    refetchInterval: 12_000,
    staleTime: 5_000,
    placeholderData: (prev) => prev,
  });
  useRealtimeInvalidate("wallets", ["trading-wallet", mode], { pollMs: 8_000 });
  const wallet = walletQ.data;
  const freeCash = Number(wallet?.balance_usdc ?? wallet?.balance ?? 0);

  const eventsQ = useQuery({
    queryKey: ["polymarket-events", "v2"],
    queryFn: async () => {
      const res = await fetchEvents({ data: { limit: 36 } });
      if (res?.error && !(res.events?.length)) throw new Error(res.error);
      return res;
    },
    refetchInterval: 45_000,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    placeholderData: (prev) => prev,
    retry: 1,
    refetchOnWindowFocus: false,
  });

  const allEvents = eventsQ.data?.events ?? [];

  const categories = useMemo(() => {
    const bySlug = new Map<string, { label: string; count: number }>();
    for (const e of allEvents) {
      for (const t of e.tags) {
        if (!t.slug || !t.label) continue;
        const cur = bySlug.get(t.slug);
        if (cur) cur.count += 1;
        else bySlug.set(t.slug, { label: t.label, count: 1 });
      }
    }
    return Array.from(bySlug.entries())
      .map(([slug, v]) => ({ slug, label: v.label, count: v.count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [allEvents]);

  const rows = useMemo(() => {
    const now = Date.now();
    const windowMs =
      ending === "24h"
        ? 86_400_000
        : ending === "7d"
          ? 7 * 86_400_000
          : ending === "30d"
            ? 30 * 86_400_000
            : Infinity;

    const filtered = allEvents.filter((e) => {
      if (q && !e.title.toLowerCase().includes(q.toLowerCase())) return false;
      if ((e.volume ?? 0) < minVolume) return false;
      if ((e.liquidity ?? 0) < minLiquidity) return false;
      if (category !== "all" && !e.tags.some((t) => t.slug === category)) return false;
      if (ending !== "all") {
        if (!e.endDate) return false;
        const dt = new Date(e.endDate).getTime() - now;
        if (dt < 0 || dt > windowMs) return false;
      }
      return true;
    });

    const sorters: Record<SortKey, (a: PolymarketEvent, b: PolymarketEvent) => number> = {
      volume: (a, b) => (b.volume ?? 0) - (a.volume ?? 0),
      liquidity: (a, b) => (b.liquidity ?? 0) - (a.liquidity ?? 0),
      ending: (a, b) =>
        (a.endDate ? new Date(a.endDate).getTime() : Infinity) -
        (b.endDate ? new Date(b.endDate).getTime() : Infinity),
    };
    return [...filtered].sort(sorters[sort]);
  }, [allEvents, q, minVolume, minLiquidity, ending, sort, category]);

  const catScrollRef = useRef<HTMLDivElement>(null);
  const scrollCats = (dir: number) =>
    catScrollRef.current?.scrollBy({ left: dir * 260, behavior: "smooth" });

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-full overflow-x-hidden">
      {/* Header card */}
      <section className="rounded-2xl border border-border/55 bg-card/90 shadow-sm p-3 sm:p-5">
        <div className="flex flex-col gap-3 sm:gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <span
              className={cn(
                "grid h-10 w-10 sm:h-12 sm:w-12 shrink-0 place-items-center rounded-xl sm:rounded-2xl ring-1",
                isPaper
                  ? "bg-primary/12 text-primary ring-primary/25"
                  : "bg-warning/12 text-warning ring-warning/30",
              )}
            >
              <BarChart3 className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base sm:text-xl font-semibold font-display tracking-tight">
                  Markets
                </h1>
                <ModeBadge mode={mode} showHeader />
              </div>
              <p className="mt-0.5 text-[11px] sm:text-xs text-muted-foreground">
                {isPaper
                  ? "Real Polymarket prices · paper cash on trade"
                  : "Real Polymarket prices · live wallet · real CLOB buy/sell"}
              </p>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
            {/* Mode wallet strip — same source as Engine/Event */}
            <div
              className={cn(
                "flex items-center gap-2.5 rounded-xl border px-3 py-2 min-w-0 sm:min-w-[12rem]",
                isPaper
                  ? "border-primary/25 bg-primary/5"
                  : "border-warning/30 bg-warning/5",
              )}
            >
              <span
                className={cn(
                  "grid h-9 w-9 shrink-0 place-items-center rounded-lg ring-1",
                  isPaper
                    ? "bg-primary/15 text-primary ring-primary/25"
                    : "bg-warning/15 text-warning ring-warning/30",
                )}
              >
                {walletQ.isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Wallet className="h-4 w-4" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                  {isPaper ? "Paper cash" : "Live free cash"}
                </div>
                {wallet ? (
                  <>
                    <div className="text-sm font-num font-bold tabular-nums truncate">
                      ${freeCash.toFixed(2)}
                    </div>
                    <div className="text-[10px] text-muted-foreground truncate">
                      {wallet.label}
                      {!isPaper && !wallet.can_trade ? " · no key" : ""}
                      {!isPaper && wallet.address
                        ? ` · ${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}`
                        : ""}
                    </div>
                  </>
                ) : (
                  <div className="text-[11px] text-muted-foreground leading-snug">
                    {isPaper ? (
                      <>
                        No paper wallet —{" "}
                        <Link to="/wallets" className="text-primary font-semibold underline">
                          Wallets
                        </Link>
                      </>
                    ) : (
                      <>
                        No live key wallet —{" "}
                        <Link to="/wallets" className="text-warning font-semibold underline">
                          import key
                        </Link>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search markets…"
                className="w-full h-10 sm:h-11 pl-10 pr-3 rounded-xl bg-background/50 text-sm border border-border/50 focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Categories — constrained horizontal scroll on mobile */}
      {categories.length > 0 && (
        <div className="flex items-center gap-1 rounded-2xl border border-border/50 bg-card/70 px-1 py-1.5 shadow-sm max-w-full min-w-0 overflow-hidden">
          <button
            type="button"
            onClick={() => scrollCats(-1)}
            aria-label="Scroll categories left"
            className="grid h-9 w-8 sm:w-9 shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted/50 hover:text-foreground"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div
            ref={catScrollRef}
            className="mobile-chip-row flex flex-1 min-w-0 items-center gap-1.5 overflow-x-auto scroll-smooth py-0.5 [&::-webkit-scrollbar]:hidden"
          >
            <CatChip
              label="All"
              icon={<TrendingUp className="h-3.5 w-3.5" />}
              active={category === "all"}
              onClick={() => setCategory("all")}
            />
            {categories.map((c) => (
              <CatChip
                key={c.slug}
                label={c.label}
                count={c.count}
                active={category === c.slug}
                onClick={() => setCategory(c.slug)}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={() => scrollCats(1)}
            aria-label="Scroll categories right"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted/50 hover:text-foreground"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Filters — stack cleanly on mobile */}
      <section className="rounded-2xl border border-border/50 bg-card/80 shadow-sm p-2.5 sm:p-3.5 max-w-full min-w-0 overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-x-4 sm:gap-y-2.5 min-w-0 max-w-full">
          <FilterGroup label="Volume" options={TIERS} value={minVolume} onChange={setMinVolume} />
          <FilterGroup
            label="Liquidity"
            options={TIERS}
            value={minLiquidity}
            onChange={setMinLiquidity}
          />
          <FilterGroup label="Ends" options={ENDING} value={ending} onChange={setEnding} />
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
              Sort
            </span>
            <Select value={sort} onValueChange={(v) => setSort(v as SortKey)}>
              <SelectTrigger className="h-9 w-full sm:w-[9.5rem] rounded-xl border-border/50 bg-background/40 text-xs font-medium">
                <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-xl">
                {SORTS.map((s) => (
                  <SelectItem key={s.value} value={s.value} className="text-xs">
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="rounded-lg bg-muted/40 px-2.5 py-1.5 text-xs tabular-nums text-muted-foreground">
              <span className="font-semibold text-foreground">{rows.length}</span> events
            </span>
          </div>
        </div>
      </section>

      {eventsQ.isLoading && !eventsQ.data && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="rounded-2xl border border-border/45 bg-card/60 h-52 animate-pulse"
            />
          ))}
        </div>
      )}

      {eventsQ.error && (
        <div className="rounded-2xl border border-destructive/30 bg-destructive/5 px-4 py-10 text-center space-y-2">
          <div className="text-sm font-semibold text-destructive">Failed to reach Polymarket</div>
          <div className="text-xs text-muted-foreground max-w-lg mx-auto break-words">
            {(eventsQ.error as Error)?.message ?? String(eventsQ.error)}
          </div>
          <button
            type="button"
            onClick={() => void eventsQ.refetch()}
            className="mt-2 inline-flex rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground"
          >
            Retry
          </button>
        </div>
      )}

      {!eventsQ.isLoading && !eventsQ.error && rows.length === 0 && (
        <div className="rounded-2xl border border-dashed border-border/50 bg-card/50 px-4 py-14 text-center">
          <p className="text-sm font-medium">No events match</p>
          <p className="mt-1 text-xs text-muted-foreground">Try clearing filters or search.</p>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {rows.map((e) => (
          <EventCard key={e.id} e={e} isPaper={isPaper} canTrade={!!wallet?.can_trade} />
        ))}
      </div>

      {eventsQ.isFetching && eventsQ.data && (
        <p className="text-center text-[10px] text-muted-foreground">Refreshing prices…</p>
      )}
    </div>
  );
}

function CatChip({
  label,
  icon,
  count,
  active,
  onClick,
}: {
  label: string;
  icon?: React.ReactNode;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 h-9 text-xs font-semibold transition-colors whitespace-nowrap",
        active
          ? "bg-primary/15 text-primary ring-1 ring-primary/30"
          : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
      )}
    >
      {icon}
      {label}
      {count != null && (
        <span className={cn("tabular-nums text-[10px]", active ? "opacity-80" : "opacity-50")}>
          {count}
        </span>
      )}
    </button>
  );
}

function FilterGroup<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { label: string; value: T }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex items-center gap-2 min-w-0 w-full sm:w-auto">
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold shrink-0 w-14 sm:w-auto">
        {label}
      </span>
      <div className="flex flex-1 sm:flex-none rounded-xl border border-border/50 bg-background/35 p-0.5 gap-0.5 overflow-x-auto">
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            onClick={() => onChange(o.value)}
            className={cn(
              "rounded-lg px-2 sm:px-2.5 h-8 text-[11px] sm:text-xs font-medium transition-colors shrink-0",
              value === o.value
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function EventCard({
  e,
  isPaper,
  canTrade,
}: {
  e: PolymarketEvent;
  isPaper: boolean;
  canTrade: boolean;
}) {
  const isBinary = e.markets.length === 1 && e.markets[0].outcomes.length === 2;
  const yes = e.markets[0]?.outcomePrices?.[0];
  const no = yes != null ? 1 - yes : 0;
  const candidates = e.markets
    .map((m) => ({
      label: m.groupItemTitle ?? m.question,
      prob: m.outcomePrices?.[0] ?? 0,
      img: m.image ?? e.image,
    }))
    .sort((a, b) => b.prob - a.prob);
  const tradeLabel = isPaper ? "Paper" : "Live";

  return (
    <Link
      to="/event/$slug"
      params={{ slug: e.slug }}
      className={cn(
        "group flex flex-col gap-3 rounded-2xl border border-border/50 bg-card/90 p-4 shadow-sm",
        "transition-all hover:border-primary/35 hover:shadow-md hover:bg-card",
      )}
    >
      <div className="flex gap-3 min-w-0">
        <SafeImage
          src={e.image ?? e.icon}
          alt=""
          className="h-12 w-12 sm:h-14 sm:w-14 rounded-xl object-cover ring-1 ring-border/50 shrink-0"
          fallbackClassName="h-12 w-12 sm:h-14 sm:w-14 rounded-xl ring-1 ring-border/50 shrink-0"
          fallback={<BarChart3 className="h-5 w-5 text-muted-foreground" />}
        />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold leading-snug line-clamp-2 font-display group-hover:text-primary transition-colors">
            {e.title}
          </h3>
          {e.tags[0] && (
            <span className="mt-1.5 inline-flex rounded-md bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {e.tags[0].label}
            </span>
          )}
        </div>
      </div>

      {isBinary && yes != null ? (
        <div className="space-y-2.5 rounded-xl border border-border/45 bg-background/35 p-3">
          <div className="flex items-center justify-between gap-2 text-[11px] font-num tabular-nums">
            <span className="font-bold text-success">{Math.round(yes * 100)}% Yes</span>
            <span className="font-bold text-destructive">{Math.round(no * 100)}% No</span>
          </div>
          <div className="h-1.5 rounded-full bg-destructive/20 overflow-hidden">
            <div
              className="h-full bg-success rounded-full"
              style={{ width: `${Math.round(yes * 100)}%` }}
            />
          </div>
          {/* Trade Yes / No — opens event ticket in current header mode */}
          <div className="grid grid-cols-2 gap-2">
            <span className="flex flex-col items-center justify-center gap-0.5 rounded-xl border border-success/30 bg-success/10 py-2.5 ring-1 ring-success/15 group-hover:bg-success/15 transition-colors">
              <span className="text-[10px] font-bold uppercase tracking-wide text-success">
                {tradeLabel} Yes
              </span>
              <span className="text-sm font-num font-bold tabular-nums text-success">
                {(yes * 100).toFixed(1)}¢
              </span>
            </span>
            <span className="flex flex-col items-center justify-center gap-0.5 rounded-xl border border-destructive/30 bg-destructive/10 py-2.5 ring-1 ring-destructive/15 group-hover:bg-destructive/15 transition-colors">
              <span className="text-[10px] font-bold uppercase tracking-wide text-destructive">
                {tradeLabel} No
              </span>
              <span className="text-sm font-num font-bold tabular-nums text-destructive">
                {(no * 100).toFixed(1)}¢
              </span>
            </span>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5 rounded-xl border border-border/45 bg-background/35 p-3">
          {candidates.slice(0, 4).map((c, i) => (
            <div key={i} className="flex items-center gap-2 text-xs">
              <SafeImage
                src={c.img}
                alt=""
                className="h-5 w-5 rounded-md object-cover ring-1 ring-border/50 shrink-0"
                fallbackClassName="h-5 w-5 rounded-md ring-1 ring-border/50 shrink-0"
                fallback={<span className="h-2 w-2 rounded-full bg-muted-foreground/40" />}
              />
              <span className="flex-1 truncate text-muted-foreground">{c.label}</span>
              <span className="font-semibold font-num tabular-nums min-w-[2.5rem] text-right">
                {Math.round(c.prob * 100)}%
              </span>
            </div>
          ))}
          {e.markets.length > 4 && (
            <div className="text-[10px] text-muted-foreground">+{e.markets.length - 4} more</div>
          )}
          <div className="pt-1.5">
            <span
              className={cn(
                "flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border text-xs font-bold ring-1 group-hover:opacity-95 transition-colors",
                isPaper
                  ? "border-primary/30 bg-primary/10 text-primary ring-primary/15"
                  : "border-warning/35 bg-warning/10 text-warning ring-warning/20",
              )}
            >
              {tradeLabel} outcomes
              <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
            </span>
          </div>
        </div>
      )}

      <div className="mt-auto flex items-center justify-between gap-2 pt-2 border-t border-border/35">
        <div className="flex flex-wrap gap-x-2.5 gap-y-1 text-[10px] text-muted-foreground tabular-nums">
          <span className="inline-flex items-center gap-1">
            <TrendingUp className="h-3 w-3" /> ${compact(e.volume)}
          </span>
          <span className="inline-flex items-center gap-1">
            <Droplet className="h-3 w-3" /> ${compact(e.liquidity)}
          </span>
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3" />
            {e.endDate
              ? new Date(e.endDate).toLocaleDateString(undefined, { month: "short", day: "numeric" })
              : "—"}
          </span>
        </div>
        <span
          className={cn(
            "inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[10px] font-bold uppercase tracking-wide ring-1 shrink-0",
            isPaper
              ? "bg-primary/10 text-primary ring-primary/20"
              : "bg-warning/10 text-warning ring-warning/25",
            !canTrade && "opacity-70",
          )}
        >
          {tradeLabel}
          <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
        </span>
      </div>
    </Link>
  );
}

function compact(n: number) {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return Math.round(n).toString();
}
