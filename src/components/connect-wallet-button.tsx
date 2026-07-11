import { useEffect, useState } from "react";
import { useAccount, useConnect, useDisconnect, useSignMessage, useSwitchChain } from "wagmi";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, LogOut, AlertTriangle } from "lucide-react";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import { toast } from "sonner";
import { POLYGON_CHAIN_ID } from "@/lib/wagmi";
import { buildSiweMessage, getWalletNonce, verifyAndSaveWallet, disconnectLinkedWallet } from "@/lib/wallet-link.functions";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

function short(addr?: string | null) {
  if (!addr) return "";
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function ConnectWalletButton({ compact = false }: { compact?: boolean }) {
  const { address, isConnected, chainId } = useAccount();
  const { connectors, connect, isPending: connecting } = useConnect();
  const { disconnectAsync } = useDisconnect();
  const { signMessageAsync, isPending: signing } = useSignMessage();
  const { switchChainAsync } = useSwitchChain();
  const qc = useQueryClient();

  const getNonce = useServerFn(getWalletNonce);
  const verify = useServerFn(verifyAndSaveWallet);
  const serverDisconnect = useServerFn(disconnectLinkedWallet);

  const [busy, setBusy] = useState(false);

  // Load the linked address from the profile so the UI reflects what's verified server-side.
  const linkedQ = useQuery({
    queryKey: ["profile.wallet"],
    queryFn: async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return null;
      const { data, error } = await supabase
        .from("profiles")
        .select("wallet_address, wallet_verified_at")
        .eq("id", user.id)
        .maybeSingle();
      if (error) return null;
      return data;
    },
  });
  const linkedAddress = linkedQ.data?.wallet_address ?? null;

  const wrongChain = isConnected && chainId !== POLYGON_CHAIN_ID;
  const needsLink =
    isConnected &&
    !wrongChain &&
    address &&
    linkedAddress &&
    linkedAddress.toLowerCase() !== address.toLowerCase();
  const needsFirstLink = isConnected && !wrongChain && address && !linkedAddress;

  // Auto-prompt SIWE once on first connect (kept passive — only fire once per session per address)
  const [autoPromptedFor, setAutoPromptedFor] = useState<string | null>(null);
  useEffect(() => {
    if (needsFirstLink && address && autoPromptedFor !== address) {
      setAutoPromptedFor(address);
      // microtask so the connect button isn't still resolving
      queueMicrotask(() => { void handleVerify(); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsFirstLink, address]);

  async function handleConnect() {
    const injected = connectors.find((c) => c.id === "injected") ?? connectors[0];
    if (!injected) {
      toast.error("No wallet detected. Install MetaMask or another injected wallet.");
      return;
    }
    try {
      await connect({ connector: injected, chainId: POLYGON_CHAIN_ID });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to connect wallet");
    }
  }

  async function handleSwitch() {
    try {
      await switchChainAsync({ chainId: POLYGON_CHAIN_ID });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to switch network");
    }
  }

  async function handleVerify() {
    if (!address) return;
    setBusy(true);
    try {
      const { nonce, issuedAt } = await getNonce();
      const domain = typeof window !== "undefined" ? window.location.host : "polygons.lovable.app";
      const message = buildSiweMessage({ address, nonce, issuedAt, domain });
      const signature = await signMessageAsync({ message });
      await verify({ data: { address, signature, nonce, issuedAt, domain } });
      await qc.invalidateQueries({ queryKey: ["profile.wallet"] });
      toast.success("Wallet linked");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not link wallet");
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    try {
      await disconnectAsync();
      await serverDisconnect();
      await qc.invalidateQueries({ queryKey: ["profile.wallet"] });
      toast.success("Wallet disconnected");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to disconnect");
    }
  }

  // ---- render ----
  if (!isConnected) {
    return (
      <button
        onClick={handleConnect}
        disabled={connecting}
        className={cn(
          "inline-flex items-center gap-2 rounded-full glass px-3 py-1.5 text-xs font-medium hover:bg-accent/40",
          compact && "px-2.5",
        )}
        title="Connect Polygon wallet"
      >
        {connecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CustomWalletIcon className="h-3.5 w-3.5" />}
        <span>{compact ? "Connect" : "Connect wallet"}</span>
      </button>
    );
  }

  if (wrongChain) {
    return (
      <button
        onClick={handleSwitch}
        className="inline-flex items-center gap-2 rounded-full bg-destructive/15 px-3 py-1.5 text-xs font-medium text-destructive ring-1 ring-destructive/30 hover:bg-destructive/20"
      >
        <AlertTriangle className="h-3.5 w-3.5" />
        Switch to Polygon
      </button>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          className={cn(
            "inline-flex items-center gap-2 rounded-full glass px-3 py-1.5 text-xs font-medium hover:bg-accent/40",
            (needsLink || needsFirstLink) && "ring-1 ring-warning/40",
          )}
        >
          <span
            className={cn(
              "h-2 w-2 rounded-full",
              linkedAddress && address && linkedAddress.toLowerCase() === address.toLowerCase()
                ? "bg-success"
                : "bg-warning",
            )}
          />
          <span className="font-mono">{short(address)}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-[11px] text-muted-foreground">
          Polygon · chain 137
        </DropdownMenuLabel>
        <DropdownMenuItem disabled className="font-mono text-xs">
          {address}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {(needsFirstLink || needsLink) && (
          <DropdownMenuItem onClick={handleVerify} disabled={busy || signing}>
            {busy || signing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin mr-2" />
            ) : (
              <CustomWalletIcon className="h-3.5 w-3.5 mr-2" />
            )}
            {needsLink ? "Re-link this wallet to your account" : "Sign to link wallet"}
          </DropdownMenuItem>
        )}
        {linkedAddress && address && linkedAddress.toLowerCase() === address.toLowerCase() && (
          <DropdownMenuItem disabled>
            <span className="text-xs text-success">✓ Linked &amp; verified</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={handleDisconnect} className="text-destructive focus:text-destructive">
          <LogOut className="h-3.5 w-3.5 mr-2" />
          Disconnect
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
