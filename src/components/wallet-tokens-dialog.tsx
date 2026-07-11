// Wallet token balance dialog with built-in "Swap to USDT" flow via LiFi.
// - Balances come from a server function (multicall on Polygon, Ethereum, Base).
// - Swap quote is fetched directly from li.quest (no API key required).
// - User signs approval (if needed) + swap tx in their connected injected wallet.
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAccount, useConnect, useSwitchChain, useWalletClient, usePublicClient } from "wagmi";
import { injected } from "wagmi/connectors";
import { erc20Abi, formatUnits, parseUnits, type Address, type Hex } from "viem";
import { ArrowRight, ExternalLink, Loader2, RefreshCw, X } from "lucide-react";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { getWalletTokens } from "@/lib/wallet-tokens.functions";
import {
  CHAIN_META,
  USDT_BY_CHAIN,
  NATIVE_PSEUDO_ADDRESS,
  type ChainId,
  type TokenBalance,
} from "@/lib/token-registry";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  walletAddress: string | null | undefined;
  walletLabel?: string | null;
};

type LifiQuote = {
  transactionRequest: {
    to: Address;
    data: Hex;
    value: string; // hex or decimal string
    chainId: number;
    gasPrice?: string;
    gasLimit?: string;
  };
  estimate: {
    approvalAddress: Address;
    fromAmount: string;
    toAmount: string;
    toAmountMin: string;
    executionDuration: number;
  };
  action: {
    fromToken: { decimals: number; symbol: string };
    toToken: { decimals: number; symbol: string };
  };
};

