import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { FlaskConical, Zap } from "lucide-react";
import { cn } from "@/lib/utils";

export type TradingMode = "paper" | "live";

type Ctx = {
  mode: TradingMode;
  setMode: (m: TradingMode) => void;
  isPaper: boolean;
  isLive: boolean;
};

/** Dashboard-style shell: blue = Paper, yellow = Live (same as bot dashboard cards) */
export function modeCardShell(isPaper: boolean, extra?: string) {
  return cn(
    "relative overflow-hidden rounded-2xl border shadow-sm",
    isPaper
      ? "border-primary/25 bg-card/90"
      : "border-warning/35 bg-card/90 shadow-warning/10",
    extra,
  );
}

export function modePillClass(isPaper: boolean) {
  return isPaper
    ? "bg-primary/12 text-primary ring-primary/30"
    : "bg-warning/15 text-warning ring-warning/40 shadow-sm shadow-warning/15";
}

export function modeIconWell(isPaper: boolean) {
  return isPaper
    ? "bg-primary/12 text-primary ring-primary/25"
    : "bg-warning/15 text-warning ring-warning/35 shadow-sm shadow-warning/20";
}

const TradingModeContext = createContext<Ctx | null>(null);
// v3: Paper is the safe default for new sessions / client paper phase (Tranche 2).
// Live remains one click away via the mode toggle.
const STORAGE_KEY = "trading-mode-v3";

/** Default product surface is Paper (sim) until the user opts into Live. */
const DEFAULT_MODE: TradingMode = "paper";

function readStoredMode(): TradingMode {
  if (typeof window === "undefined") return DEFAULT_MODE;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "paper" || saved === "live") return saved;
  } catch {
    /* ignore */
  }
  return DEFAULT_MODE;
}

export function TradingModeProvider({ children }: { children: ReactNode }) {
  // Sync init from localStorage so top bar + dashboard never flash the wrong mode
  const [mode, setModeState] = useState<TradingMode>(readStoredMode);

  const setMode = useCallback((m: TradingMode) => {
    setModeState(m);
    try {
      localStorage.setItem(STORAGE_KEY, m);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo<Ctx>(
    () => ({ mode, setMode, isPaper: mode === "paper", isLive: mode === "live" }),
    [mode, setMode],
  );
  return <TradingModeContext.Provider value={value}>{children}</TradingModeContext.Provider>;
}

export function useTradingMode(): Ctx {
  const ctx = useContext(TradingModeContext);
  if (!ctx) throw new Error("useTradingMode must be used inside TradingModeProvider");
  return ctx;
}

/** Small inline pill badge labelling a panel with the current mode. */
export function ModeBadge({
  mode,
  className = "",
  showHeader = false,
}: {
  mode: TradingMode;
  className?: string;
  /** Append "· header" like dashboard */
  showHeader?: boolean;
}) {
  const isPaper = mode === "paper";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-bold font-display uppercase tracking-wider ring-1",
        modePillClass(isPaper),
        className,
      )}
      title={
        isPaper
          ? "Paper trading — fake cash · real Polymarket prices"
          : "LIVE trading — real wallet · real CLOB money"
      }
    >
      <span
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          isPaper ? "bg-primary" : "bg-warning animate-pulse",
        )}
      />
      {isPaper ? "Paper" : "Live"}
      {showHeader ? " · header" : ""}
    </span>
  );
}

/**
 * Thin strip under the top bar — mode signal on tablet/desktop.
 * On phones the MobileModeSwitch carries this message instead.
 */
export function LiveModeRibbon() {
  const { isLive, isPaper } = useTradingMode();
  if (isPaper) {
    return (
      <div
        className="hidden sm:flex mx-2 sm:mx-4 md:mx-6 mb-1 items-center justify-center gap-1.5 sm:gap-2 rounded-lg border border-primary/25 bg-primary/[0.07] px-2 sm:px-3 py-1 text-[10px] sm:text-[11px] font-semibold text-primary max-w-[calc(100%-1rem)] overflow-hidden"
        role="status"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
        <span className="truncate">PAPER · practice cash · real prices</span>
      </div>
    );
  }
  if (!isLive) return null;
  return (
    <div
      className="hidden sm:flex mx-2 sm:mx-4 md:mx-6 mb-1 items-center justify-center gap-1.5 sm:gap-2 rounded-lg border border-warning/40 bg-gradient-to-r from-warning/20 via-warning/12 to-warning/20 px-2 sm:px-3 py-1.5 text-[10px] sm:text-[11px] font-bold uppercase tracking-wide text-warning shadow-sm shadow-warning/10 max-w-[calc(100%-1rem)] overflow-hidden"
      role="status"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-warning animate-pulse shrink-0" />
      <span className="truncate">Live · real money · CLOB</span>
      <span className="h-1.5 w-1.5 rounded-full bg-warning animate-pulse shrink-0" />
    </div>
  );
}

