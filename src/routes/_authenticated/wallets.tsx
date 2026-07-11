import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  Award,
  ChevronDown,
  ChevronUp,
  Coins,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Plus,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Stethoscope,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { explorerTx } from "@/lib/chains";
import { PageHeader } from "@/components/page-chrome";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  generateWallet as generateWalletFn,
  importWallet as importWalletFn,
  deleteWallet as deleteWalletFn,
  restoreWallet as restoreWalletFn,
  depositFunds,
  withdrawFunds,
  setWalletStatus,
  previewAddressOnchain,
  claimRewards as claimRewardsFn,
  withdrawOnchain as withdrawOnchainFn,
  claimRewardsOnchain as claimRewardsOnchainFn,
  revealWalletPrivateKey as revealWalletPrivateKeyFn,
  refreshOnchainBalances as refreshOnchainBalancesFn,
  reconcilePendingTxs as reconcilePendingTxsFn,
  scanMyDeposits as scanMyDepositsFn,
  listMyTransactions as listMyTransactionsFn,
  listMyActivity as listMyActivityFn,
  updateLiveClobConfig as updateLiveClobConfigFn,
} from "@/lib/wallet.functions";
import { listMyWallets as listMyWalletsFn } from "@/lib/portfolio.functions";
import { checkAmAdmin } from "@/lib/admin.functions";
import { privateKeyToAccount } from "viem/accounts";
import { isAddress } from "viem";
import { WalletDepositDialog } from "@/components/wallet-deposit-dialog";
import { WalletTokensDialog } from "@/components/wallet-tokens-dialog";
import { CustomWalletIconImg } from "@/components/icons/wallet-icon";
import type { LucideIcon } from "lucide-react";

/** White glyph for solid icon wells (matches LucideIcon shape for local KPI reuse). */
const CustomWalletIcon = (({ className }: { className?: string }) => (
  <CustomWalletIconImg className={className} />
)) as unknown as LucideIcon;

export const Route = createFileRoute("/_authenticated/wallets")({
  head: () => ({ meta: [{ title: "Wallets — Polymarket Liquidity Suite" }] }),
  component: WalletsPage,
});

