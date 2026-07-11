// src/hooks/use-trading-mode.tsx
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState
} from "react";
import { jsx, jsxs } from "react/jsx-runtime";
var TradingModeContext = createContext(null);
var STORAGE_KEY = "trading-mode-v2";
var DEFAULT_MODE = "live";
function readStoredMode() {
  if (typeof window === "undefined") return DEFAULT_MODE;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "paper" || saved === "live") return saved;
  } catch {
  }
  return DEFAULT_MODE;
}
function TradingModeProvider({ children }) {
  const [mode, setModeState] = useState(readStoredMode);
  const setMode = useCallback((m) => {
    setModeState(m);
    try {
      localStorage.setItem(STORAGE_KEY, m);
    } catch {
    }
  }, []);
  const value = useMemo(
    () => ({ mode, setMode, isPaper: mode === "paper", isLive: mode === "live" }),
    [mode, setMode]
  );
  return /* @__PURE__ */ jsx(TradingModeContext.Provider, { value, children });
}
function useTradingMode() {
  const ctx = useContext(TradingModeContext);
  if (!ctx) throw new Error("useTradingMode must be used inside TradingModeProvider");
  return ctx;
}
function ModeBadge({ mode, className = "" }) {
  const isPaper = mode === "paper";
  return /* @__PURE__ */ jsxs(
    "span",
    {
      className: "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ring-1 " + (isPaper ? "bg-primary/10 text-primary ring-primary/30" : "bg-warning/10 text-warning ring-warning/40") + " " + className,
      title: isPaper ? "Paper trading data \u2014 simulated against real Polymarket book" : "Live trading data \u2014 real on-chain orders",
      children: [
        /* @__PURE__ */ jsx("span", { className: "h-1.5 w-1.5 rounded-full " + (isPaper ? "bg-primary" : "bg-warning") }),
        isPaper ? "Paper" : "Live"
      ]
    }
  );
}
function ModeToggle(props) {
  const compact = props?.compact ?? false;
  const { mode, setMode } = useTradingMode();
  return /* @__PURE__ */ jsx(
    "div",
    {
      role: "tablist",
      "aria-label": "Trading mode \u2014 Paper Trading or Live Trading",
      title: "Switch between Paper Trading and Live Trading",
      className: compact ? "inline-flex items-center gap-0.5 rounded-full border border-border/60 bg-background/50 p-0.5" : "inline-flex items-center gap-1 rounded-full border border-border bg-card p-1 shadow-sm",
      children: [
        { id: "paper", label: "Paper Trading", short: "Paper" },
        { id: "live", label: "Live Trading", short: "Live" }
      ].map((m) => {
        const active = mode === m.id;
        const isPaper = m.id === "paper";
        return /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": active,
            "aria-label": m.id === "paper" ? "Paper Trading" : "Live Trading",
            onClick: () => setMode(m.id),
            className: "inline-flex items-center gap-1.5 rounded-full font-semibold transition " + (compact ? "px-2.5 py-1 text-[11px]" : "px-3 py-1.5 text-xs") + " " + (active ? isPaper ? "bg-primary text-primary-foreground shadow" : "bg-warning text-warning-foreground shadow" : "text-muted-foreground hover:text-foreground"),
            children: [
              /* @__PURE__ */ jsx(
                "span",
                {
                  className: "h-1.5 w-1.5 rounded-full " + (active ? "bg-primary-foreground/80" : isPaper ? "bg-primary/60" : "bg-warning/60")
                }
              ),
              /* @__PURE__ */ jsx("span", { className: "sm:hidden", children: m.short }),
              /* @__PURE__ */ jsx("span", { className: "hidden sm:inline", children: m.label })
            ]
          },
          m.id
        );
      })
    }
  );
}
export {
  ModeBadge,
  ModeToggle,
  TradingModeProvider,
  useTradingMode
};