const MODE_OPTIONS = [
  {
    id: "paper" as const,
    label: "Paper",
    hint: "Practice cash",
    detail: "Fake cash · real Polymarket prices",
    Icon: FlaskConical,
    aria: "Paper Trading",
  },
  {
    id: "live" as const,
    label: "Live",
    hint: "Real money",
    detail: "Real wallet · real CLOB orders",
    Icon: Zap,
    aria: "Live Trading",
  },
] as const;

/**
 * Compact top-bar Paper / Live switch (tablet + desktop).
 * Sliding pill · full labels · icons.
 */
export function ModeToggle(props?: { compact?: boolean }) {
  const compact = props?.compact ?? false;
  const { mode, setMode } = useTradingMode();
  const isLive = mode === "live";

  return (
    <div
      role="tablist"
      aria-label="Trading mode — Paper Trading or Live Trading"
      title="Switch between Paper Trading and Live Trading"
      className={cn(
        "relative inline-grid grid-cols-2 items-stretch shrink-0 rounded-full border p-0.5 shadow-sm transition-colors duration-300",
        compact ? "h-9 sm:h-10 w-[8.75rem] sm:w-[10.25rem]" : "h-10 w-[10.5rem]",
        isLive
          ? "border-warning/50 bg-warning/[0.08] ring-1 ring-warning/30 shadow-warning/10"
          : "border-primary/35 bg-primary/[0.06] ring-1 ring-primary/20",
      )}
    >
      {/* Sliding thumb */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-full shadow-md transition-all duration-300 ease-out",
          isLive
            ? "translate-x-[calc(100%+2px)] bg-warning shadow-warning/25"
            : "translate-x-0 bg-primary shadow-primary/20",
        )}
      />
      {MODE_OPTIONS.map((m) => {
        const active = mode === m.id;
        const Icon = m.Icon;
        return (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={m.aria}
            onClick={() => setMode(m.id)}
            className={cn(
              "relative z-10 inline-flex items-center justify-center gap-1 sm:gap-1.5 rounded-full",
              "px-1.5 sm:px-2 text-[11px] sm:text-xs font-bold font-display tracking-tight",
              "transition-colors duration-200 touch-manipulation select-none",
              active
                ? m.id === "paper"
                  ? "text-primary-foreground"
                  : "text-warning-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon
              className={cn(
                "h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0",
                active ? "opacity-100" : "opacity-70",
              )}
            />
            <span>{m.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Phone-first mode switch: full-width, large touch targets, clear labels.
 * Shown under the top bar on small screens only (desktop uses ModeToggle).
 */
export function MobileModeSwitch() {
  const { mode, setMode } = useTradingMode();
  const isLive = mode === "live";
  const active = MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];

  return (
    <div className="sm:hidden mx-2 mb-1 max-w-[calc(100%-1rem)]">
      <div
        role="tablist"
        aria-label="Trading mode — Paper or Live"
        className={cn(
          "relative rounded-2xl border p-1 shadow-md transition-colors duration-300",
          isLive
            ? "border-warning/45 bg-gradient-to-b from-warning/15 via-card/90 to-card/90 ring-1 ring-warning/25 shadow-warning/10"
            : "border-primary/30 bg-gradient-to-b from-primary/10 via-card/90 to-card/90 ring-1 ring-primary/15",
        )}
      >
        <div className="relative grid grid-cols-2 gap-1">
          {/* Sliding highlight */}
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute inset-y-0 left-0 w-1/2 rounded-xl transition-all duration-300 ease-out shadow-md",
              isLive
                ? "translate-x-full bg-warning shadow-warning/30"
                : "translate-x-0 bg-primary shadow-primary/25",
            )}
          />
          {MODE_OPTIONS.map((m) => {
            const selected = mode === m.id;
            const Icon = m.Icon;
            return (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-label={m.aria}
                onClick={() => setMode(m.id)}
                className={cn(
                  "relative z-10 flex min-h-[2.75rem] flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-2",
                  "touch-manipulation select-none transition-colors duration-200",
                  selected
                    ? m.id === "paper"
                      ? "text-primary-foreground"
                      : "text-warning-foreground"
                    : "text-muted-foreground active:bg-muted/30",
                )}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="text-[13px] font-bold font-display leading-none tracking-tight">
                    {m.label}
                  </span>
                  {selected && (
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        m.id === "live" ? "bg-warning-foreground/90 animate-pulse" : "bg-primary-foreground/90",
                      )}
                    />
                  )}
                </span>
                <span
                  className={cn(
                    "text-[9px] font-semibold uppercase tracking-wider leading-none",
                    selected ? "opacity-85" : "opacity-60",
                  )}
                >
                  {m.hint}
                </span>
              </button>
            );
          })}
        </div>

        {/* Active mode caption */}
        <div
          className={cn(
            "mt-1 flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[10px] font-medium leading-none",
            isLive
              ? "bg-warning/10 text-warning"
              : "bg-primary/10 text-primary",
          )}
          role="status"
        >
          <span
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              isLive ? "bg-warning animate-pulse" : "bg-primary",
            )}
          />
          <span className="truncate">{active.detail}</span>
        </div>
      </div>
    </div>
  );
}
