import type { SVGProps } from "react";
import { cn } from "@/lib/utils";
import walletIconUrl from "@/assets/wallet-icon.svg";

type IconProps = SVGProps<SVGSVGElement> & { className?: string };

/**
 * Brand wallet mark — filled SVG, inherits `currentColor`.
 * Use everywhere wallets / balances appear instead of Lucide Wallet.
 */
export function CustomWalletIcon({ className, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 512 512"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      className={cn("shrink-0", className)}
      {...props}
    >
      <path d="m81.92 102c26.21-4.12 133.76-8.75 174.08-8.16 34.68-.33 119.07 2.6 158.7 6.51-12.65-35.76-44.88-64.23-81.58-68.93-25.81-3.22-61-5.86-109.19-5.2s-83.44 4.38-109.33 8.29c-42.76 6.74-81 44.36-88.3 87.43-.18 1.08-.36 2.31-.56 3.65 16.4-12.19 35.66-20.73 56.18-23.59z" />
      <path d="m507.75 202.71c-4.88-38.07-38.79-70.28-78.48-75.55-69.93-6.93-173.27-7.51-173.27-7.26-44.69-.46-149.31 3.8-173.27 7.26-24.27 3.12-46.2 16.51-60.87 34.92-9.37 11.8-15.73 25.68-17.6 40.6-2.84 23-5.09 54.46-3.95 97.48s5.17 74.52 9.2 97.62c7 38.21 41.33 71.77 79.59 78.2 23.17 4.45 123.9 10.59 166.9 9.81 43 .78 143.73-5.36 166.91-9.78 38.26-6.43 72.64-40 79.59-78.2 4-23.1 8-54.61 9.2-97.62s-1.11-74.46-3.95-97.48zm-85.09 135.6a35.46 35.46 0 1 1 35.46-35.45 35.45 35.45 0 0 1 -35.46 35.45z" />
    </svg>
  );
}

/**
 * White-on-colored well (header balance pill, solid primary/warning buttons).
 * Uses the SVG asset with invert so it stays white on any brand color.
 */
export function CustomWalletIconImg({
  className,
  alt = "",
}: {
  className?: string;
  alt?: string;
}) {
  return (
    <img
      src={walletIconUrl}
      alt={alt}
      className={cn("shrink-0", className)}
      style={{ filter: "brightness(0) invert(1)" }}
      draggable={false}
    />
  );
}

/** Re-export asset URL for rare cases that need the raw file. */
export { walletIconUrl };
