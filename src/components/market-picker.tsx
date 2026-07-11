import { useState } from "react";
import { ChevronsUpDown, ImageIcon, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import type { PolymarketMarket } from "@/lib/polymarket.functions";
import { SafeImage } from "@/components/safe-image";

export function MarketPicker({
  markets,
  value,
  onChange,
  loading,
}: {
  markets: PolymarketMarket[];
  value: string | null;
  onChange: (id: string) => void;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = markets.find((m) => m.id === value) ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          className={cn(
            "group relative flex w-full items-center gap-3 rounded-xl border border-border/60 bg-muted/20 px-3 py-2.5 text-left transition-all",
            "hover:bg-muted/40 hover:border-primary/40",
            "focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary/60",
          )}
        >
          <Thumb src={selected?.image} />
          <div className="min-w-0 flex-1">
            {selected ? (
              <>
                <div className="truncate text-sm font-medium leading-tight">{selected.question}</div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                  <ProbChip price={selected.outcomePrices?.[0]} />
                  <span className="opacity-50">·</span>
                  <span className="tabular-nums">Liq ${fmtCompact(selected.liquidity)}</span>
                  <span className="opacity-50">·</span>
                  <span className="tabular-nums">Vol ${fmtCompact(selected.volume)}</span>
                </div>
              </>
            ) : (
              <span className="text-sm text-muted-foreground">
                {loading ? "Loading markets…" : "Select a market"}
              </span>
            )}
          </div>
          <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-[min(720px,calc(100vw-2rem))] p-0 overflow-hidden rounded-xl border-border/70 bg-popover/95 backdrop-blur-xl shadow-2xl"
      >
        <Command className="bg-transparent">
          <div className="flex items-center border-b border-border/60 px-5 py-3.5">
            <Search className="mr-3 h-4 w-4 text-muted-foreground" />
            <CommandInput
              placeholder="Search markets…"
              className="h-auto border-0 p-0 text-sm focus:ring-0 placeholder:text-muted-foreground"
            />
          </div>

          <CommandList className="max-h-[480px] p-4">
            <CommandEmpty className="py-12 text-center text-xs text-muted-foreground">
              No markets match.
            </CommandEmpty>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {markets.map((m) => {
                const yes = m.outcomePrices?.[0];
                const isSel = m.id === value;
                return (
                  <CommandItem
                    key={m.id}
                    value={`${m.question} ${m.slug}`}
                    onSelect={() => { onChange(m.id); setOpen(false); }}
                    className={cn(
                      "group/card !flex cursor-pointer flex-col gap-3 rounded-xl border border-border/60 bg-card/60 p-3 shadow-sm transition-all duration-200",
                      "hover:bg-card hover:border-primary/40 hover:shadow-md",
                      "data-[selected=true]:border-primary/50 data-[selected=true]:bg-card",
                      isSel && "border-primary/60 bg-primary/5 ring-1 ring-primary/40",
                    )}
                  >
                    <div className="flex gap-3">
                      <Thumb src={m.image} size="sm" />
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <div className="line-clamp-2 text-[13px] font-semibold leading-snug text-foreground">
                          {m.question}
                        </div>
                        <ProbChip price={yes} />
                      </div>
                    </div>
                    <div className="flex items-center gap-5 border-t border-border/60 pt-2.5">
                      <Metric label="Liquidity" value={`$${fmtCompact(m.liquidity)}`} />
                      <Metric label="Volume" value={`$${fmtCompact(m.volume)}`} />
                    </div>
                  </CommandItem>
                );
              })}
            </div>
          </CommandList>

          <div className="flex items-center justify-between border-t border-border/60 bg-muted/20 px-5 py-2.5">
            <div className="text-[11px] font-medium text-muted-foreground tabular-nums">
              {markets.length} {markets.length === 1 ? "market" : "markets"}
            </div>
            <div className="flex items-center gap-3 text-[10px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Kbd>ESC</Kbd> Close
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>↑↓</Kbd> Navigate
              </span>
            </div>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function Thumb({ src, size = "md" }: { src?: string | null; size?: "sm" | "md" }) {
  const cls = size === "sm" ? "h-11 w-11" : "h-11 w-11";
  return (
    <SafeImage
      src={src}
      alt=""
      className={cn(cls, "shrink-0 rounded-lg border border-border/60 bg-muted/40 object-cover")}
      fallbackClassName={cn(
        cls,
        "grid shrink-0 place-items-center rounded-lg border border-border/60 bg-muted/40",
      )}
      fallback={<ImageIcon className="h-4 w-4 text-muted-foreground" />}
    />
  );
}

function ProbChip({ price }: { price?: number }) {
  if (!Number.isFinite(price)) return null;
  const pct = Math.round((price as number) * 100);
  // Neutral for 0% so it doesn't read like an error; success for high prob;
  // soft red only for low non-zero (real downside signal).
  const tone =
    pct === 0
      ? { dot: "bg-muted-foreground/70", chip: "bg-muted/50 text-muted-foreground ring-border" }
      : pct >= 60
      ? { dot: "bg-success", chip: "bg-success/10 text-success ring-success/30" }
      : pct >= 25
      ? { dot: "bg-primary", chip: "bg-primary/10 text-primary ring-primary/30" }
      : { dot: "bg-destructive", chip: "bg-destructive/10 text-destructive ring-destructive/30" };
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ring-1 tabular-nums",
        tone.chip,
      )}
    >
      <span className={cn("h-1 w-1 rounded-full", tone.dot)} />
      YES {pct}%
    </span>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <div className="mb-0.5 text-[9px] font-bold uppercase tracking-widest text-muted-foreground font-display">
        {label}
      </div>
      <div className="text-xs font-num text-foreground">{value}</div>
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-[9px] text-foreground/80">
      {children}
    </span>
  );
}

function fmtCompact(n: number) {
  if (!Number.isFinite(n)) return "0";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return Math.round(n).toLocaleString();
}
