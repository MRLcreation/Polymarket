// Safe remote image — broken/missing URLs show a clean fallback (no red X / empty box).
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Normalize Polymarket / CDN URLs for the browser. */
export function normalizeImageUrl(src?: string | null): string | null {
  if (src == null) return null;
  const s = String(src).trim();
  if (!s || s === "null" || s === "undefined") return null;
  // Protocol-relative
  if (s.startsWith("//")) return `https:${s}`;
  // Upgrade http → https to avoid mixed-content blocks
  if (s.startsWith("http://")) return `https://${s.slice(7)}`;
  if (s.startsWith("https://") || s.startsWith("data:") || s.startsWith("blob:")) return s;
  // Relative path — leave as-is (local assets)
  if (s.startsWith("/")) return s;
  return s;
}

type SafeImageProps = {
  src?: string | null;
  alt?: string;
  className?: string;
  /** Wrapper classes when showing fallback */
  fallbackClassName?: string;
  fallback?: ReactNode;
  loading?: "lazy" | "eager";
  referrerPolicy?: "no-referrer" | "origin" | "strict-origin-when-cross-origin" | "no-referrer-when-downgrade";
};

/**
 * Renders an <img> with onError → fallback. Use for Polymarket market/event images.
 */
export function SafeImage({
  src,
  alt = "",
  className,
  fallbackClassName,
  fallback,
  loading = "lazy",
  referrerPolicy = "no-referrer",
}: SafeImageProps) {
  const url = normalizeImageUrl(src);
  const [failed, setFailed] = useState(false);

  if (!url || failed) {
    return (
      <div
        className={cn(
          "grid place-items-center bg-muted/40 text-muted-foreground",
          fallbackClassName ?? className,
        )}
        aria-hidden={fallback ? undefined : true}
      >
        {fallback ?? (
          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5 opacity-50"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <circle cx="8.5" cy="10" r="1.5" />
            <path d="M21 16l-5-5-4 4-2-2-5 5" />
          </svg>
        )}
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={alt}
      loading={loading}
      decoding="async"
      referrerPolicy={referrerPolicy}
      className={className}
      onError={() => setFailed(true)}
    />
  );
}
