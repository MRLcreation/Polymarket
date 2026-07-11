// Card accents — only 3 chrome colors for a calm pro desk.
// primary · warning · slate  (+ success/danger only for PnL data, not shells)
import { cn } from "@/lib/utils";

export type CardAccent = "primary" | "warning" | "slate";

/** Map legacy names used around the app onto the 3-tone system */
export function normalizeAccent(
  accent: string | undefined | null,
): CardAccent {
  if (accent === "warning" || accent === "amber" || accent === "coral") return "warning";
  if (accent === "slate" || accent === "muted" || accent === "neutral") return "slate";
  // cyan, blue, mint, violet, sky, rose → primary (main brand tone)
  return "primary";
}

/** Border + soft fill — subtle, no neon wash */
export function cardShell(accent: CardAccent): string {
  switch (accent) {
    case "primary":
      return "border-primary/25 bg-card/90";
    case "warning":
      return "border-warning/30 bg-card/90";
    case "slate":
    default:
      return "border-border/60 bg-card/90";
  }
}

export function cardIcon(accent: CardAccent): string {
  switch (accent) {
    case "primary":
      return "bg-primary/12 text-primary ring-primary/25";
    case "warning":
      return "bg-warning/12 text-warning ring-warning/30";
    case "slate":
    default:
      return "bg-muted/60 text-muted-foreground ring-border/40";
  }
}

/** Minimal glow — almost none */
export function cardGlow(_accent: CardAccent): string {
  return "bg-transparent opacity-0";
}

export function cardTopLine(accent: CardAccent): string {
  switch (accent) {
    case "primary":
      return "from-primary/50 via-primary/15 to-transparent";
    case "warning":
      return "from-warning/50 via-warning/15 to-transparent";
    case "slate":
    default:
      return "from-border via-border/40 to-transparent";
  }
}

export function shell(accent: CardAccent | string, extra?: string) {
  const a = normalizeAccent(accent);
  return cn(
    "relative overflow-hidden rounded-2xl border shadow-sm",
    cardShell(a),
    extra,
  );
}