function fmtBalance(formatted: string): string {
  const n = Number(formatted);
  if (!isFinite(n) || n === 0) return "0";
  if (n < 0.0001) return n.toExponential(2);
  if (n < 1) return n.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  if (n < 1000) return n.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function WalletTokensDialog({ open, onOpenChange, walletAddress, walletLabel }: Props) {
  const fetchTokens = useServerFn(getWalletTokens);
  const qc = useQueryClient();

  const balancesQ = useQuery({
    queryKey: ["wallet-tokens", walletAddress],
    queryFn: () => fetchTokens({ data: { address: walletAddress! } }),
    enabled: open && !!walletAddress,
    staleTime: 15_000,
  });

  const [swapToken, setSwapToken] = useState<TokenBalance | null>(null);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) setSwapToken(null); onOpenChange(v); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CustomWalletIcon className="h-4 w-4 text-primary" />
            {swapToken ? `Swap ${swapToken.symbol} → USDT` : "Wallet tokens"}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs">
            {walletLabel ? `${walletLabel} • ` : ""}
            {walletAddress ? `${walletAddress.slice(0, 8)}…${walletAddress.slice(-6)}` : "—"}
          </DialogDescription>
        </DialogHeader>

        {swapToken ? (
          <SwapPanel
            token={swapToken}
            walletAddress={walletAddress!}
            onBack={() => setSwapToken(null)}
            onDone={() => {
              setSwapToken(null);
              qc.invalidateQueries({ queryKey: ["wallet-tokens", walletAddress] });
            }}
          />
        ) : (
          <BalancesList
            data={balancesQ.data?.tokens ?? []}
            loading={balancesQ.isLoading}
            error={balancesQ.error as Error | null}
            onRefresh={() => balancesQ.refetch()}
            isRefetching={balancesQ.isFetching}
            onSwap={(t) => setSwapToken(t)}
            walletAddress={walletAddress ?? ""}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function BalancesList({
  data, loading, error, onRefresh, isRefetching, onSwap, walletAddress,
}: {
  data: TokenBalance[];
  loading: boolean;
  error: Error | null;
  onRefresh: () => void;
  isRefetching: boolean;
  onSwap: (t: TokenBalance) => void;
  walletAddress: string;
}) {
  const grouped = useMemo(() => {
    const g: Record<number, TokenBalance[]> = {};
    for (const t of data) (g[t.chainId] ||= []).push(t);
    // Within a chain, show non-zero first then by symbol.
    Object.values(g).forEach((list) =>
      list.sort((a, b) => (Number(b.formatted) - Number(a.formatted)) || a.symbol.localeCompare(b.symbol)),
    );
    return g;
  }, [data]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-end">
        <Button size="sm" variant="ghost" onClick={onRefresh} disabled={isRefetching} className="h-7 gap-1.5 text-xs">
          <RefreshCw className={cn("h-3 w-3", isRefetching && "animate-spin")} /> Refresh
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-10 text-sm text-muted-foreground gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Reading on-chain balances…
        </div>
      ) : error ? (
        <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error.message}</div>
      ) : (
        <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
          {Object.entries(grouped).map(([cidStr, tokens]) => {
            const cid = Number(cidStr) as ChainId;
            const meta = CHAIN_META[cid];
            return (
              <div key={cid} className="rounded-lg ring-1 ring-border/60 overflow-hidden">
                <div className="px-3 py-1.5 bg-muted/40 flex items-center justify-between">
                  <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">{meta.name}</span>
                  {walletAddress && (
                    <a
                      href={`${meta.explorer}/address/${walletAddress}${cid === 137 ? "#tokentxns" : "#tokens"}`}
                      target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[10px] text-primary hover:underline"
                    >
                      View all tokens <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  )}
                </div>
                <div className="divide-y divide-border/40">
                  {tokens.map((t) => {
                    const isUsdt = t.address?.toLowerCase() === USDT_BY_CHAIN[cid].toLowerCase();
                    const zero = Number(t.formatted) === 0;
                    const tokenUrl = t.isNative
                      ? `${meta.explorer}/address/${walletAddress}${cid === 137 ? "#tokentxns" : "#tokens"}`
                      : `${meta.explorer}/token/${t.address}?a=${walletAddress}`;
                    return (
                      <div key={`${cid}-${t.symbol}`} className="flex items-center gap-3 px-3 py-2">
                        <div className="h-7 w-7 grid place-items-center rounded-full bg-primary/10 text-primary text-[11px] font-bold">
                          {t.symbol.slice(0, 3)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium truncate">{t.symbol}</div>
                          <div className="text-[11px] text-muted-foreground truncate">
                            {t.name}
                            <a
                              href={tokenUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="ml-1.5 inline-flex items-center align-middle text-primary hover:underline"
                              title="View token on explorer"
                            >
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          </div>
                        </div>
                        <div className="text-right">
                          <div className={cn("text-sm font-num tabular-nums", zero && "text-muted-foreground")}>
                            {fmtBalance(t.formatted)}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant={isUsdt ? "ghost" : "secondary"}
                          disabled={zero || isUsdt}
                          onClick={() => onSwap(t)}
                          title={isUsdt ? "Already USDT" : `Swap ${t.symbol} to USDT`}
                          className="h-7 text-[11px] gap-1"
                        >
                          {isUsdt ? "USDT" : (<>Swap <ArrowRight className="h-3 w-3" /> USDT</>)}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SwapPanel({
  token, walletAddress, onBack, onDone,
}: {
  token: TokenBalance;
  walletAddress: string;
  onBack: () => void;
  onDone: () => void;
}) {
  const chainId = token.chainId;
  const usdtAddress = USDT_BY_CHAIN[chainId];
  const { address: connectedAddr, chainId: connectedChain, isConnected } = useAccount();
  const { connectAsync, isPending: connecting } = useConnect();
  const { switchChainAsync, isPending: switching } = useSwitchChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId });

  const [amount, setAmount] = useState(token.formatted);
  const [quote, setQuote] = useState<LifiQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [txHash, setTxHash] = useState<Hex | null>(null);

  const sameWallet = !!connectedAddr && connectedAddr.toLowerCase() === walletAddress.toLowerCase();

  // Auto-quote whenever a valid amount changes (debounced).
  useEffect(() => {
    setQuote(null); setQuoteError(null);
    const v = Number(amount);
    if (!v || v <= 0) return;
    const fromBn = parseUnits(amount as `${number}`, token.decimals);
    if (fromBn > BigInt(token.raw)) { setQuoteError("Amount exceeds balance"); return; }
    const fromTokenParam = token.isNative ? NATIVE_PSEUDO_ADDRESS : token.address!;
    const t = setTimeout(async () => {
      setQuoting(true);
      try {
        const url = new URL("https://li.quest/v1/quote");
        url.searchParams.set("fromChain", String(chainId));
        url.searchParams.set("toChain", String(chainId));
        url.searchParams.set("fromToken", fromTokenParam);
        url.searchParams.set("toToken", usdtAddress);
        url.searchParams.set("fromAmount", fromBn.toString());
        url.searchParams.set("fromAddress", walletAddress);
        url.searchParams.set("slippage", "0.005");
        const res = await fetch(url.toString());
        const json = await res.json();
        if (!res.ok) throw new Error(json?.message || `Quote failed (${res.status})`);
        setQuote(json as LifiQuote);
      } catch (e: any) {
        setQuoteError(e?.message ?? "Quote failed");
      } finally { setQuoting(false); }
    }, 500);
    return () => clearTimeout(t);
  }, [amount, chainId, token.address, token.decimals, token.isNative, token.raw, usdtAddress, walletAddress]);

  async function execute() {
    if (!quote) return;
    setBusy(true); setTxHash(null);
    try {
      if (!isConnected) await connectAsync({ connector: injected() });
      if (connectedChain !== chainId) await switchChainAsync({ chainId });
      if (!walletClient || !publicClient) throw new Error("Wallet not ready");
      if (connectedAddr?.toLowerCase() !== walletAddress.toLowerCase()) {
        throw new Error(`Connect ${walletAddress.slice(0, 6)}…${walletAddress.slice(-4)} in your browser wallet`);
      }
      const fromBn = parseUnits(amount as `${number}`, token.decimals);

      // ERC-20 approval if required.
      if (!token.isNative) {
        const allowance = await publicClient.readContract({
          address: token.address as Address,
          abi: erc20Abi,
          functionName: "allowance",
          args: [walletAddress as Address, quote.estimate.approvalAddress],
        });
        if ((allowance as bigint) < fromBn) {
          toast.info("Approving token…");
          const approveHash = await walletClient.writeContract({
            address: token.address as Address,
            abi: erc20Abi,
            functionName: "approve",
            args: [quote.estimate.approvalAddress, fromBn],
            chain: undefined, account: walletClient.account,
          });
          await publicClient.waitForTransactionReceipt({ hash: approveHash });
        }
      }

      toast.info("Sending swap transaction…");
      const value = quote.transactionRequest.value
        ? BigInt(quote.transactionRequest.value)
        : 0n;
      const hash = await walletClient.sendTransaction({
        to: quote.transactionRequest.to,
        data: quote.transactionRequest.data,
        value,
        chain: undefined,
        account: walletClient.account,
      });
      setTxHash(hash);
      toast.success("Swap submitted");
      await publicClient.waitForTransactionReceipt({ hash });
      toast.success("Swap confirmed");
      onDone();
    } catch (e: any) {
      toast.error(e?.shortMessage ?? e?.message ?? "Swap failed");
    } finally { setBusy(false); }
  }

  const toAmount = quote
    ? formatUnits(BigInt(quote.estimate.toAmount), quote.action.toToken.decimals)
    : null;
  const toMin = quote
    ? formatUnits(BigInt(quote.estimate.toAmountMin), quote.action.toToken.decimals)
    : null;

  return (
    <div className="space-y-3">
      <Button size="sm" variant="ghost" onClick={onBack} className="h-7 text-xs gap-1 -ml-2">
        <X className="h-3 w-3" /> Back to balances
      </Button>

      <div className="rounded-lg ring-1 ring-border/60 p-3 space-y-2">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>From</span>
          <button
            type="button"
            className="hover:text-foreground"
            onClick={() => setAmount(token.formatted)}
          >
            Balance: <span className="font-num">{fmtBalance(token.formatted)}</span> {token.symbol}
          </button>
        </div>
        <div className="flex items-center gap-2">
          <Input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            className="font-num"
          />
          <span className="text-sm font-medium font-display w-16 text-right">{token.symbol}</span>
        </div>
        <div className="text-[11px] text-muted-foreground">{CHAIN_META[chainId].name}</div>
      </div>

      <div className="rounded-lg ring-1 ring-border/60 p-3 space-y-1">
        <div className="flex items-center justify-between text-xs text-muted-foreground"><span>To</span><span>USDT</span></div>
        <div className="text-lg font-num tabular-nums">
          {quoting ? <Loader2 className="h-4 w-4 animate-spin" /> : toAmount ? fmtBalance(toAmount) : "—"}
        </div>
        {toMin && (
          <div className="text-[11px] text-muted-foreground">
            Min received <span className="font-num">{fmtBalance(toMin)}</span> (0.5% slippage)
          </div>
        )}
        {quoteError && <div className="text-[11px] text-destructive">{quoteError}</div>}
      </div>

      {!sameWallet && isConnected && (
        <div className="rounded-md bg-warning/10 text-warning text-[11px] px-3 py-2">
          Your browser wallet is <span className="font-mono">{connectedAddr?.slice(0, 6)}…{connectedAddr?.slice(-4)}</span>.
          Switch to <span className="font-mono">{walletAddress.slice(0, 6)}…{walletAddress.slice(-4)}</span> to sign.
        </div>
      )}

      <Button
        className="w-full gap-2"
        disabled={!quote || quoting || busy || connecting || switching}
        onClick={execute}
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
        {!isConnected ? "Connect wallet & swap"
          : connectedChain !== chainId ? `Switch to ${CHAIN_META[chainId].name} & swap`
          : busy ? "Swapping…"
          : `Swap to USDT`}
      </Button>

      {txHash && (
        <a
          href={`${CHAIN_META[chainId].explorer}/tx/${txHash}`}
          target="_blank" rel="noreferrer"
          className="flex items-center justify-center gap-1 text-xs text-primary hover:underline"
        >
          View transaction <ExternalLink className="h-3 w-3" />
        </a>
      )}
    </div>
  );
}
