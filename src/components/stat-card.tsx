import { ArrowDownRight, ArrowUpRight, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function StatCard({
  label,
  value,
  delta,
  hint,
  icon: Icon,
  tone = "default",
  compact = false,
}: {
  label: string;
  value: string;
  delta?: number;
  hint?: string;
  icon?: LucideIcon;
  tone?: "default" | "success" | "danger";
  compact?: boolean;
}) {
  const positive = (delta ?? 0) >= 0;
  return (
    <div className={cn("glass rounded-2xl relative overflow-hidden", compact ? "p-3" : "p-5")}>
      <div
        className={cn(
          "absolute -right-10 -top-10 rounded-full blur-3xl opacity-40",
          compact ? "h-20 w-20" : "h-32 w-32",
          tone === "success" && "bg-success/30",
          tone === "danger" && "bg-destructive/30",
          tone === "default" && "bg-primary/25",
        )}
      />
      <div className={cn("flex items-center gap-1.5 uppercase tracking-wider text-muted-foreground font-display font-medium", compact ? "text-[10px]" : "text-[11px]")}>
        {Icon && <Icon className={cn("shrink-0", compact ? "h-3 w-3" : "h-3.5 w-3.5")} />}
        <span className="truncate">{label}</span>
      </div>
      <div className={cn("flex items-baseline", compact ? "mt-1 gap-2" : "mt-3 gap-3")}>
        <div className={cn("font-num tracking-tight", compact ? "text-xl" : "text-3xl")}>{value}</div>
        {typeof delta === "number" && (
          <div
            className={cn(
              "flex items-center gap-0.5 text-xs font-medium font-num",
              positive ? "text-success" : "text-destructive",
            )}
          >
            {positive ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
            {positive ? "+" : ""}
            {delta.toFixed(2)}%
          </div>
        )}
      </div>
      {hint && <div className={cn("text-muted-foreground font-body", compact ? "text-[10px] mt-0.5" : "text-xs mt-1")}>{hint}</div>}
    </div>
  );
}

export function PanelCard({
  title,
  subtitle,
  right,
  children,
  className,
}: {
  title?: string;
  subtitle?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("glass rounded-2xl p-5", className)}>
      {(title || right) && (
        <header className="mb-4 flex items-start justify-between gap-3">
          <div>
            {title && <h2 className="text-sm font-semibold tracking-tight font-display">{title}</h2>}
            {subtitle && <p className="text-xs text-muted-foreground mt-0.5 font-body">{subtitle}</p>}
          </div>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}
