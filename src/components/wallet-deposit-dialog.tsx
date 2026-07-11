import { useEffect, useMemo, useState } from "react";
import { Check, Copy, ExternalLink, ShieldAlert, Zap } from "lucide-react";
import QRCode from "qrcode";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { CHAIN_LIST, CHAINS, type ChainKey, explorerAddress } from "@/lib/chains";
import { CASH_SYMBOL } from "@/lib/currency";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

type Props = {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  address: string;
  label: string;
};

const CHAIN_ACCENT: Record<string, string> = {
  polygon: "from-[#8247e5] to-[#a06bff]",
  ethereum: "from-[#627eea] to-[#8ea4ff]",
  base: "from-[#0052ff] to-[#3b82f6]",
  arbitrum: "from-[#2d3a55] to-[#28a0f0]",
  optimism: "from-[#ff0420] to-[#ff6b6b]",
};

export function WalletDepositDialog({ open, onOpenChange, address, label }: Props) {
  // Polymarket lives on Polygon — default always Polygon + pUSD
  const [chain, setChain] = useState<ChainKey>("polygon");
  const [qr, setQr] = useState<string>("");
  const [copied, setCopied] = useState<string | null>(null);

  const cfg = CHAINS[chain];
  const isPolygon = chain === "polygon";
  const primaryToken = isPolygon && cfg.pUsd ? cfg.pUsd : cfg.usdc;
  const primarySymbol = isPolygon ? CASH_SYMBOL : "USDC";

  const uri = useMemo(
    () => `ethereum:${primaryToken}@${cfg.chainId}/transfer?address=${address}`,
    [cfg.chainId, primaryToken, address],
  );

  useEffect(() => {
    if (!open) return;
    QRCode.toDataURL(uri, {
      width: 240, margin: 1,
      color: { dark: "#0a0a0a", light: "#ffffff" },
      errorCorrectionLevel: "M",
    }).then(setQr).catch(() => setQr(""));
  }, [open, uri]);

  function copy(text: string, what: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(what);
      toast.success(`${what} copied`);
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 1500);
    });
  }

  const short = `${address.slice(0, 6)}…${address.slice(-4)}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-0 overflow-hidden gap-0">
        <div className={cn(
          "relative px-6 pt-6 pb-5 bg-gradient-to-br text-white",
          CHAIN_ACCENT[chain] ?? "from-primary to-primary",
        )}>
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(255,255,255,0.18),transparent_60%)] pointer-events-none" />
          <DialogHeader className="relative space-y-1">
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.18em] text-white/80 font-medium">
              <Zap className="h-3 w-3" /> Receive {primarySymbol}
            </div>
            <DialogTitle className="text-xl text-white">{label}</DialogTitle>
            <DialogDescription className="text-white/80 text-xs font-mono">
              {short}
            </DialogDescription>
          </DialogHeader>
        </div>

        <div className="px-6 py-5 space-y-5">
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Network</span>
              <span className="text-[11px] text-muted-foreground">
                ~{cfg.confirmations} confs • {cfg.name}
              </span>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
              {CHAIN_LIST.map((c) => {
                const active = c.key === chain;
                return (
                  <button
                    key={c.key}
                    onClick={() => setChain(c.key)}
                    className={cn(
                      "h-9 rounded-md text-xs font-medium ring-1 transition-colors px-2 truncate",
                      active
                        ? "bg-primary/15 text-primary ring-primary/40"
                        : "bg-muted/40 text-muted-foreground ring-border hover:bg-muted/60",
                    )}
                  >
                    {c.name}
                    {c.key === "polygon" ? " ★" : ""}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-4 items-start">
            <div className="mx-auto sm:mx-0 rounded-xl bg-white p-2.5 ring-1 ring-border shadow-sm">
              {qr ? (
                <img src={qr} alt={`${primarySymbol} deposit QR`} className="block h-[140px] w-[140px]" />
              ) : (
                <div className="h-[140px] w-[140px] bg-muted animate-pulse rounded-md" />
              )}
            </div>

            <div className="space-y-2 min-w-0">
              <div className="space-y-1">
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Your address</div>
                <button
                  onClick={() => copy(address, "Address")}
                  className="group w-full text-left rounded-md bg-muted/40 hover:bg-muted/60 ring-1 ring-border px-3 py-2 font-mono text-[11px] break-all flex items-center justify-between gap-2 transition-colors"
                >
                  <span className="truncate">{address}</span>
                  <span className="shrink-0 text-muted-foreground group-hover:text-foreground">
                    {copied === "Address" ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                  </span>
                </button>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] uppercase tracking-wider text-primary font-semibold">
                  {primarySymbol} contract (main)
                </div>
                <button
                  onClick={() => copy(primaryToken, primarySymbol)}
                  className="group w-full text-left rounded-md bg-primary/10 hover:bg-primary/15 ring-1 ring-primary/30 px-3 py-2 font-mono text-[11px] break-all flex items-center justify-between gap-2 transition-colors"
                >
                  <span className="truncate">{primaryToken}</span>
                  <span className="shrink-0 text-primary">
                    {copied === primarySymbol ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                  </span>
                </button>
              </div>

              {isPolygon && (
                <div className="space-y-1 opacity-80">
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                    Optional: native USDC also credits ledger
                  </div>
                  <button
                    onClick={() => copy("0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "USDC")}
                    className="group w-full text-left rounded-md bg-muted/40 hover:bg-muted/60 ring-1 ring-border px-3 py-2 font-mono text-[11px] break-all flex items-center justify-between gap-2 transition-colors"
                  >
                    <span className="truncate">0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359</span>
                    <span className="shrink-0 text-muted-foreground group-hover:text-foreground">
                      {copied === "USDC" ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                    </span>
                  </button>
                </div>
              )}

              <a
                href={explorerAddress(chain, address)}
                target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline pt-0.5"
              >
                View on {cfg.name} explorer <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          <div className="rounded-lg bg-primary/10 ring-1 ring-primary/30 px-3 py-2.5 flex gap-2.5">
            <ShieldAlert className="h-4 w-4 text-primary shrink-0 mt-0.5" />
            <div className="text-[11px] text-foreground leading-relaxed">
              {isPolygon ? (
                <>
                  <div className="font-semibold mb-0.5 text-primary">Main balance = pUSD</div>
                  Send <strong>pUSD</strong> on Polygon. It is Polymarket’s CLOB V2 collateral and the app’s main cash.
                  Native USDC / USDC.e still credit the same ledger after sync if you send them.
                </>
              ) : (
                <>
                  <div className="font-semibold mb-0.5">Send USDC on {cfg.name}</div>
                  For Polymarket live trading, switch to <strong>Polygon</strong> and deposit <strong>pUSD</strong>.
                </>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Close</Button>
            <Button size="sm" onClick={() => copy(address, "Address")} className="gap-1.5">
              {copied === "Address" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              Copy address
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