function WalletsPage() {
  const qc = useQueryClient();
  const generateWallet = useServerFn(generateWalletFn);
  const importWallet = useServerFn(importWalletFn);
  const deleteWallet = useServerFn(deleteWalletFn);
  const restoreWallet = useServerFn(restoreWalletFn);
  const deposit = useServerFn(depositFunds);
  const withdraw = useServerFn(withdrawFunds);
  const withdrawChain = useServerFn(withdrawOnchainFn);
  const setStatus = useServerFn(setWalletStatus);
  const updateClobConfig = useServerFn(updateLiveClobConfigFn);

  const [clobWallet, setClobWallet] = useState<{
    id: string;
    label: string;
    address: string | null;
    funder_address?: string | null;
    signature_type?: number | null;
  } | null>(null);
  const [clobFunder, setClobFunder] = useState("");
  const [clobSig, setClobSig] = useState("3");
  /** Real vs Paper strip — rewards filtered to match */
  const [walletView, setWalletView] = useState<"live" | "paper">("live");

  useEffect(() => {
    if (!clobWallet) return;
    setClobFunder(clobWallet.funder_address ?? "");
    setClobSig(String(clobWallet.signature_type ?? 3));
  }, [clobWallet]);

  const clobMut = useMutation({
    mutationFn: () => {
      if (!clobWallet) throw new Error("No wallet");
      const funder = clobFunder.trim();
      return updateClobConfig({
        data: {
          wallet_id: clobWallet.id,
          funder_address: funder ? funder : null,
          signature_type: Number(clobSig),
        },
      });
    },
    onSuccess: () => {
      toast.success("Live CLOB config saved — restart Live bot if running");
      setClobWallet(null);
      void qc.invalidateQueries({ queryKey: ["wallets"] });
      void qc.invalidateQueries({ queryKey: ["live-trading-readiness"] });
    },
    onError: (e: Error) => {
      const msg = e.message ?? "Save failed";
      if (/funder_address|signature_type|missing/i.test(msg)) {
        toast.error("Database needs CLOB columns", {
          description:
            "Run scripts/fix-missing-database.sql (or supabase/migrations/20260710130000_live_clob_funder_columns.sql) in Supabase SQL Editor, then retry.",
          duration: 12_000,
        });
      } else {
        toast.error(msg);
      }
    },
  });

  const fetchWallets = useServerFn(listMyWalletsFn);
  const wallets = useQuery({
    queryKey: ["wallets"],
    queryFn: async () => {
      const rows = await fetchWallets({ data: {} });
      return Array.isArray(rows) ? rows : [];
    },
    retry: 1,
    staleTime: 5_000,
    placeholderData: (prev) => prev,
  });

  // ── On-chain sync + per-wallet diagnostics ──────────────────────────────
  // Periodically calls refreshOnchainBalances for every real (non-paper) wallet,
  // captures the raw RPC result for the diagnostics panel, then invalidates
  // the wallets query so balance_usdc renders the fresh number.
  const refreshOnchain = useServerFn(refreshOnchainBalancesFn);
  const reconcileTxs = useServerFn(reconcilePendingTxsFn);
  const scanDeposits = useServerFn(scanMyDepositsFn);
  type DiagEntry =
    | {
        ok: true;
        matic: string;
        usdc: string;
        pUsd?: string;
        usdcNative?: string;
        usdcBridged?: string;
        blockNumber: string;
        fetchedAt: string;
      }
    | { ok: false; error: string; fetchedAt: string };
  const [diag, setDiag] = useState<Record<string, DiagEntry>>({});
  const [syncing, setSyncing] = useState(false);
  const [lastSyncRunAt, setLastSyncRunAt] = useState<string | null>(null);
  const syncingRef = useRef(false);

  async function syncAllOnchain(
    targets: { id: string; address: string | null }[],
    opts?: { notify?: boolean },
  ) {
    if (syncingRef.current || targets.length === 0) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const results = await Promise.allSettled(
        targets.map((w) => refreshOnchain({ data: { wallet_id: w.id } })),
      );
      const now = new Date().toISOString();
      let totalPusd = 0;
      setDiag((prev) => {
        const next = { ...prev };
        results.forEach((r, i) => {
          const id = targets[i].id;
          if (r.status === "fulfilled") {
            const v = r.value as {
              matic: string;
              usdc: string;
              pUsd?: string;
              usdcNative?: string;
              usdcBridged?: string;
              blockNumber: string;
              fetchedAt: string;
            };
            const pUsd = v.pUsd ?? "0";
            totalPusd += Number(pUsd) || 0;
            next[id] = {
              ok: true,
              matic: v.matic,
              usdc: v.usdc,
              pUsd,
              usdcNative: v.usdcNative ?? "0",
              usdcBridged: v.usdcBridged ?? "0",
              blockNumber: v.blockNumber,
              fetchedAt: v.fetchedAt,
            };
          } else {
            next[id] = {
              ok: false,
              error: (r.reason as Error)?.message ?? "RPC error",
              fetchedAt: now,
            };
          }
        });
        return next;
      });
      setLastSyncRunAt(now);
      if (opts?.notify) {
        toast.success(
          totalPusd > 0
            ? `Synced · ${totalPusd.toLocaleString(undefined, { maximumFractionDigits: 4 })} pUSD on-chain`
            : "Synced · no pUSD found on these addresses",
        );
      }
      qc.invalidateQueries({ queryKey: ["wallets"] });
      // Confirm/fail any pending wallet_transactions whose receipts have landed
      try {
        const res = await reconcileTxs();
        if (res && (res.confirmed > 0 || res.failed > 0)) {
          qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
        }
      } catch {
        /* non-fatal */
      }
      // Pull in on-chain deposits (pUSD + USDC + USDC.e on Polygon)
      try {
        const dep = await scanDeposits({ data: { lookback_blocks: 20_000 } });
        if (dep && dep.credited > 0) {
          qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
          qc.invalidateQueries({ queryKey: ["wallets"] });
        }
      } catch {
        /* non-fatal */
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }

  // Initial sync + every 30s while the page is visible.
  useEffect(() => {
    if (!wallets.data) return;
    const real = wallets.data.filter((w) => !w.paper_mode && w.address);
    if (real.length === 0) return;
    syncAllOnchain(real);
    const iv = setInterval(() => {
      if (document.visibilityState === "visible") syncAllOnchain(real);
    }, 30_000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallets.data?.map((w) => w.id).join(",")]);
  const listTxsFn = useServerFn(listMyTransactionsFn);
  const listActivityFn = useServerFn(listMyActivityFn);
  const checkAdmin = useServerFn(checkAmAdmin);
  const txs = useQuery({
    // v2: on-chain live only (no paper ledger)
    queryKey: ["wallet_transactions", "onchain"],
    queryFn: async () => {
      try {
        const rows = await listTxsFn({ data: { limit: 50 } });
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    retry: 0,
    staleTime: 5_000,
  });
  const activity = useQuery({
    queryKey: ["wallet_activity"],
    queryFn: async () => {
      try {
        const rows = await listActivityFn({ data: { limit: 30 } });
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    retry: 0,
    staleTime: 5_000,
  });
  const isAdminQ = useQuery({
    queryKey: ["is-admin"],
    queryFn: async () => {
      try {
        return !!(await checkAdmin()).isAdmin;
      } catch {
        return false;
      }
    },
    staleTime: 60_000,
    retry: 0,
  });
  const rewards = useQuery({
    queryKey: ["rewards-total", walletView],
    queryFn: async () => {
      try {
        // Same fields for paper + live — filter by paper flag so views match
        const isPaperView = walletView === "paper";
        const { data, error } = await supabase
          .from("rewards")
          .select("total,claimed_at,paper,wallet_id");
        if (error) return { unclaimed: 0, lifetime: 0, earned24h: 0 };
        const all = (Array.isArray(data) ? data : []).filter(
          (r) => !!r.paper === isPaperView,
        );
        const unclaimed = all
          .filter((r) => !r.claimed_at)
          .reduce((s, r) => s + Number(r.total ?? 0), 0);
        const lifetime = all.reduce((s, r) => s + Number(r.total ?? 0), 0);
        return { unclaimed, lifetime, earned24h: lifetime };
      } catch {
        return { unclaimed: 0, lifetime: 0, earned24h: 0 };
      }
    },
    staleTime: 10_000,
    retry: 0,
  });

  const claimRewards = useServerFn(claimRewardsFn);
  const claimRewardsChain = useServerFn(claimRewardsOnchainFn);
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimWalletId, setClaimWalletId] = useState<string>("");
  const claimMut = useMutation({
    mutationFn: async (wallet_id: string) => {
      const w = (wallets.data ?? []).find((x) => x.id === wallet_id);
      if (w && !w.paper_mode) return claimRewardsChain({ data: { wallet_id, chain: "polygon" } });
      return claimRewards({ data: { wallet_id } });
    },
    onSuccess: (res) => {
      if (!res.claimed) {
        toast.info("Nothing to claim");
        return;
      }
      const pending = (res as { tx_hash?: string }).tx_hash;
      toast.success(
        pending
          ? `On-chain payout broadcast: $${res.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} — confirming…`
          : `Claimed $${res.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} into wallet`,
      );
      setClaimOpen(false);
      qc.invalidateQueries({ queryKey: ["rewards-total"] });
      qc.invalidateQueries({ queryKey: ["wallets"] });
      qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  useRealtimeInvalidate("wallets", ["wallets"]);
  useRealtimeInvalidate("wallet_transactions", ["wallet_transactions"]);
  useRealtimeInvalidate("wallet_transactions", ["wallets"]);
  useRealtimeInvalidate("wallet_activity", ["wallet_activity"]);
  useRealtimeInvalidate("positions", ["wallets"]);
  useRealtimeInvalidate("rewards", ["rewards-total"]);

  const rows = Array.isArray(wallets.data) ? wallets.data : [];
  // Include soft-deleted (disabled) live wallets so users can Restore — keys stay in DB
  const liveRows = rows.filter((w) => w && !w.paper_mode);
  const paperRows = rows.filter((w) => w && w.paper_mode && w.status !== "disabled");
  const txRows = Array.isArray(txs.data) ? txs.data : [];
  const activityRows = Array.isArray(activity.data) ? activity.data : [];
  // Prefer on-chain pUSD for real wallets (what the user actually holds);
  // fall back to DB ledger for paper or before first RPC sync.
  const totals = rows.reduce(
    (a, w) => {
      const d = diag[w.id];
      const onchainPusd = !w.paper_mode && d?.ok ? Number(d.pUsd ?? 0) : null;
      const ledger = Number(w.balance_usdc ?? 0);
      const cash = onchainPusd != null && Number.isFinite(onchainPusd) ? onchainPusd : ledger;
      return {
        usdc: a.usdc + cash,
        yes: a.yes + Number(w.balance_yes ?? 0),
        no: a.no + Number(w.balance_no ?? 0),
        onchainReady: a.onchainReady || (!!d?.ok && !w.paper_mode),
      };
    },
    { usdc: 0, yes: 0, no: 0, onchainReady: false },
  );
  // Live-only treasury rollup (all balance lanes)
  const liveTotals = liveRows.reduce(
    (a, w) => {
      const d = diag[w.id];
      const ledger = Number(w.balance_usdc ?? 0);
      const pUsd = d?.ok ? Number(d.pUsd ?? 0) : ledger;
      const usdc = d?.ok ? Number(d.usdcNative ?? 0) : 0;
      const usdce = d?.ok ? Number(d.usdcBridged ?? 0) : 0;
      const matic = d?.ok ? Number(d.matic ?? 0) : 0;
      return {
        pUsd: a.pUsd + (Number.isFinite(pUsd) ? pUsd : 0),
        usdc: a.usdc + (Number.isFinite(usdc) ? usdc : 0),
        usdce: a.usdce + (Number.isFinite(usdce) ? usdce : 0),
        matic: a.matic + (Number.isFinite(matic) ? matic : 0),
        ledger: a.ledger + ledger,
        yes: a.yes + Number(w.balance_yes ?? 0),
        no: a.no + Number(w.balance_no ?? 0),
        rewards: a.rewards + Number((w as { rewards_usdc?: number | null }).rewards_usdc ?? 0),
        synced: a.synced + (d?.ok ? 1 : 0),
      };
    },
    { pUsd: 0, usdc: 0, usdce: 0, matic: 0, ledger: 0, yes: 0, no: 0, rewards: 0, synced: 0 },
  );

  // Add wallet dialog state
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"generate" | "import" | "watch">("generate");
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<"Maker" | "Taker">("Maker");
  const [privateKey, setPrivateKey] = useState("");
  const [address, setAddress] = useState("");
  const [generated, setGenerated] = useState<{ address: string; privateKey: string } | null>(null);

  function resetAdd() {
    setLabel("");
    setRole("Maker");
    setPrivateKey("");
    setAddress("");
    setGenerated(null);
    setTab("generate");
  }

  const previewFn = useServerFn(previewAddressOnchain);

  // Client-side private key → address derivation (real-time, never sent to server)
  const pkTrim = privateKey.trim();
  const pkNormalized = pkTrim && !pkTrim.startsWith("0x") ? `0x${pkTrim}` : pkTrim;
  const pkValid = /^0x[a-fA-F0-9]{64}$/.test(pkNormalized);
  let derivedFromKey: string | null = null;
  if (pkValid) {
    try {
      derivedFromKey = privateKeyToAccount(pkNormalized as `0x${string}`).address;
    } catch {
      derivedFromKey = null;
    }
  }

  const addrTrim = address.trim();
  const addrValid = isAddress(addrTrim);

  const previewAddr =
    tab === "import" ? derivedFromKey : tab === "watch" && addrValid ? addrTrim : null;
  const onchain = useQuery({
    queryKey: ["onchain-preview", previewAddr],
    queryFn: () => previewFn({ data: { address: previewAddr as string } }),
    enabled: !!previewAddr && open,
    refetchInterval: open && previewAddr ? 12_000 : false,
    staleTime: 8_000,
  });

  const genMut = useMutation({
    mutationFn: () => generateWallet({ data: { label: label.trim(), role } }),
    onSuccess: (res) => {
      setGenerated({ address: res.address, privateKey: res.privateKey });
      toast.success("Wallet generated — save your private key now");
      qc.invalidateQueries({ queryKey: ["wallets"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const importMut = useMutation({
    mutationFn: () =>
      importWallet({
        data: {
          label: label.trim(),
          role,
          ...(tab === "import" ? { private_key: pkNormalized } : { address: addrTrim }),
        },
      }),
    onSuccess: (res) => {
      const r = res as { reclaimed?: boolean; alreadyOwned?: boolean };
      if (r.reclaimed) {
        toast.success("Wallet attached to this account (moved from previous login)");
      } else if (r.alreadyOwned) {
        toast.success("Wallet already on this account — updated");
      } else {
        toast.success(tab === "import" ? "Wallet imported" : "Wallet added (watch-only)");
      }
      setOpen(false);
      resetAdd();
      qc.invalidateQueries({ queryKey: ["wallets"] });
      qc.invalidateQueries({ queryKey: ["portfolio"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const delMut = useMutation({
    mutationFn: (id: string) => deleteWallet({ data: { wallet_id: id } }),
    onSuccess: (res) => {
      if ((res as { soft_deleted?: boolean }).soft_deleted) {
        toast.success(
          (res as { message?: string }).message ||
            "Wallet archived — private key kept safe in the vault. Re-import or Restore anytime.",
        );
      } else {
        toast.success("Wallet removed");
      }
      qc.invalidateQueries({ queryKey: ["wallets"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const restoreMut = useMutation({
    mutationFn: (id: string) => restoreWallet({ data: { wallet_id: id } }),
    onSuccess: () => {
      toast.success("Wallet restored — active again");
      qc.invalidateQueries({ queryKey: ["wallets"] });
      qc.invalidateQueries({ queryKey: ["portfolio"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  function copy(text: string | null | undefined, what: string) {
    if (!text) {
      toast.error(`No ${what.toLowerCase()} to copy`);
      return;
    }
    void navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`));
  }

  function shortAddr(addr: string | null | undefined): string {
    if (!addr || addr.length < 10) return addr || "—";
    return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
  }

  // Deposit/withdraw dialog state
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveKind, setMoveKind] = useState<"deposit" | "withdraw">("deposit");
  const [moveWalletId, setMoveWalletId] = useState<string>("");
  const [moveAmount, setMoveAmount] = useState("");
  const [moveTo, setMoveTo] = useState("");

  // Show-all toggles
  const [showAllTx, setShowAllTx] = useState(false);
  const [showAllActivity, setShowAllActivity] = useState(false);
  const TX_PREVIEW = 5;
  const ACT_PREVIEW = 5;

  const moveMut = useMutation({
    mutationFn: async () => {
      const amount = Number(moveAmount);
      if (!Number.isFinite(amount) || amount <= 0) throw new Error("Amount must be positive");
      const w = (wallets.data ?? []).find((x) => x.id === moveWalletId);
      if (moveKind === "withdraw" && w && !w.paper_mode) {
        if (!isAddress(moveTo)) throw new Error("Enter a valid destination 0x address");
        return withdrawChain({
          data: { wallet_id: moveWalletId, to_address: moveTo, amount, chain: "polygon" },
        });
      }
      const fn = moveKind === "deposit" ? deposit : withdraw;
      return fn({ data: { wallet_id: moveWalletId, amount, token: "pUSD" } });
    },
    onSuccess: (res) => {
      const hash = (res as { tx_hash?: string }).tx_hash;
      toast.success(
        hash ? `Broadcast ${hash.slice(0, 10)}… — confirming on-chain` : `${moveKind} confirmed`,
      );
      setMoveOpen(false);
      setMoveAmount("");
      setMoveTo("");
      qc.invalidateQueries({ queryKey: ["wallets"] });
      qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const freezeMut = useMutation({
    mutationFn: (v: { id: string; status: "active" | "frozen" | "disabled" }) =>
      setStatus({ data: { wallet_id: v.id, status: v.status } }),
    onSuccess: () => {
      toast.success("Wallet status updated");
      qc.invalidateQueries({ queryKey: ["wallets"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // On-chain deposit dialog state
  const [onchainOpen, setOnchainOpen] = useState(false);
  const [onchainWallet, setOnchainWallet] = useState<{ address: string; label: string } | null>(
    null,
  );
  const [tokensWallet, setTokensWallet] = useState<{ address: string; label: string } | null>(null);
  const [txOpen, setTxOpen] = useState(false);
  const [actOpen, setActOpen] = useState(false);

  // Wallet detail / export dialog
  type DetailWallet = {
    id: string;
    label: string;
    address: string;
    network: string;
    source: string | null;
  };
  const [detailWallet, setDetailWallet] = useState<DetailWallet | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [revealed, setRevealed] = useState<{ privateKey: string; exportedAt: string } | null>(null);
  const [showKey, setShowKey] = useState(false);
  const revealKey = useServerFn(revealWalletPrivateKeyFn);
  const revealMut = useMutation({
    mutationFn: (wallet_id: string) => revealKey({ data: { wallet_id } }),
    onSuccess: (res) => {
      setRevealed({ privateKey: res.privateKey, exportedAt: res.exportedAt });
      setShowKey(true);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  useEffect(() => {
    if (!detailWallet?.address) {
      setQrDataUrl("");
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(detailWallet.address, {
      width: 240,
      margin: 1,
      color: { dark: "#000000", light: "#ffffff" },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [detailWallet]);

  function openDetail(w: {
    id: string;
    label: string;
    address: string | null | undefined;
    network?: string | null;
    source?: string | null;
  }) {
    setDetailWallet({
      id: w.id,
      label: w.label || "Wallet",
      address: w.address || "",
      network: w.network || "polygon",
      source: w.source ?? null,
    });
    setRevealed(null);
    setShowKey(false);
  }
  function closeDetail(open: boolean) {
    if (open) return;
    setDetailWallet(null);
    setRevealed(null);
    setShowKey(false);
  }
  function downloadExport() {
    if (!detailWallet) return;
    const payload = {
      label: detailWallet.label,
      address: detailWallet.address,
      network: detailWallet.network,
      source: detailWallet.source,
      privateKey: revealed?.privateKey ?? null,
      exportedAt: revealed?.exportedAt ?? new Date().toISOString(),
      warning: "Anyone with this private key controls the wallet. Store it offline.",
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safe = detailWallet.label.replace(/[^a-z0-9-_]+/gi, "_").slice(0, 40) || "wallet";
    a.href = url;
    a.download = `${safe}-${(detailWallet.address || "wallet").slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success("Export downloaded");
  }

  function openMove(kind: "deposit" | "withdraw", walletId: string) {
    if (kind === "deposit") {
      const w = (wallets.data ?? []).find((x) => x.id === walletId);
      if (w && !w.paper_mode && w.address) {
        setOnchainWallet({ address: w.address, label: w.label });
        setOnchainOpen(true);
        return;
      }
    }
    setMoveKind(kind);
    setMoveWalletId(walletId);
    setMoveAmount("");
    setMoveOpen(true);
  }

  return (
    <div className="space-y-5 sm:space-y-6">
      <PageHeader
        title="Live Wallets"
        subtitle={
          liveRows.length > 0
            ? `${liveRows.length} live · ${liveTotals.synced}/${liveRows.length} synced · all balances`
            : "Import or generate a live wallet · paper wallets listed below"
        }
        actions={
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              className="gap-1.5"
              onClick={() => setTxOpen(true)}
            >
              <Activity className="h-3.5 w-3.5" /> Tx
              <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-[10px] tabular-nums">
                {txRows.length}
              </span>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className="gap-1.5"
              onClick={() => setActOpen(true)}
            >
              <Activity className="h-3.5 w-3.5" /> Activity
            </Button>
            <Dialog
              open={open}
              onOpenChange={(v) => {
                setOpen(v);
                if (!v) resetAdd();
              }}
            >
              <DialogTrigger asChild>
                <Button size="sm" className="gap-1.5">
                  <Plus className="h-3.5 w-3.5" /> Add wallet
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-md">
                <DialogHeader>
                  <DialogTitle>Add wallet</DialogTitle>
                  <DialogDescription>
                    Generate a new Polygon wallet, import one with a private key, or track an
                    address.
                  </DialogDescription>
                </DialogHeader>

                {generated ? (
                  <div className="space-y-3">
                    <div className="rounded-md bg-warning/10 ring-1 ring-warning/30 p-3 text-xs text-warning">
                      Save this private key now — we do NOT store it. You will not see it again.
                    </div>
                    <div className="space-y-1.5">
                      <Label>Address</Label>
                      <div className="flex gap-1.5">
                        <Input readOnly value={generated.address} className="font-mono text-xs" />
                        <Button
                          size="icon"
                          variant="secondary"
                          aria-label="Copy address"
                          onClick={() => copy(generated.address, "Address")}
                        >
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label>Private key</Label>
                      <div className="flex gap-1.5">
                        <Input
                          readOnly
                          value={generated.privateKey}
                          className="font-mono text-xs"
                        />
                        <Button
                          size="icon"
                          variant="secondary"
                          aria-label="Copy private key"
                          onClick={() => copy(generated.privateKey, "Private key")}
                        >
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                    <DialogFooter>
                      <Button
                        onClick={() => {
                          setOpen(false);
                          resetAdd();
                        }}
                      >
                        I&apos;ve saved it — close
                      </Button>
                    </DialogFooter>
                  </div>
                ) : (
                  <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
                    <TabsList className="grid grid-cols-3 w-full">
                      <TabsTrigger value="generate">Generate</TabsTrigger>
                      <TabsTrigger value="import">Import key</TabsTrigger>
                      <TabsTrigger value="watch">Watch-only</TabsTrigger>
                    </TabsList>

                    <div className="space-y-3 mt-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="label">Label</Label>
                        <Input
                          id="label"
                          value={label}
                          onChange={(e) => setLabel(e.target.value)}
                          placeholder="My trading wallet"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="role">Role</Label>
                        <select
                          id="role"
                          value={role}
                          onChange={(e) => setRole(e.target.value as "Maker" | "Taker")}
                          className="w-full rounded-md bg-muted/40 px-2 py-1.5 text-sm ring-1 ring-border"
                        >
                          <option value="Maker">Maker</option>
                          <option value="Taker">Taker</option>
                        </select>
                      </div>

                      <TabsContent value="generate" className="m-0 text-xs text-muted-foreground">
                        A fresh Polygon keypair is created in the server. The private key is shown
                        to you once — copy it to a safe place. We store only the address.
                      </TabsContent>
                      <TabsContent value="import" className="m-0 space-y-1.5">
                        <Label htmlFor="pk">Private key</Label>
                        <Input
                          id="pk"
                          type="password"
                          value={privateKey}
                          onChange={(e) => setPrivateKey(e.target.value)}
                          placeholder="0x…"
                          className="font-mono"
                        />
                        {pkTrim && !pkValid && (
                          <p className="text-[11px] text-destructive">
                            Invalid private key — must be 64 hex chars (with or without 0x).
                          </p>
                        )}
                        <p className="text-[11px] text-muted-foreground">
                          Address is derived in your browser. The key is encrypted server-side for
                          signing. If this address was imported under another email, importing again
                          attaches it to this login.
                        </p>
                        {previewAddr && <OnchainPreview address={previewAddr} q={onchain} />}
                      </TabsContent>
                      <TabsContent value="watch" className="m-0 space-y-1.5">
                        <Label htmlFor="addr">Polygon address</Label>
                        <Input
                          id="addr"
                          value={address}
                          onChange={(e) => setAddress(e.target.value)}
                          placeholder="0x…"
                          className="font-mono"
                        />
                        {addrTrim && !addrValid && (
                          <p className="text-[11px] text-destructive">Invalid address.</p>
                        )}
                        <p className="text-[11px] text-muted-foreground">
                          Track balances only — no signing.
                        </p>
                        {previewAddr && <OnchainPreview address={previewAddr} q={onchain} />}
                      </TabsContent>
                    </div>

                    <DialogFooter className="mt-4">
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setOpen(false);
                          resetAdd();
                        }}
                      >
                        Cancel
                      </Button>
                      {tab === "generate" ? (
                        <Button
                          onClick={() => genMut.mutate()}
                          disabled={genMut.isPending || !label.trim()}
                        >
                          {genMut.isPending ? "Generating…" : "Generate wallet"}
                        </Button>
                      ) : (
                        <Button
                          onClick={() => importMut.mutate()}
                          disabled={
                            importMut.isPending ||
                            !label.trim() ||
                            (tab === "import" ? !pkValid : !addrValid)
                          }
                        >
                          {importMut.isPending
                            ? "Adding…"
                            : tab === "import"
                              ? "Import wallet"
                              : "Add watch-only"}
                        </Button>
                      )}
                    </DialogFooter>
                  </Tabs>
                )}
              </DialogContent>
            </Dialog>
          </div>
        }
      />

      {/* Wallet group switch — Real first, Paper only when asked */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-xl border border-border/60 bg-card/70 p-1 gap-1">
          <button
            type="button"
            onClick={() => setWalletView("live")}
            className={cn(
              "rounded-lg px-3.5 py-2 text-xs font-bold uppercase tracking-wider font-display transition-colors",
              walletView === "live"
                ? "bg-warning/20 text-warning ring-1 ring-warning/35"
                : "text-muted-foreground hover:text-foreground hover:bg-muted/40",
            )}
          >
            Real wallets · {liveRows.length}
          </button>
          <button
            type="button"
            onClick={() => setWalletView("paper")}
            className={cn(
              "rounded-lg px-3.5 py-2 text-xs font-bold uppercase tracking-wider font-display transition-colors",
              walletView === "paper"
                ? "bg-primary/20 text-primary ring-1 ring-primary/35"
                : "text-muted-foreground hover:text-foreground hover:bg-muted/40",
            )}
          >
            Paper wallets · {paperRows.length}
          </button>
        </div>
        <span className="text-[10px] text-muted-foreground font-body">
          {walletView === "live"
            ? "On-chain Polygon wallets for live trading"
            : "Practice wallets — simulated funds only"}
        </span>
      </div>

      {/* Live treasury — short & clear */}
      {walletView === "live" && (
        <section className="rounded-2xl border border-warning/30 bg-card/90 shadow-sm px-3.5 py-3 sm:px-4 sm:py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {/* Left: title + big pUSD */}
            <div className="min-w-0 flex items-center gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-warning/12 text-warning ring-1 ring-warning/30">
                <CustomWalletIcon className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="text-sm font-semibold font-display tracking-tight">Treasury</h2>
                  <span className="rounded-full bg-warning/12 text-warning ring-1 ring-warning/30 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider">
                    Live
                  </span>
                  <span className="text-[10px] text-muted-foreground font-num">
                    {liveRows.length}w
                    {liveTotals.synced < liveRows.length ? ` · ${liveTotals.synced} synced` : ""}
                  </span>
                </div>
                <div className="mt-0.5 flex items-baseline gap-1.5">
                  <span className="text-xl sm:text-2xl font-num tabular-nums tracking-tight">
                    ${fmtBal(liveTotals.pUsd)}
                  </span>
                  <span className="text-[11px] font-semibold text-warning font-display">pUSD</span>
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                size="sm"
                variant="secondary"
                className="h-8 gap-1.5 text-xs rounded-lg"
                disabled={syncing || liveRows.length === 0}
                onClick={() => {
                  const real = liveRows.filter((w) => w.address);
                  syncAllOnchain(real, { notify: true });
                }}
              >
                <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
                {syncing ? "Sync…" : "Sync"}
              </Button>
              <Button
                size="sm"
                className="h-8 gap-1.5 text-xs rounded-lg"
                disabled={
                  !(rewards.data?.unclaimed ?? 0) ||
                  (walletView === "live" ? liveRows.length === 0 : paperRows.length === 0)
                }
                onClick={() => {
                  const pool = walletView === "live" ? liveRows : paperRows;
                  const def = pool.find((w) => w.status === "active") ?? pool[0];
                  setClaimWalletId(def?.id ?? "");
                  setClaimOpen(true);
                }}
              >
                <Award className="h-3.5 w-3.5" />
                Claim
              </Button>
            </div>
          </div>

          {/* 5 key lanes only */}
          <div className="mt-3 grid grid-cols-2 sm:grid-cols-5 gap-1.5">
            <LiveTot label="pUSD" value={`$${fmtBal(liveTotals.pUsd)}`} accent />
            <LiveTot
              label="USDC"
              value={`$${fmtBal(liveTotals.usdc + liveTotals.usdce)}`}
            />
            <LiveTot label="POL" value={fmtBal(liveTotals.matic, 4)} />
            <LiveTot label="Ledger" value={`$${fmtBal(liveTotals.ledger)}`} />
            <LiveTot
              label="Rewards"
              value={`$${fmtBal(rewards.data?.unclaimed ?? liveTotals.rewards)}`}
            />
          </div>

          {liveRows.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground">
              <span>
                Last sync{" "}
                <span className="font-num text-foreground/70">
                  {lastSyncRunAt ? new Date(lastSyncRunAt).toLocaleTimeString() : "—"}
                </span>
              </span>
              {liveTotals.synced < liveRows.length && (
                <span className="text-warning">Sync incomplete</span>
              )}
            </div>
          )}
        </section>
      )}

      {wallets.isError && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          Could not load wallets: {(wallets.error as Error)?.message ?? "unknown error"}.{" "}
          <button type="button" className="underline font-medium" onClick={() => wallets.refetch()}>
            Retry
          </button>
        </div>
      )}

      {!wallets.isLoading && !wallets.isError && rows.length === 0 && (
        <div className="glass rounded-2xl p-10 flex flex-col items-center text-center">
          <div className="grid h-14 w-14 place-items-center rounded-2xl bg-primary/15 ring-1 ring-primary/30 mb-4">
            <CustomWalletIcon className="h-6 w-6" />
          </div>
          <h3 className="text-lg font-semibold">No wallets yet</h3>
          <p className="text-sm text-muted-foreground mt-1 max-w-md">
            Add your first Polygon wallet to start trading. Generate a fresh keypair, import an
            existing private key, or track an address in watch-only mode.
          </p>
          <Button className="mt-5 gap-1.5" onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" /> Add your first wallet
          </Button>
        </div>
      )}

      {/* ── LIVE wallets (pro cards, names + all balances) ── */}
      {walletView === "live" &&
        !wallets.isLoading &&
        !wallets.isError &&
        liveRows.length === 0 &&
        rows.length > 0 && (
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border/60 bg-background/20 px-4 py-8 text-center">
            <span className="text-sm font-medium text-foreground">No real wallets yet</span>
            <span className="text-xs text-muted-foreground">
              Generate or import a Polygon wallet to trade live.
            </span>
            <Button size="sm" className="mt-1 gap-1.5" onClick={() => setOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> Add wallet
            </Button>
          </div>
        )}
      {walletView === "live" && liveRows.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold font-display text-foreground">
              Live wallets
            </span>
            <span className="text-[10px] text-muted-foreground font-num">{liveRows.length}</span>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {liveRows.map((w) => (
              <LiveWalletProCard
                key={w.id}
                w={w}
                diag={diag[w.id]}
                syncing={syncing && !diag[w.id]}
                isAdmin={!!isAdminQ.data}
                onOpen={() =>
                  openDetail({
                    id: w.id,
                    label: w.label,
                    address: w.address,
                    network: w.network,
                    source: w.source,
                  })
                }
                onCopy={() => copy(w.address, "Address")}
                onDeposit={() => openMove("deposit", w.id)}
                onWithdraw={() => openMove("withdraw", w.id)}
                onTokens={() => {
                  if (!w.address) {
                    toast.error("Wallet has no address");
                    return;
                  }
                  setTokensWallet({ address: w.address, label: w.label });
                }}
                onResync={() => {
                  if (!w.address) return;
                  syncAllOnchain([{ id: w.id, address: w.address }], { notify: true });
                }}
                onFreeze={() =>
                  freezeMut.mutate({
                    id: w.id,
                    status: w.status === "frozen" ? "active" : "frozen",
                  })
                }
                onDisable={() =>
                  freezeMut.mutate({
                    id: w.id,
                    status: w.status === "disabled" ? "active" : "disabled",
                  })
                }
                onDelete={() => {
                  if (w.status === "disabled") {
                    if (confirm(`Restore wallet "${w.label}"? It will become active again.`)) {
                      restoreMut.mutate(w.id);
                    }
                    return;
                  }
                  if (
                    confirm(
                      `Archive wallet "${w.label}"?\n\n` +
                        `Your private key stays encrypted in the database — you will NOT lose it.\n` +
                        `Re-import the same key or use Restore to bring it back.\n\n` +
                        `Watch-only wallets without a key may be fully removed.`,
                    )
                  ) {
                    delMut.mutate(w.id);
                  }
                }}
                onRestore={w.status === "disabled" ? () => restoreMut.mutate(w.id) : undefined}
                onClobSetup={() =>
                  setClobWallet({
                    id: w.id,
                    label: w.label,
                    address: w.address,
                    funder_address: (w as { funder_address?: string | null }).funder_address,
                    signature_type: (w as { signature_type?: number | null }).signature_type,
                  })
                }
              />
            ))}
          </div>
        </div>
      )}

      {/* Live CLOB V2 deposit-wallet setup */}
      <Dialog open={!!clobWallet} onOpenChange={(o) => !o && setClobWallet(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Live CLOB setup</DialogTitle>
            <DialogDescription>
              Polymarket CLOB V2 needs a <strong>deposit wallet</strong> (not your EOA) +{" "}
              <strong>signature type 3</strong> and pUSD on that deposit address.
            </DialogDescription>
          </DialogHeader>
          {clobWallet && (
            <div className="space-y-3 py-1">
              <div className="rounded-lg border border-border/50 bg-muted/20 px-3 py-2 text-xs">
                <div className="font-semibold">{clobWallet.label}</div>
                <div className="mt-0.5 font-mono text-muted-foreground break-all">
                  EOA: {clobWallet.address ?? "—"}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Deposit / funder address (0x…)</Label>
                <Input
                  value={clobFunder}
                  onChange={(e) => setClobFunder(e.target.value)}
                  placeholder="0x… Polymarket deposit wallet"
                  className="font-mono text-xs h-10"
                />
                <p className="text-[10px] text-muted-foreground leading-relaxed">
                  Must differ from the EOA above. Get it from Polymarket account / deposit flow.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Signature type</Label>
                <select
                  value={clobSig}
                  onChange={(e) => setClobSig(e.target.value)}
                  className="w-full h-10 rounded-md border border-border bg-background px-3 text-sm"
                >
                  <option value="3">3 — POLY_1271 deposit (recommended)</option>
                  <option value="2">2 — Gnosis Safe</option>
                  <option value="1">1 — POLY proxy</option>
                  <option value="0">0 — EOA (often rejected on CLOB V2)</option>
                </select>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setClobWallet(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={clobMut.isPending}
              onClick={() => clobMut.mutate()}
            >
              {clobMut.isPending ? "Saving…" : "Save CLOB config"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── PAPER wallets (compact) ── */}
      {walletView === "paper" &&
        !wallets.isLoading &&
        !wallets.isError &&
        paperRows.length === 0 && (
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border/60 bg-background/20 px-4 py-8 text-center">
            <span className="text-sm font-medium text-foreground">No paper wallets</span>
            <span className="text-xs text-muted-foreground">
              Paper wallets are seeded automatically on the Bot Dashboard.
            </span>
          </div>
        )}
      {walletView === "paper" && paperRows.length > 0 && (
        <div className="space-y-2.5">
          {/* Paper farming strip — mirrors live Rewards total */}
          <div className="rounded-2xl border border-primary/25 bg-primary/[0.06] px-3.5 py-3 sm:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-primary font-display">
                  Paper farming rewards
                </div>
                <div className="mt-0.5 text-xl font-num tabular-nums font-semibold text-primary">
                  ${fmtBal(rewards.data?.unclaimed ?? paperRows.reduce((s, w) => s + Number(w.rewards_usdc ?? 0), 0))}
                </div>
                <p className="text-[10px] text-muted-foreground mt-0.5">
                  Same ledger as live · claim into paper cash
                </p>
              </div>
              <Button
                size="sm"
                className="h-8 gap-1.5 text-xs rounded-lg"
                disabled={!(rewards.data?.unclaimed ?? 0)}
                onClick={() => {
                  const def = paperRows.find((w) => w.status === "active") ?? paperRows[0];
                  setClaimWalletId(def?.id ?? "");
                  setClaimOpen(true);
                }}
              >
                <Award className="h-3.5 w-3.5" />
                Claim
              </Button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold font-display text-foreground">
              Paper wallets
            </span>
            <span className="text-[10px] text-muted-foreground font-num">{paperRows.length}</span>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {paperRows.map((w) => {
              const addrLabel = shortAddr(w.address);
              const isFrozen = w.status === "frozen";
              const isDisabled = w.status === "disabled";
              const ledger = Number(w.balance_usdc ?? 0);
              return (
                <div
                  key={w.id}
                  role="button"
                  tabIndex={0}
                  onClick={() =>
                    openDetail({
                      id: w.id,
                      label: w.label,
                      address: w.address,
                      network: w.network,
                      source: w.source,
                    })
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openDetail({
                        id: w.id,
                        label: w.label,
                        address: w.address,
                        network: w.network,
                        source: w.source,
                      });
                    }
                  }}
                  className={cn(
                    "group flex flex-col rounded-2xl border border-primary/25 bg-card/90 p-3.5 sm:p-4 shadow-sm",
                    "transition-colors hover:border-primary/40 cursor-pointer",
                    "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                    isFrozen && "border-warning/35",
                    isDisabled && "opacity-75 border-destructive/30",
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
                      <CustomWalletIcon className="h-[18px] w-[18px]" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <div className="text-sm font-semibold font-display truncate">{w.label}</div>
                        <span className="shrink-0 rounded-md bg-primary/12 text-primary ring-1 ring-primary/25 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider">
                          Paper
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          copy(w.address, "Address");
                        }}
                        title={w.address ? `Copy ${w.address}` : "No address"}
                        className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-muted-foreground font-mono hover:text-foreground"
                      >
                        {addrLabel}
                        <Copy className="h-3 w-3 opacity-70" />
                      </button>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ring-1",
                        w.status === "active" && "bg-success/10 text-success ring-success/25",
                        isFrozen && "bg-warning/10 text-warning ring-warning/25",
                        isDisabled && "bg-destructive/10 text-destructive ring-destructive/25",
                      )}
                    >
                      {w.status}
                    </span>
                  </div>

                  <div className="mt-3 rounded-xl border border-border/50 bg-background/40 px-3 py-2.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-primary font-display">
                      Paper pUSD
                    </div>
                    <div className="mt-0.5 text-2xl font-num tabular-nums tracking-tight">
                      ${fmtBal(ledger)}
                    </div>
                  </div>

                  {/* Same reward lanes as live wallet cards */}
                  <div className="mt-2 grid grid-cols-3 gap-1.5">
                    <BalCell label="YES" value={fmtBal(Number(w.balance_yes ?? 0))} />
                    <BalCell label="NO" value={fmtBal(Number(w.balance_no ?? 0))} />
                    <BalCell
                      label="Rewards"
                      value={fmtBal(Number(w.rewards_usdc ?? 0))}
                    />
                  </div>

                  <div
                    className="mt-3 grid grid-cols-2 gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Button
                      size="sm"
                      className="h-9 gap-1.5 text-xs font-semibold rounded-lg bg-success/15 text-success hover:bg-success/25 border-0"
                      disabled={isDisabled || isFrozen}
                      onClick={(e) => {
                        e.stopPropagation();
                        openMove("deposit", w.id);
                      }}
                    >
                      <ArrowDownToLine className="h-3.5 w-3.5" /> Deposit
                    </Button>
                    <Button
                      size="sm"
                      className="h-9 gap-1.5 text-xs font-semibold rounded-lg bg-primary/15 text-primary hover:bg-primary/25 border-0"
                      disabled={isDisabled || isFrozen}
                      onClick={(e) => {
                        e.stopPropagation();
                        openMove("withdraw", w.id);
                      }}
                    >
                      <ArrowUpFromLine className="h-3.5 w-3.5" /> Withdraw
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {wallets.isLoading && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="rounded-2xl border border-border/50 p-5 animate-pulse">
              <div className="h-10 w-40 rounded bg-muted/40" />
              <div className="mt-4 h-16 rounded bg-muted/30" />
            </div>
          ))}
        </div>
      )}

      <Dialog open={txOpen} onOpenChange={setTxOpen}>
        <DialogContent className="max-w-3xl p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Transactions</DialogTitle>
            <DialogDescription>
              On-chain deposits &amp; withdraws only · live wallets · {txRows.length} shown
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[65vh] overflow-auto -mx-4 sm:mx-0">
            {/* Mobile: stacked cards */}
            <ul className="sm:hidden divide-y divide-border/60">
              {txRows.map((t) => {
                if (!t || typeof t !== "object") return null;
                const hash = (t as { tx_hash?: string | null }).tx_hash;
                const chain = (t as { chain?: string | null }).chain ?? "polygon";
                const address = (t as { to_address?: string | null }).to_address;
                const from = (t as { from_address?: string | null }).from_address;
                const url = hash && typeof hash === "string" ? explorerTx(chain, hash) : null;
                const short = (s: string | null | undefined) =>
                  s && s.length >= 10 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s || "—";
                return (
                  <li
                    key={String((t as { id?: string }).id ?? Math.random())}
                    className="px-4 py-3"
                  >
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={cn(
                              "text-xs font-medium capitalize",
                              t.type === "deposit" && "text-success",
                              t.type === "withdraw" && "text-warning",
                              t.type === "fee" && "text-destructive",
                              t.type === "reward" && "text-primary",
                            )}
                          >
                            {String(t.type ?? "—")}
                          </span>
                          <span
                            className={cn(
                              "inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] ring-1",
                              t.status === "confirmed" &&
                                "bg-success/10 text-success ring-success/30",
                              t.status === "pending" &&
                                "bg-warning/10 text-warning ring-warning/30",
                              t.status === "failed" &&
                                "bg-destructive/10 text-destructive ring-destructive/30",
                            )}
                          >
                            {String(t.status ?? "—")}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          {t.created_at ? new Date(t.created_at).toLocaleString() : "—"}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-sm font-num text-tabular">
                          {Number(t.amount ?? 0).toLocaleString(undefined, {
                            maximumFractionDigits: 4,
                          })}
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          {String(t.token ?? "")}
                        </div>
                      </div>
                    </div>
                    {(address || from || url) && (
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-muted-foreground">
                        {from && t.type === "deposit" && <span>from {short(from)}</span>}
                        {address && t.type === "withdraw" && <span>to {short(address)}</span>}
                        {url && hash && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-primary hover:underline"
                            title={hash}
                          >
                            {short(hash)}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
              {txRows.length === 0 && (
                <li className="px-4 py-6 text-center text-xs text-muted-foreground">
                  No on-chain deposits or withdraws yet
                </li>
              )}
            </ul>

            {/* Desktop: table */}
            <table className="hidden sm:table w-full text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Time</th>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Token</th>
                  <th className="px-3 py-2 font-medium text-right">Amount</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Wallet / To</th>
                  <th className="px-3 py-2 font-medium">Tx</th>
                </tr>
              </thead>
              <tbody>
                {txRows.map((t) => {
                  if (!t || typeof t !== "object") return null;
                  const hash = (t as { tx_hash?: string | null }).tx_hash;
                  const chain = (t as { chain?: string | null }).chain ?? "polygon";
                  const address = (t as { to_address?: string | null }).to_address;
                  const url = hash && typeof hash === "string" ? explorerTx(chain, hash) : null;
                  const short = (s: string | null | undefined) =>
                    s && s.length >= 10 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s || "—";
                  return (
                    <tr
                      key={String((t as { id?: string }).id ?? Math.random())}
                      className="border-t border-border/60"
                    >
                      <td className="px-3 py-1.5 text-[11px] text-muted-foreground">
                        {t.created_at ? new Date(t.created_at).toLocaleString() : "—"}
                      </td>
                      <td className="px-3 py-1.5">
                        <span
                          className={cn(
                            "text-xs capitalize",
                            t.type === "deposit" && "text-success",
                            t.type === "withdraw" && "text-warning",
                            t.type === "fee" && "text-destructive",
                            t.type === "reward" && "text-primary",
                          )}
                        >
                          {String(t.type ?? "—")}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-xs">{String(t.token ?? "")}</td>
                      <td className="px-3 py-1.5 text-right text-tabular">
                        {Number(t.amount ?? 0).toLocaleString(undefined, {
                          maximumFractionDigits: 4,
                        })}
                      </td>
                      <td className="px-3 py-1.5 text-xs">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ring-1",
                            t.status === "confirmed" &&
                              "bg-success/10 text-success ring-success/30",
                            t.status === "pending" && "bg-warning/10 text-warning ring-warning/30",
                            t.status === "failed" &&
                              "bg-destructive/10 text-destructive ring-destructive/30",
                          )}
                        >
                          {String(t.status ?? "—")}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-[11px] font-mono text-muted-foreground">
                        {short(address)}
                      </td>
                      <td className="px-3 py-1.5 text-xs">
                        {url && hash ? (
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-primary hover:underline font-mono"
                            title={hash}
                          >
                            {short(hash)}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {txRows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-xs text-muted-foreground">
                      No on-chain deposits or withdraws yet
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={actOpen} onOpenChange={setActOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Activity timeline</DialogTitle>
            <DialogDescription>Audit log — immutable</DialogDescription>
          </DialogHeader>
          <ol className="max-h-[60vh] overflow-auto space-y-2">
            {activityRows.map((a) => {
              if (!a || typeof a !== "object") return null;
              return (
                <li
                  key={String((a as { id?: string }).id ?? Math.random())}
                  className="flex gap-3 text-xs"
                >
                  <span className="text-muted-foreground tabular-nums shrink-0">
                    {a.created_at ? new Date(a.created_at).toLocaleTimeString() : "—"}
                  </span>
                  <span className="font-mono text-foreground">{String(a.action ?? "—")}</span>
                  <span className="text-muted-foreground truncate">
                    {(() => {
                      try {
                        return JSON.stringify((a as { details?: unknown }).details ?? null);
                      } catch {
                        return "—";
                      }
                    })()}
                  </span>
                </li>
              );
            })}
            {activityRows.length === 0 && (
              <li className="text-xs text-muted-foreground">No activity yet</li>
            )}
          </ol>
        </DialogContent>
      </Dialog>

      <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="capitalize">
              {moveKind} pUSD
              {(wallets.data ?? []).find((x) => x.id === moveWalletId)?.paper_mode
                ? " (paper)"
                : ""}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="amount">Amount (pUSD)</Label>
              <Input
                id="amount"
                type="number"
                min="0"
                step="0.01"
                value={moveAmount}
                onChange={(e) => setMoveAmount(e.target.value)}
                placeholder="100.00"
              />
            </div>
            {moveKind === "withdraw" &&
              !(wallets.data ?? []).find((x) => x.id === moveWalletId)?.paper_mode && (
                <div className="space-y-1.5">
                  <Label htmlFor="to">Destination address (Polygon)</Label>
                  <Input
                    id="to"
                    value={moveTo}
                    onChange={(e) => setMoveTo(e.target.value)}
                    placeholder="0x…"
                    spellCheck={false}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    On-chain withdraw sends <strong>pUSD</strong> when available (Polymarket
                    collateral). Confirming may take ~30s.
                  </p>
                </div>
              )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setMoveOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => moveMut.mutate()} disabled={moveMut.isPending}>
              {moveMut.isPending ? "Submitting…" : `Confirm ${moveKind}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {onchainWallet?.address && (
        <WalletDepositDialog
          open={onchainOpen}
          onOpenChange={(v) => {
            setOnchainOpen(v);
            if (!v) setOnchainWallet(null);
          }}
          address={onchainWallet.address}
          label={onchainWallet.label}
        />
      )}

      {/* Mount only when open — avoids wagmi hooks running when dialog is unused */}
      {tokensWallet?.address && (
        <WalletTokensDialog
          open
          onOpenChange={(v) => {
            if (!v) setTokensWallet(null);
          }}
          walletAddress={tokensWallet.address}
          walletLabel={tokensWallet.label}
        />
      )}

      <Dialog open={claimOpen} onOpenChange={setClaimOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Claim Rewards</DialogTitle>
            <DialogDescription>
              Credit $
              {(rewards.data?.unclaimed ?? 0).toLocaleString(undefined, {
                maximumFractionDigits: 2,
              })}{" "}
              pUSD into a paper wallet.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>Destination wallet</Label>
            <select
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              value={claimWalletId}
              onChange={(e) => setClaimWalletId(e.target.value)}
            >
              <option value="" disabled>
                Select a wallet…
              </option>
              {rows.map((w) => (
                <option key={w.id} value={w.id} disabled={w.status !== "active"}>
                  {w.label} · $
                  {Number(w.balance_usdc ?? 0).toLocaleString(undefined, {
                    maximumFractionDigits: 2,
                  })}{" "}
                  pUSD
                  {w.status !== "active" ? ` (${w.status})` : ""}
                </option>
              ))}
            </select>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setClaimOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!claimWalletId || claimMut.isPending}
              onClick={() => claimMut.mutate(claimWalletId)}
            >
              {claimMut.isPending ? "Claiming…" : "Confirm Claim"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!detailWallet} onOpenChange={closeDetail}>
        <DialogContent className="max-w-lg">
          {detailWallet && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <CustomWalletIcon className="h-4 w-4" />
                  {detailWallet.label}
                </DialogTitle>
                <DialogDescription>
                  Wallet address, QR code, and private key export. Treat the private key like a
                  password — anyone with it controls this wallet.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4">
                <div className="flex items-center justify-center rounded-xl border border-border/60 bg-background/60 p-4">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`QR code for ${detailWallet.address}`}
                      className="h-48 w-48 rounded-md"
                    />
                  ) : (
                    <div className="h-48 w-48 grid place-items-center text-muted-foreground">
                      <QrCode className="h-8 w-8 animate-pulse" />
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label>Address ({detailWallet.network})</Label>
                  <div className="flex gap-1.5">
                    <Input readOnly value={detailWallet.address} className="font-mono text-xs" />
                    <Button
                      size="icon"
                      variant="secondary"
                      aria-label="Copy address"
                      onClick={() => copy(detailWallet.address, "Address")}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <a
                    href={`https://polygonscan.com/address/${detailWallet.address}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                  >
                    Verify on PolygonScan ↗
                  </a>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label>Private key</Label>
                    {revealed && (
                      <button
                        type="button"
                        onClick={() => setShowKey((s) => !s)}
                        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        {showKey ? (
                          <>
                            <EyeOff className="h-3 w-3" /> Hide
                          </>
                        ) : (
                          <>
                            <Eye className="h-3 w-3" /> Show
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {!revealed ? (
                    detailWallet.source === "watch_only" ? (
                      <div className="rounded-md bg-muted/30 ring-1 ring-border p-3 text-xs text-muted-foreground">
                        Watch-only wallet — no private key on file.
                      </div>
                    ) : (
                      <>
                        <div className="rounded-md bg-warning/10 ring-1 ring-warning/30 p-3 text-xs text-warning">
                          Revealing your private key gives full control of this wallet. Make sure no
                          one is looking at your screen.
                        </div>
                        <Button
                          variant="secondary"
                          className="w-full gap-1.5"
                          disabled={revealMut.isPending}
                          onClick={() => revealMut.mutate(detailWallet.id)}
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          {revealMut.isPending ? "Decrypting…" : "Reveal private key"}
                        </Button>
                      </>
                    )
                  ) : (
                    <div className="flex gap-1.5">
                      <Input
                        readOnly
                        type={showKey ? "text" : "password"}
                        value={revealed.privateKey}
                        className="font-mono text-xs"
                      />
                      <Button
                        size="icon"
                        variant="secondary"
                        aria-label="Copy private key"
                        onClick={() => copy(revealed.privateKey, "Private key")}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>

              <DialogFooter className="gap-2 sm:gap-2">
                <Button variant="ghost" onClick={() => closeDetail(false)}>
                  Close
                </Button>
                <Button
                  variant="secondary"
                  className="gap-1.5"
                  disabled={detailWallet.source !== "watch_only" && !revealed}
                  onClick={downloadExport}
                >
                  <Download className="h-3.5 w-3.5" />
                  Download {revealed ? "wallet + key" : "address"}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function fmtBal(n: number, max = 2) {
  return n.toLocaleString(undefined, {
    maximumFractionDigits: max,
    minimumFractionDigits: max === 2 ? 2 : 0,
  });
}

function LiveTot({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div
      className={cn(
        "rounded-lg border px-2 py-1.5 min-w-0",
        accent ? "border-warning/30 bg-warning/8" : "border-border/45 bg-background/35",
      )}
    >
      <div
        className={cn(
          "text-[9px] font-bold uppercase tracking-wider font-display",
          accent ? "text-warning" : "text-muted-foreground",
        )}
      >
        {label}
      </div>
      <div className="mt-0.5 text-xs sm:text-sm font-num tabular-nums truncate text-foreground">
        {value}
      </div>
    </div>
  );
}

type LiveDiag =
  | {
      ok: true;
      matic: string;
      usdc: string;
      pUsd?: string;
      usdcNative?: string;
      usdcBridged?: string;
      blockNumber: string;
      fetchedAt: string;
    }
  | { ok: false; error: string; fetchedAt: string }
  | undefined;

function LiveWalletProCard({
  w,
  diag,
  syncing,
  isAdmin,
  onOpen,
  onCopy,
  onDeposit,
  onWithdraw,
  onTokens,
  onResync,
  onFreeze,
  onDisable,
  onDelete,
  onRestore,
  onClobSetup,
}: {
  w: {
    id: string;
    label: string;
    address: string | null;
    network?: string | null;
    role?: string | null;
    status: string;
    source?: string | null;
    balance_usdc?: number | null;
    balance_yes?: number | null;
    balance_no?: number | null;
    rewards_usdc?: number | null;
    funder_address?: string | null;
    signature_type?: number | null;
  };
  diag: LiveDiag;
  syncing: boolean;
  isAdmin: boolean;
  onOpen: () => void;
  onCopy: () => void;
  onDeposit: () => void;
  onWithdraw: () => void;
  onTokens: () => void;
  onResync: () => void;
  onFreeze: () => void;
  onDisable: () => void;
  onDelete: () => void;
  onRestore?: () => void;
  onClobSetup?: () => void;
}) {
  const isFrozen = w.status === "frozen";
  const isDisabled = w.status === "disabled";
  const shortAddr =
    w.address && w.address.length >= 10
      ? `${w.address.slice(0, 6)}…${w.address.slice(-4)}`
      : w.address || "—";
  const ledger = Number(w.balance_usdc ?? 0);
  const pUsd = diag?.ok ? Number(diag.pUsd ?? 0) : null;
  const usdc = diag?.ok ? Number(diag.usdcNative ?? 0) : null;
  const usdce = diag?.ok ? Number(diag.usdcBridged ?? 0) : null;
  const matic = diag?.ok ? Number(diag.matic ?? 0) : null;
  const usdcAll = (usdc ?? 0) + (usdce ?? 0);
  const main = pUsd != null && Number.isFinite(pUsd) ? pUsd : ledger;
  const source =
    w.source === "imported" ? "Imported" : w.source === "watch_only" ? "Watch" : "Generated";
  const mismatch = pUsd != null && Math.abs(ledger - pUsd) > 0.001;
  const syncedAt =
    diag?.ok
      ? new Date(diag.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : null;
  const funderOk =
    !!w.funder_address &&
    !!w.address &&
    w.funder_address.toLowerCase() !== w.address.toLowerCase() &&
    Number(w.signature_type ?? 0) === 3;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className={cn(
        "group flex flex-col rounded-2xl border border-warning/25 bg-card/90 p-3.5 sm:p-4 shadow-sm",
        "transition-colors hover:border-warning/40 hover:bg-card",
        "cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-warning/40",
        isFrozen && "border-warning/40",
        isDisabled && "opacity-75 border-destructive/30",
      )}
    >
      {/* Header */}
      <div className="flex items-start gap-2.5">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-warning/12 text-warning ring-1 ring-warning/30">
          <CustomWalletIcon className="h-4.5 w-4.5 h-[18px] w-[18px]" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <h3 className="text-sm font-semibold font-display truncate" title={w.label}>
              {w.label}
            </h3>
            <span className="shrink-0 rounded-md bg-warning/12 text-warning ring-1 ring-warning/25 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider">
              Live
            </span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCopy();
            }}
            title={w.address ?? undefined}
            className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-mono text-muted-foreground hover:text-foreground"
          >
            {shortAddr}
            <Copy className="h-3 w-3 opacity-70" />
          </button>
        </div>
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ring-1",
            w.status === "active" && "bg-success/10 text-success ring-success/25",
            isFrozen && "bg-warning/10 text-warning ring-warning/25",
            isDisabled && "bg-destructive/10 text-destructive ring-destructive/25",
          )}
        >
          {w.status}
        </span>
      </div>

      {/* Hero balance */}
      <div className="mt-3 rounded-xl border border-border/50 bg-background/40 px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-bold uppercase tracking-wider text-warning font-display">
              pUSD on-chain
            </div>
            <div className="mt-0.5 text-2xl font-num tabular-nums tracking-tight">
              {syncing ? (
                <span className="text-base text-muted-foreground font-display">Syncing…</span>
              ) : (
                <>${fmtBal(main, 2)}</>
              )}
            </div>
          </div>
          <div className="text-right shrink-0 text-[10px] text-muted-foreground">
            <div className="font-medium text-foreground/70">{source}</div>
            <div className="font-num mt-0.5">{syncedAt ? `Synced ${syncedAt}` : "Not synced"}</div>
          </div>
        </div>
        {diag && !diag.ok && (
          <p className="mt-1.5 text-[10px] text-destructive">
            Sync failed — ledger ${fmtBal(ledger)}. Resync.
          </p>
        )}
        {mismatch && (
          <p className="mt-1.5 text-[10px] text-warning">
            Ledger ${fmtBal(ledger)} ≠ chain
          </p>
        )}
      </div>

      {/* 4 key lanes */}
      <div className="mt-2 grid grid-cols-4 gap-1.5">
        <BalCell label="USDC" value={usdc != null || usdce != null ? fmtBal(usdcAll, 2) : "—"} />
        <BalCell label="POL" value={matic != null ? fmtBal(matic, 3) : "—"} />
        <BalCell label="Ledger" value={fmtBal(ledger)} />
        <BalCell label="Rewards" value={fmtBal(Number(w.rewards_usdc ?? 0))} />
      </div>

      <div
        className={cn(
          "mt-2 rounded-lg px-2 py-1.5 text-[10px] ring-1",
          funderOk
            ? "bg-success/10 text-success ring-success/25"
            : "bg-warning/10 text-warning ring-warning/25",
        )}
      >
        {funderOk
          ? `CLOB ready · sig ${w.signature_type} · funder ${String(w.funder_address).slice(0, 6)}…${String(w.funder_address).slice(-4)}`
          : "CLOB setup needed · deposit wallet + sig type 3 (POLY_1271)"}
      </div>

      {/* Primary actions */}
      <div className="mt-3 grid grid-cols-2 gap-1.5" onClick={(e) => e.stopPropagation()}>
        <Button
          size="sm"
          className="h-9 gap-1.5 text-xs font-semibold rounded-lg bg-success/15 text-success hover:bg-success/25 border-0"
          disabled={isDisabled || isFrozen}
          onClick={(e) => {
            e.stopPropagation();
            onDeposit();
          }}
        >
          <ArrowDownToLine className="h-3.5 w-3.5" /> Deposit
        </Button>
        <Button
          size="sm"
          className="h-9 gap-1.5 text-xs font-semibold rounded-lg bg-warning/15 text-warning hover:bg-warning/25 border-0"
          disabled={isDisabled || isFrozen}
          onClick={(e) => {
            e.stopPropagation();
            onWithdraw();
          }}
        >
          <ArrowUpFromLine className="h-3.5 w-3.5" /> Withdraw
        </Button>
      </div>

      {/* Secondary row */}
      <div
        className="mt-2 flex items-center justify-between gap-1 border-t border-border/40 pt-2"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-0.5 flex-wrap">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[10px] text-muted-foreground"
            disabled={syncing}
            onClick={(e) => {
              e.stopPropagation();
              onResync();
            }}
          >
            <RefreshCw className={cn("h-3 w-3 mr-1", syncing && "animate-spin")} />
            Sync
          </Button>
          {onClobSetup && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-[10px] text-warning font-semibold"
              onClick={(e) => {
                e.stopPropagation();
                onClobSetup();
              }}
            >
              CLOB setup
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[10px] text-muted-foreground"
            onClick={(e) => {
              e.stopPropagation();
              onTokens();
            }}
          >
            Tokens
          </Button>
          {isAdmin && (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[10px] text-muted-foreground"
                onClick={(e) => {
                  e.stopPropagation();
                  onFreeze();
                }}
              >
                {isFrozen ? "Unfreeze" : "Freeze"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[10px] text-muted-foreground"
                onClick={(e) => {
                  e.stopPropagation();
                  onDisable();
                }}
              >
                {isDisabled ? "Enable" : "Disable"}
              </Button>
            </>
          )}
        </div>
        {isDisabled && onRestore ? (
          <Button
            size="sm"
            variant="secondary"
            className="h-7 px-2 text-[10px]"
            onClick={(e) => {
              e.stopPropagation();
              onRestore();
            }}
          >
            Restore
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
            title={`Archive ${w.label}`}
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}

function BalCell({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div
      className={cn(
        "rounded-lg border px-1.5 py-1.5 min-w-0 text-center",
        accent ? "border-warning/30 bg-warning/8" : "border-border/45 bg-background/30",
      )}
    >
      <div
        className={cn(
          "text-[8px] font-bold uppercase tracking-wider font-display",
          accent ? "text-warning" : "text-muted-foreground",
        )}
      >
        {label}
      </div>
      <div className="mt-0.5 text-[11px] font-num tabular-nums truncate text-foreground">{value}</div>
    </div>
  );
}

function Bal({ label, value }: { label: string; value: number | string | null }) {
  return (
    <div className="rounded-md bg-muted/30 px-2 py-1.5">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-display">
        {label}
      </div>
      <div className="text-sm font-num text-tabular">
        {Number(value ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}
      </div>
    </div>
  );
}

function OnchainPreview({
  address,
  q,
}: {
  address: string;
  q: {
    data?: {
      matic: string;
      usdc: string;
      pUsd?: string;
      usdcNative?: string;
      blockNumber: string;
      fetchedAt: string;
    };
    isLoading: boolean;
    isError: boolean;
    error: unknown;
    isFetching: boolean;
  };
}) {
  return (
    <div className="rounded-md ring-1 ring-border bg-muted/30 p-2.5 mt-1.5 space-y-1.5">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-success font-medium">✓ Valid · Polygon</span>
        <span className="text-muted-foreground">
          {q.isFetching ? "Refreshing…" : q.data ? `Block ${q.data.blockNumber}` : ""}
        </span>
      </div>
      <div className="font-mono text-[11px] break-all text-muted-foreground">{address}</div>
      {q.isLoading ? (
        <div className="text-[11px] text-muted-foreground">Fetching on-chain balances…</div>
      ) : q.isError ? (
        <div className="text-[11px] text-destructive">
          RPC error: {(q.error as Error)?.message ?? "unknown"}
        </div>
      ) : q.data ? (
        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <div className="rounded bg-primary/10 ring-1 ring-primary/25 px-2 py-1.5">
            <div className="text-[10px] text-primary font-semibold">pUSD</div>
            <div className="font-num text-sm">
              {Number(q.data.pUsd ?? 0).toLocaleString(undefined, { maximumFractionDigits: 4 })}
            </div>
          </div>
          <div className="rounded bg-background/60 px-2 py-1.5">
            <div className="text-[10px] text-muted-foreground">USDC</div>
            <div className="font-num text-sm">
              {Number(q.data.usdcNative ?? q.data.usdc).toLocaleString(undefined, {
                maximumFractionDigits: 4,
              })}
            </div>
          </div>
          <div className="rounded bg-background/60 px-2 py-1.5 col-span-2">
            <div className="text-[10px] text-muted-foreground">POL / MATIC</div>
            <div className="font-num text-sm">
              {Number(q.data.matic).toLocaleString(undefined, { maximumFractionDigits: 4 })}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function DiagRow({
  label,
  value,
  mute,
  highlight,
}: {
  label: string;
  value: string;
  mute?: boolean;
  highlight?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span
        className={cn(
          "font-num truncate",
          mute && "text-muted-foreground/60",
          highlight && "text-warning",
        )}
      >
        {value}
      </span>
    </div>
  );
}
