// src/routes/_authenticated/wallets.tsx
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  Award,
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
  Trash2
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
  DialogTrigger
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
  listMyActivity as listMyActivityFn
} from "@/lib/wallet.functions";
import { listMyWallets as listMyWalletsFn } from "@/lib/portfolio.functions";
import { checkAmAdmin } from "@/lib/admin.functions";
import { privateKeyToAccount } from "viem/accounts";
import { isAddress } from "viem";
import { WalletDepositDialog } from "@/components/wallet-deposit-dialog";
import { WalletTokensDialog } from "@/components/wallet-tokens-dialog";
import walletIconUrl from "@/assets/wallet-icon.svg";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
var CustomWalletIcon = (({ className }) => /* @__PURE__ */ jsx("img", { src: walletIconUrl, alt: "", className: cn(className), style: { filter: "brightness(0) invert(1)" } }));
var Route = createFileRoute("/_authenticated/wallets")({
  head: () => ({ meta: [{ title: "Wallets \u2014 Polymarket Liquidity Suite" }] }),
  component: WalletsPage
});
function WalletsPage() {
  const qc = useQueryClient();
  const generateWallet = useServerFn(generateWalletFn);
  const importWallet = useServerFn(importWalletFn);
  const deleteWallet = useServerFn(deleteWalletFn);
  const deposit = useServerFn(depositFunds);
  const withdraw = useServerFn(withdrawFunds);
  const withdrawChain = useServerFn(withdrawOnchainFn);
  const setStatus = useServerFn(setWalletStatus);
  const fetchWallets = useServerFn(listMyWalletsFn);
  const wallets = useQuery({
    queryKey: ["wallets"],
    queryFn: async () => {
      const rows2 = await fetchWallets({ data: void 0 });
      return Array.isArray(rows2) ? rows2 : [];
    },
    retry: 1
  });
  const refreshOnchain = useServerFn(refreshOnchainBalancesFn);
  const reconcileTxs = useServerFn(reconcilePendingTxsFn);
  const scanDeposits = useServerFn(scanMyDepositsFn);
  const [diag, setDiag] = useState({});
  const [syncing, setSyncing] = useState(false);
  const [lastSyncRunAt, setLastSyncRunAt] = useState(null);
  const syncingRef = useRef(false);
  async function syncAllOnchain(targets, opts) {
    if (syncingRef.current || targets.length === 0) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const results = await Promise.allSettled(
        targets.map((w) => refreshOnchain({ data: { wallet_id: w.id } }))
      );
      const now = (/* @__PURE__ */ new Date()).toISOString();
      let totalPusd = 0;
      setDiag((prev) => {
        const next = { ...prev };
        results.forEach((r, i) => {
          const id = targets[i].id;
          if (r.status === "fulfilled") {
            const v = r.value;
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
              fetchedAt: v.fetchedAt
            };
          } else {
            next[id] = { ok: false, error: r.reason?.message ?? "RPC error", fetchedAt: now };
          }
        });
        return next;
      });
      setLastSyncRunAt(now);
      if (opts?.notify) {
        toast.success(
          totalPusd > 0 ? `Synced \xB7 ${totalPusd.toLocaleString(void 0, { maximumFractionDigits: 4 })} pUSD on-chain` : "Synced \xB7 no pUSD found on these addresses"
        );
      }
      qc.invalidateQueries({ queryKey: ["wallets"] });
      try {
        const res = await reconcileTxs();
        if (res && (res.confirmed > 0 || res.failed > 0)) {
          qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
        }
      } catch {
      }
      try {
        const dep = await scanDeposits({ data: { lookback_blocks: 2e4 } });
        if (dep && dep.credited > 0) {
          qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
          qc.invalidateQueries({ queryKey: ["wallets"] });
        }
      } catch {
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }
  useEffect(() => {
    if (!wallets.data) return;
    const real = wallets.data.filter((w) => !w.paper_mode && w.address);
    if (real.length === 0) return;
    syncAllOnchain(real);
    const iv = setInterval(() => {
      if (document.visibilityState === "visible") syncAllOnchain(real);
    }, 3e4);
    return () => clearInterval(iv);
  }, [wallets.data?.map((w) => w.id).join(",")]);
  const listTxsFn = useServerFn(listMyTransactionsFn);
  const listActivityFn = useServerFn(listMyActivityFn);
  const checkAdmin = useServerFn(checkAmAdmin);
  const txs = useQuery({
    queryKey: ["wallet_transactions"],
    queryFn: () => listTxsFn({ data: { limit: 50 } })
  });
  const activity = useQuery({
    queryKey: ["wallet_activity"],
    queryFn: () => listActivityFn({ data: { limit: 30 } })
  });
  const isAdminQ = useQuery({
    queryKey: ["is-admin"],
    queryFn: async () => (await checkAdmin()).isAdmin
  });
  const rewards = useQuery({
    queryKey: ["rewards-total"],
    queryFn: async () => {
      const { data, error } = await supabase.from("rewards").select("total,claimed_at");
      if (error) throw error;
      const all = data ?? [];
      const unclaimed = all.filter((r) => !r.claimed_at).reduce((s, r) => s + Number(r.total ?? 0), 0);
      const lifetime = all.reduce((s, r) => s + Number(r.total ?? 0), 0);
      return { unclaimed, lifetime };
    }
  });
  const claimRewards = useServerFn(claimRewardsFn);
  const claimRewardsChain = useServerFn(claimRewardsOnchainFn);
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimWalletId, setClaimWalletId] = useState("");
  const claimMut = useMutation({
    mutationFn: async (wallet_id) => {
      const w = (wallets.data ?? []).find((x) => x.id === wallet_id);
      if (w && !w.paper_mode) return claimRewardsChain({ data: { wallet_id, chain: "polygon" } });
      return claimRewards({ data: { wallet_id } });
    },
    onSuccess: (res) => {
      if (!res.claimed) {
        toast.info("Nothing to claim");
        return;
      }
      const pending = res.tx_hash;
      toast.success(
        pending ? `On-chain payout broadcast: $${res.amount.toLocaleString(void 0, { maximumFractionDigits: 2 })} \u2014 confirming\u2026` : `Claimed $${res.amount.toLocaleString(void 0, { maximumFractionDigits: 2 })} into wallet`
      );
      setClaimOpen(false);
      qc.invalidateQueries({ queryKey: ["rewards-total"] });
      qc.invalidateQueries({ queryKey: ["wallets"] });
      qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
    },
    onError: (e) => toast.error(e.message)
  });
  useRealtimeInvalidate("wallets", ["wallets"]);
  useRealtimeInvalidate("wallet_transactions", ["wallet_transactions"]);
  useRealtimeInvalidate("wallet_transactions", ["wallets"]);
  useRealtimeInvalidate("wallet_activity", ["wallet_activity"]);
  useRealtimeInvalidate("positions", ["wallets"]);
  useRealtimeInvalidate("rewards", ["rewards-total"]);
  const rows = wallets.data ?? [];
  const liveRows = rows.filter((w) => !w.paper_mode);
  const paperRows = rows.filter((w) => w.paper_mode);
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
        onchainReady: a.onchainReady || !!d?.ok && !w.paper_mode
      };
    },
    { usdc: 0, yes: 0, no: 0, onchainReady: false }
  );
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
        rewards: a.rewards + Number(w.rewards_usdc ?? 0),
        synced: a.synced + (d?.ok ? 1 : 0)
      };
    },
    { pUsd: 0, usdc: 0, usdce: 0, matic: 0, ledger: 0, yes: 0, no: 0, rewards: 0, synced: 0 }
  );
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("generate");
  const [label, setLabel] = useState("");
  const [role, setRole] = useState("Maker");
  const [privateKey, setPrivateKey] = useState("");
  const [address, setAddress] = useState("");
  const [generated, setGenerated] = useState(null);
  function resetAdd() {
    setLabel("");
    setRole("Maker");
    setPrivateKey("");
    setAddress("");
    setGenerated(null);
    setTab("generate");
  }
  const previewFn = useServerFn(previewAddressOnchain);
  const pkTrim = privateKey.trim();
  const pkNormalized = pkTrim && !pkTrim.startsWith("0x") ? `0x${pkTrim}` : pkTrim;
  const pkValid = /^0x[a-fA-F0-9]{64}$/.test(pkNormalized);
  let derivedFromKey = null;
  if (pkValid) {
    try {
      derivedFromKey = privateKeyToAccount(pkNormalized).address;
    } catch {
      derivedFromKey = null;
    }
  }
  const addrTrim = address.trim();
  const addrValid = isAddress(addrTrim);
  const previewAddr = tab === "import" ? derivedFromKey : tab === "watch" && addrValid ? addrTrim : null;
  const onchain = useQuery({
    queryKey: ["onchain-preview", previewAddr],
    queryFn: () => previewFn({ data: { address: previewAddr } }),
    enabled: !!previewAddr && open,
    refetchInterval: open && previewAddr ? 12e3 : false,
    staleTime: 8e3
  });
  const genMut = useMutation({
    mutationFn: () => generateWallet({ data: { label: label.trim(), role } }),
    onSuccess: (res) => {
      setGenerated({ address: res.address, privateKey: res.privateKey });
      toast.success("Wallet generated \u2014 save your private key now");
      qc.invalidateQueries({ queryKey: ["wallets"] });
    },
    onError: (e) => toast.error(e.message)
  });
  const importMut = useMutation({
    mutationFn: () => importWallet({ data: {
      label: label.trim(),
      role,
      ...tab === "import" ? { private_key: pkNormalized } : { address: addrTrim }
    } }),
    onSuccess: (res) => {
      const r = res;
      if (r.reclaimed) {
        toast.success("Wallet attached to this account (moved from previous login)");
      } else if (r.alreadyOwned) {
        toast.success("Wallet already on this account \u2014 updated");
      } else {
        toast.success(tab === "import" ? "Wallet imported" : "Wallet added (watch-only)");
      }
      setOpen(false);
      resetAdd();
      qc.invalidateQueries({ queryKey: ["wallets"] });
      qc.invalidateQueries({ queryKey: ["portfolio"] });
    },
    onError: (e) => toast.error(e.message)
  });
  const delMut = useMutation({
    mutationFn: (id) => deleteWallet({ data: { wallet_id: id } }),
    onSuccess: () => {
      toast.success("Wallet removed");
      qc.invalidateQueries({ queryKey: ["wallets"] });
    },
    onError: (e) => toast.error(e.message)
  });
  function copy(text, what) {
    navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`));
  }
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveKind, setMoveKind] = useState("deposit");
  const [moveWalletId, setMoveWalletId] = useState("");
  const [moveAmount, setMoveAmount] = useState("");
  const [moveTo, setMoveTo] = useState("");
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
        return withdrawChain({ data: { wallet_id: moveWalletId, to_address: moveTo, amount, chain: "polygon" } });
      }
      const fn = moveKind === "deposit" ? deposit : withdraw;
      return fn({ data: { wallet_id: moveWalletId, amount, token: "pUSD" } });
    },
    onSuccess: (res) => {
      const hash = res.tx_hash;
      toast.success(hash ? `Broadcast ${hash.slice(0, 10)}\u2026 \u2014 confirming on-chain` : `${moveKind} confirmed`);
      setMoveOpen(false);
      setMoveAmount("");
      setMoveTo("");
      qc.invalidateQueries({ queryKey: ["wallets"] });
      qc.invalidateQueries({ queryKey: ["wallet_transactions"] });
    },
    onError: (e) => toast.error(e.message)
  });
  const freezeMut = useMutation({
    mutationFn: (v) => setStatus({ data: { wallet_id: v.id, status: v.status } }),
    onSuccess: () => {
      toast.success("Wallet status updated");
      qc.invalidateQueries({ queryKey: ["wallets"] });
    },
    onError: (e) => toast.error(e.message)
  });
  const [onchainOpen, setOnchainOpen] = useState(false);
  const [onchainWallet, setOnchainWallet] = useState(null);
  const [tokensWallet, setTokensWallet] = useState(null);
  const [txOpen, setTxOpen] = useState(false);
  const [actOpen, setActOpen] = useState(false);
  const [detailWallet, setDetailWallet] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [revealed, setRevealed] = useState(null);
  const [showKey, setShowKey] = useState(false);
  const revealKey = useServerFn(revealWalletPrivateKeyFn);
  const revealMut = useMutation({
    mutationFn: (wallet_id) => revealKey({ data: { wallet_id } }),
    onSuccess: (res) => {
      setRevealed({ privateKey: res.privateKey, exportedAt: res.exportedAt });
      setShowKey(true);
    },
    onError: (e) => toast.error(e.message)
  });
  useEffect(() => {
    if (!detailWallet) {
      setQrDataUrl("");
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(detailWallet.address, { width: 240, margin: 1, color: { dark: "#000000", light: "#ffffff" } }).then((url) => {
      if (!cancelled) setQrDataUrl(url);
    }).catch(() => {
      if (!cancelled) setQrDataUrl("");
    });
    return () => {
      cancelled = true;
    };
  }, [detailWallet]);
  function openDetail(w) {
    setDetailWallet(w);
    setRevealed(null);
    setShowKey(false);
  }
  function closeDetail(open2) {
    if (open2) return;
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
      exportedAt: revealed?.exportedAt ?? (/* @__PURE__ */ new Date()).toISOString(),
      warning: "Anyone with this private key controls the wallet. Store it offline."
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safe = detailWallet.label.replace(/[^a-z0-9-_]+/gi, "_").slice(0, 40) || "wallet";
    a.href = url;
    a.download = `${safe}-${detailWallet.address.slice(0, 8)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success("Export downloaded");
  }
  function openMove(kind, walletId) {
    if (kind === "deposit") {
      const w = (wallets.data ?? []).find((x) => x.id === walletId);
      if (w && !w.paper_mode) {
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
  return /* @__PURE__ */ jsxs("div", { className: "space-y-5 sm:space-y-6", children: [
    /* @__PURE__ */ jsx(
      PageHeader,
      {
        title: "Live Wallets",
        subtitle: liveRows.length > 0 ? `${liveRows.length} live \xB7 ${liveTotals.synced}/${liveRows.length} synced \xB7 all balances` : "Import or generate a live wallet \xB7 paper wallets listed below",
        actions: /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-1.5", children: [
          /* @__PURE__ */ jsxs(
            Button,
            {
              size: "sm",
              variant: "secondary",
              className: "gap-1.5",
              onClick: () => setTxOpen(true),
              children: [
                /* @__PURE__ */ jsx(Activity, { className: "h-3.5 w-3.5" }),
                " Tx",
                /* @__PURE__ */ jsx("span", { className: "ml-1 rounded bg-muted px-1.5 py-0.5 text-[10px] tabular-nums", children: (txs.data ?? []).length })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            Button,
            {
              size: "sm",
              variant: "secondary",
              className: "gap-1.5",
              onClick: () => setActOpen(true),
              children: [
                /* @__PURE__ */ jsx(Activity, { className: "h-3.5 w-3.5" }),
                " Activity"
              ]
            }
          ),
          /* @__PURE__ */ jsxs(Dialog, { open, onOpenChange: (v) => {
            setOpen(v);
            if (!v) resetAdd();
          }, children: [
            /* @__PURE__ */ jsx(DialogTrigger, { asChild: true, children: /* @__PURE__ */ jsxs(Button, { size: "sm", className: "gap-1.5", children: [
              /* @__PURE__ */ jsx(Plus, { className: "h-3.5 w-3.5" }),
              " Add wallet"
            ] }) }),
            /* @__PURE__ */ jsxs(DialogContent, { className: "max-w-md", children: [
              /* @__PURE__ */ jsxs(DialogHeader, { children: [
                /* @__PURE__ */ jsx(DialogTitle, { children: "Add wallet" }),
                /* @__PURE__ */ jsx(DialogDescription, { children: "Generate a new Polygon wallet, import one with a private key, or track an address." })
              ] }),
              generated ? /* @__PURE__ */ jsxs("div", { className: "space-y-3", children: [
                /* @__PURE__ */ jsx("div", { className: "rounded-md bg-warning/10 ring-1 ring-warning/30 p-3 text-xs text-warning", children: "Save this private key now \u2014 we do NOT store it. You will not see it again." }),
                /* @__PURE__ */ jsxs("div", { className: "space-y-1.5", children: [
                  /* @__PURE__ */ jsx(Label, { children: "Address" }),
                  /* @__PURE__ */ jsxs("div", { className: "flex gap-1.5", children: [
                    /* @__PURE__ */ jsx(Input, { readOnly: true, value: generated.address, className: "font-mono text-xs" }),
                    /* @__PURE__ */ jsx(Button, { size: "icon", variant: "secondary", "aria-label": "Copy address", onClick: () => copy(generated.address, "Address"), children: /* @__PURE__ */ jsx(Copy, { className: "h-3.5 w-3.5", "aria-hidden": "true" }) })
                  ] })
                ] }),
                /* @__PURE__ */ jsxs("div", { className: "space-y-1.5", children: [
                  /* @__PURE__ */ jsx(Label, { children: "Private key" }),
                  /* @__PURE__ */ jsxs("div", { className: "flex gap-1.5", children: [
                    /* @__PURE__ */ jsx(Input, { readOnly: true, value: generated.privateKey, className: "font-mono text-xs" }),
                    /* @__PURE__ */ jsx(Button, { size: "icon", variant: "secondary", "aria-label": "Copy private key", onClick: () => copy(generated.privateKey, "Private key"), children: /* @__PURE__ */ jsx(Copy, { className: "h-3.5 w-3.5", "aria-hidden": "true" }) })
                  ] })
                ] }),
                /* @__PURE__ */ jsx(DialogFooter, { children: /* @__PURE__ */ jsx(Button, { onClick: () => {
                  setOpen(false);
                  resetAdd();
                }, children: "I've saved it \u2014 close" }) })
              ] }) : /* @__PURE__ */ jsxs(Tabs, { value: tab, onValueChange: (v) => setTab(v), children: [
                /* @__PURE__ */ jsxs(TabsList, { className: "grid grid-cols-3 w-full", children: [
                  /* @__PURE__ */ jsx(TabsTrigger, { value: "generate", children: "Generate" }),
                  /* @__PURE__ */ jsx(TabsTrigger, { value: "import", children: "Import key" }),
                  /* @__PURE__ */ jsx(TabsTrigger, { value: "watch", children: "Watch-only" })
                ] }),
                /* @__PURE__ */ jsxs("div", { className: "space-y-3 mt-3", children: [
                  /* @__PURE__ */ jsxs("div", { className: "space-y-1.5", children: [
                    /* @__PURE__ */ jsx(Label, { htmlFor: "label", children: "Label" }),
                    /* @__PURE__ */ jsx(Input, { id: "label", value: label, onChange: (e) => setLabel(e.target.value), placeholder: "My trading wallet" })
                  ] }),
                  /* @__PURE__ */ jsxs("div", { className: "space-y-1.5", children: [
                    /* @__PURE__ */ jsx(Label, { htmlFor: "role", children: "Role" }),
                    /* @__PURE__ */ jsxs(
                      "select",
                      {
                        id: "role",
                        value: role,
                        onChange: (e) => setRole(e.target.value),
                        className: "w-full rounded-md bg-muted/40 px-2 py-1.5 text-sm ring-1 ring-border",
                        children: [
                          /* @__PURE__ */ jsx("option", { value: "Maker", children: "Maker" }),
                          /* @__PURE__ */ jsx("option", { value: "Taker", children: "Taker" })
                        ]
                      }
                    )
                  ] }),
                  /* @__PURE__ */ jsx(TabsContent, { value: "generate", className: "m-0 text-xs text-muted-foreground", children: "A fresh Polygon keypair is created in the server. The private key is shown to you once \u2014 copy it to a safe place. We store only the address." }),
                  /* @__PURE__ */ jsxs(TabsContent, { value: "import", className: "m-0 space-y-1.5", children: [
                    /* @__PURE__ */ jsx(Label, { htmlFor: "pk", children: "Private key" }),
                    /* @__PURE__ */ jsx(
                      Input,
                      {
                        id: "pk",
                        type: "password",
                        value: privateKey,
                        onChange: (e) => setPrivateKey(e.target.value),
                        placeholder: "0x\u2026",
                        className: "font-mono"
                      }
                    ),
                    pkTrim && !pkValid && /* @__PURE__ */ jsx("p", { className: "text-[11px] text-destructive", children: "Invalid private key \u2014 must be 64 hex chars (with or without 0x)." }),
                    /* @__PURE__ */ jsx("p", { className: "text-[11px] text-muted-foreground", children: "Address is derived in your browser. The key is encrypted server-side for signing. If this address was imported under another email, importing again attaches it to this login." }),
                    previewAddr && /* @__PURE__ */ jsx(OnchainPreview, { address: previewAddr, q: onchain })
                  ] }),
                  /* @__PURE__ */ jsxs(TabsContent, { value: "watch", className: "m-0 space-y-1.5", children: [
                    /* @__PURE__ */ jsx(Label, { htmlFor: "addr", children: "Polygon address" }),
                    /* @__PURE__ */ jsx(
                      Input,
                      {
                        id: "addr",
                        value: address,
                        onChange: (e) => setAddress(e.target.value),
                        placeholder: "0x\u2026",
                        className: "font-mono"
                      }
                    ),
                    addrTrim && !addrValid && /* @__PURE__ */ jsx("p", { className: "text-[11px] text-destructive", children: "Invalid address." }),
                    /* @__PURE__ */ jsx("p", { className: "text-[11px] text-muted-foreground", children: "Track balances only \u2014 no signing." }),
                    previewAddr && /* @__PURE__ */ jsx(OnchainPreview, { address: previewAddr, q: onchain })
                  ] })
                ] }),
                /* @__PURE__ */ jsxs(DialogFooter, { className: "mt-4", children: [
                  /* @__PURE__ */ jsx(Button, { variant: "ghost", onClick: () => {
                    setOpen(false);
                    resetAdd();
                  }, children: "Cancel" }),
                  tab === "generate" ? /* @__PURE__ */ jsx(Button, { onClick: () => genMut.mutate(), disabled: genMut.isPending || !label.trim(), children: genMut.isPending ? "Generating\u2026" : "Generate wallet" }) : /* @__PURE__ */ jsx(
                    Button,
                    {
                      onClick: () => importMut.mutate(),
                      disabled: importMut.isPending || !label.trim() || (tab === "import" ? !pkValid : !addrValid),
                      children: importMut.isPending ? "Adding\u2026" : tab === "import" ? "Import wallet" : "Add watch-only"
                    }
                  )
                ] })
              ] })
            ] })
          ] })
        ] })
      }
    ),
    /* @__PURE__ */ jsxs("section", { className: "relative overflow-hidden rounded-2xl border border-warning/30 bg-gradient-to-br from-warning/[0.10] via-card/80 to-card/40 p-3.5 sm:p-4 shadow-xl", children: [
      /* @__PURE__ */ jsx("div", { className: "pointer-events-none absolute -top-16 -right-12 h-40 w-40 rounded-full bg-warning/20 blur-3xl opacity-50" }),
      /* @__PURE__ */ jsxs("div", { className: "relative flex flex-wrap items-start justify-between gap-3 mb-3", children: [
        /* @__PURE__ */ jsxs("div", { children: [
          /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2", children: [
            /* @__PURE__ */ jsx("span", { className: "rounded-full bg-warning/15 text-warning ring-1 ring-warning/35 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider", children: "Live treasury" }),
            /* @__PURE__ */ jsxs("span", { className: "text-[11px] text-muted-foreground", children: [
              liveRows.length,
              " wallet",
              liveRows.length === 1 ? "" : "s"
            ] })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "mt-1 text-2xl sm:text-3xl font-num text-foreground", children: [
            "$",
            liveTotals.pUsd.toLocaleString(void 0, { maximumFractionDigits: 2, minimumFractionDigits: 2 }),
            /* @__PURE__ */ jsx("span", { className: "ml-1.5 text-sm font-semibold font-display text-warning", children: "pUSD" })
          ] })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap gap-1.5", children: [
          /* @__PURE__ */ jsxs(
            Button,
            {
              size: "sm",
              variant: "secondary",
              className: "h-8 gap-1.5 text-xs",
              disabled: syncing || liveRows.length === 0,
              onClick: () => {
                const real = liveRows.filter((w) => w.address);
                syncAllOnchain(real, { notify: true });
              },
              children: [
                /* @__PURE__ */ jsx(RefreshCw, { className: cn("h-3.5 w-3.5", syncing && "animate-spin") }),
                syncing ? "Syncing\u2026" : "Sync chain"
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            Button,
            {
              size: "sm",
              className: "h-8 gap-1.5 text-xs",
              disabled: !(rewards.data?.unclaimed ?? 0) || liveRows.length === 0,
              onClick: () => {
                const def = liveRows.find((w) => w.status === "active") ?? liveRows[0];
                setClaimWalletId(def?.id ?? "");
                setClaimOpen(true);
              },
              children: [
                /* @__PURE__ */ jsx(Award, { className: "h-3.5 w-3.5" }),
                " Claim"
              ]
            }
          )
        ] })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "relative grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-1.5 sm:gap-2", children: [
        /* @__PURE__ */ jsx(LiveTot, { label: "pUSD", value: fmtBal(liveTotals.pUsd), accent: true }),
        /* @__PURE__ */ jsx(LiveTot, { label: "USDC", value: fmtBal(liveTotals.usdc) }),
        /* @__PURE__ */ jsx(LiveTot, { label: "USDC.e", value: fmtBal(liveTotals.usdce) }),
        /* @__PURE__ */ jsx(LiveTot, { label: "POL", value: fmtBal(liveTotals.matic, 4) }),
        /* @__PURE__ */ jsx(LiveTot, { label: "Ledger", value: fmtBal(liveTotals.ledger) }),
        /* @__PURE__ */ jsx(LiveTot, { label: "YES", value: fmtBal(liveTotals.yes) }),
        /* @__PURE__ */ jsx(LiveTot, { label: "NO", value: fmtBal(liveTotals.no) }),
        /* @__PURE__ */ jsx(
          LiveTot,
          {
            label: "Rewards",
            value: fmtBal(rewards.data?.unclaimed ?? liveTotals.rewards)
          }
        )
      ] }),
      liveRows.length > 0 && /* @__PURE__ */ jsxs("div", { className: "relative mt-2 text-[10px] text-muted-foreground", children: [
        "Last sync ",
        lastSyncRunAt ? new Date(lastSyncRunAt).toLocaleTimeString() : "\u2014",
        liveTotals.synced < liveRows.length && " \xB7 some wallets still syncing"
      ] })
    ] }),
    wallets.isError && /* @__PURE__ */ jsxs("div", { className: "rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive", children: [
      "Could not load wallets: ",
      wallets.error?.message ?? "unknown error",
      ".",
      " ",
      /* @__PURE__ */ jsx("button", { type: "button", className: "underline font-medium", onClick: () => wallets.refetch(), children: "Retry" })
    ] }),
    !wallets.isLoading && !wallets.isError && liveRows.length === 0 && paperRows.length > 0 && /* @__PURE__ */ jsxs("div", { className: "rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm", children: [
      /* @__PURE__ */ jsx("div", { className: "font-medium text-foreground", children: "No live / imported wallet on this login" }),
      /* @__PURE__ */ jsxs("p", { className: "mt-1 text-muted-foreground text-xs leading-relaxed", children: [
        "You only have paper wallets here. If you imported a private key under a different email (e.g. learner@\u2026), open ",
        /* @__PURE__ */ jsx("strong", { children: "Add wallet \u2192 Import" }),
        " and paste the same private key \u2014 it will attach to this account."
      ] }),
      /* @__PURE__ */ jsxs(Button, { size: "sm", className: "mt-2 gap-1.5", onClick: () => {
        setTab("import");
        setOpen(true);
      }, children: [
        /* @__PURE__ */ jsx(Plus, { className: "h-3.5 w-3.5" }),
        " Import live wallet"
      ] })
    ] }),
    !wallets.isLoading && !wallets.isError && rows.length === 0 && /* @__PURE__ */ jsxs("div", { className: "glass rounded-2xl p-10 flex flex-col items-center text-center", children: [
      /* @__PURE__ */ jsx("div", { className: "grid h-14 w-14 place-items-center rounded-2xl bg-primary/15 ring-1 ring-primary/30 mb-4", children: /* @__PURE__ */ jsx(CustomWalletIcon, { className: "h-6 w-6" }) }),
      /* @__PURE__ */ jsx("h3", { className: "text-lg font-semibold", children: "No wallets yet" }),
      /* @__PURE__ */ jsx("p", { className: "text-sm text-muted-foreground mt-1 max-w-md", children: "Add your first Polygon wallet to start trading. Generate a fresh keypair, import an existing private key, or track an address in watch-only mode." }),
      /* @__PURE__ */ jsxs(Button, { className: "mt-5 gap-1.5", onClick: () => setOpen(true), children: [
        /* @__PURE__ */ jsx(Plus, { className: "h-4 w-4" }),
        " Add your first wallet"
      ] })
    ] }),
    liveRows.length > 0 && /* @__PURE__ */ jsxs("div", { className: "space-y-2.5", children: [
      /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2", children: [
        /* @__PURE__ */ jsx("span", { className: "text-[10px] font-bold uppercase tracking-[0.16em] text-warning", children: "Live wallets" }),
        /* @__PURE__ */ jsx("div", { className: "h-px flex-1 bg-gradient-to-r from-warning/40 to-transparent" }),
        /* @__PURE__ */ jsxs("span", { className: "text-[10px] text-muted-foreground", children: [
          liveRows.length,
          " named"
        ] })
      ] }),
      /* @__PURE__ */ jsx("div", { className: "grid gap-3 md:grid-cols-2 xl:grid-cols-3", children: liveRows.map((w) => /* @__PURE__ */ jsx(
        LiveWalletProCard,
        {
          w,
          diag: diag[w.id],
          syncing: syncing && !diag[w.id],
          isAdmin: !!isAdminQ.data,
          onOpen: () => openDetail({
            id: w.id,
            label: w.label,
            address: w.address,
            network: w.network,
            source: w.source
          }),
          onCopy: () => copy(w.address, "Address"),
          onDeposit: () => openMove("deposit", w.id),
          onWithdraw: () => openMove("withdraw", w.id),
          onTokens: () => setTokensWallet({ address: w.address, label: w.label }),
          onResync: () => syncAllOnchain([{ id: w.id, address: w.address }], { notify: true }),
          onFreeze: () => freezeMut.mutate({
            id: w.id,
            status: w.status === "frozen" ? "active" : "frozen"
          }),
          onDisable: () => freezeMut.mutate({
            id: w.id,
            status: w.status === "disabled" ? "active" : "disabled"
          }),
          onDelete: () => {
            if (confirm(
              `Delete wallet "${w.label}"? This removes its positions, orders, and history.`
            )) {
              delMut.mutate(w.id);
            }
          }
        },
        w.id
      )) })
    ] }),
    paperRows.length > 0 && /* @__PURE__ */ jsxs("div", { className: "space-y-2.5", children: [
      /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2", children: [
        /* @__PURE__ */ jsx("span", { className: "text-[10px] font-bold uppercase tracking-[0.16em] text-primary", children: "Paper wallets" }),
        /* @__PURE__ */ jsx("div", { className: "h-px flex-1 bg-gradient-to-r from-primary/40 to-transparent" }),
        /* @__PURE__ */ jsx("span", { className: "text-[10px] text-muted-foreground", children: paperRows.length })
      ] }),
      /* @__PURE__ */ jsx("div", { className: "grid gap-3 md:grid-cols-2 xl:grid-cols-3", children: paperRows.map((w) => {
        const shortAddr = `${w.address.slice(0, 6)}\u2026${w.address.slice(-4)}`;
        const isFrozen = w.status === "frozen";
        const isDisabled = w.status === "disabled";
        return /* @__PURE__ */ jsxs(
          "div",
          {
            role: "button",
            tabIndex: 0,
            onClick: () => openDetail({ id: w.id, label: w.label, address: w.address, network: w.network, source: w.source }),
            onKeyDown: (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                openDetail({ id: w.id, label: w.label, address: w.address, network: w.network, source: w.source });
              }
            },
            className: cn(
              "group relative overflow-hidden rounded-2xl border border-primary/25 bg-card/60 backdrop-blur-xl p-4 shadow-lg transition-all hover:-translate-y-0.5 hover:border-primary/40 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
              isFrozen && "ring-1 ring-warning/30",
              isDisabled && "ring-1 ring-destructive/30 opacity-80"
            ),
            children: [
              /* @__PURE__ */ jsxs("div", { className: "relative flex items-start gap-3", children: [
                /* @__PURE__ */ jsx("div", { className: "grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/15 ring-1 ring-primary/30", children: /* @__PURE__ */ jsx(CustomWalletIcon, { className: "h-5 w-5" }) }),
                /* @__PURE__ */ jsxs("div", { className: "min-w-0 flex-1", children: [
                  /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2", children: [
                    /* @__PURE__ */ jsx("div", { className: "text-sm font-semibold truncate", children: w.label }),
                    /* @__PURE__ */ jsx("span", { className: "shrink-0 rounded-md border border-border/60 bg-background/50 px-1.5 py-0.5 text-[9px] uppercase tracking-widest text-muted-foreground", children: w.role }),
                    /* @__PURE__ */ jsx("span", { className: "rounded-full bg-primary/15 text-primary ring-1 ring-primary/30 px-2 py-0.5 text-[9px] font-bold tracking-widest", children: "PAPER" })
                  ] }),
                  /* @__PURE__ */ jsxs(
                    "button",
                    {
                      type: "button",
                      onClick: (e) => {
                        e.stopPropagation();
                        copy(w.address, "Address");
                      },
                      title: `Copy ${w.address}`,
                      className: "mt-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground font-mono hover:text-foreground transition",
                      children: [
                        shortAddr,
                        /* @__PURE__ */ jsx(Copy, { className: "h-3 w-3", "aria-hidden": "true" })
                      ]
                    }
                  )
                ] })
              ] }),
              /* @__PURE__ */ jsx("div", { className: "relative mt-3 rounded-xl border border-border/50 bg-background/40 p-3", children: (() => {
                const ledger = Number(w.balance_usdc ?? 0);
                return /* @__PURE__ */ jsxs(Fragment, { children: [
                  /* @__PURE__ */ jsx("div", { className: "text-[10px] font-bold uppercase tracking-widest text-primary font-display", children: "Paper pUSD" }),
                  /* @__PURE__ */ jsxs("div", { className: "mt-0.5 text-2xl font-num text-foreground", children: [
                    "$",
                    ledger.toLocaleString(void 0, { maximumFractionDigits: 2, minimumFractionDigits: 2 }),
                    /* @__PURE__ */ jsx("span", { className: "ml-1.5 text-sm font-medium font-display text-primary", children: "pUSD" })
                  ] }),
                  /* @__PURE__ */ jsxs("div", { className: "mt-2 grid grid-cols-2 gap-2 text-xs", children: [
                    /* @__PURE__ */ jsx(Bal, { label: "YES", value: w.balance_yes }),
                    /* @__PURE__ */ jsx(Bal, { label: "NO", value: w.balance_no })
                  ] })
                ] });
              })() }),
              /* @__PURE__ */ jsxs("div", { className: "relative mt-3 grid grid-cols-2 gap-2", onClick: (e) => e.stopPropagation(), children: [
                /* @__PURE__ */ jsxs(
                  Button,
                  {
                    size: "sm",
                    variant: "secondary",
                    className: "h-8 gap-1.5 text-xs",
                    disabled: isDisabled || isFrozen,
                    onClick: (e) => {
                      e.stopPropagation();
                      openMove("deposit", w.id);
                    },
                    children: [
                      /* @__PURE__ */ jsx(ArrowDownToLine, { className: "h-3.5 w-3.5" }),
                      " Deposit"
                    ]
                  }
                ),
                /* @__PURE__ */ jsxs(
                  Button,
                  {
                    size: "sm",
                    variant: "secondary",
                    className: "h-8 gap-1.5 text-xs",
                    disabled: isDisabled || isFrozen,
                    onClick: (e) => {
                      e.stopPropagation();
                      openMove("withdraw", w.id);
                    },
                    children: [
                      /* @__PURE__ */ jsx(ArrowUpFromLine, { className: "h-3.5 w-3.5" }),
                      " Withdraw"
                    ]
                  }
                )
              ] })
            ]
          },
          w.id
        );
      }) })
    ] }),
    wallets.isLoading && /* @__PURE__ */ jsx("div", { className: "grid gap-3 md:grid-cols-2 xl:grid-cols-3", children: Array.from({ length: 3 }).map((_, i) => /* @__PURE__ */ jsxs("div", { className: "rounded-2xl border border-border/50 p-5 animate-pulse", children: [
      /* @__PURE__ */ jsx("div", { className: "h-10 w-40 rounded bg-muted/40" }),
      /* @__PURE__ */ jsx("div", { className: "mt-4 h-16 rounded bg-muted/30" })
    ] }, i)) }),
    /* @__PURE__ */ jsx(Dialog, { open: txOpen, onOpenChange: setTxOpen, children: /* @__PURE__ */ jsxs(DialogContent, { className: "max-w-3xl p-4 sm:p-6", children: [
      /* @__PURE__ */ jsxs(DialogHeader, { children: [
        /* @__PURE__ */ jsx(DialogTitle, { children: "Transactions" }),
        /* @__PURE__ */ jsxs(DialogDescription, { children: [
          "Last ",
          (txs.data ?? []).length,
          " movements (realtime)"
        ] })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "max-h-[65vh] overflow-auto -mx-4 sm:mx-0", children: [
        /* @__PURE__ */ jsxs("ul", { className: "sm:hidden divide-y divide-border/60", children: [
          (txs.data ?? []).map((t) => {
            const hash = t.tx_hash;
            const chain = t.chain ?? "polygon";
            const address2 = t.to_address;
            const from = t.from_address;
            const url = hash ? explorerTx(chain, hash) : null;
            return /* @__PURE__ */ jsxs("li", { className: "px-4 py-3", children: [
              /* @__PURE__ */ jsxs("div", { className: "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2", children: [
                /* @__PURE__ */ jsxs("div", { className: "min-w-0", children: [
                  /* @__PURE__ */ jsxs("div", { className: "flex items-center gap-2", children: [
                    /* @__PURE__ */ jsx("span", { className: cn(
                      "text-xs font-medium capitalize",
                      t.type === "deposit" && "text-success",
                      t.type === "withdraw" && "text-warning",
                      t.type === "fee" && "text-destructive",
                      t.type === "reward" && "text-primary"
                    ), children: t.type }),
                    /* @__PURE__ */ jsx("span", { className: cn(
                      "inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] ring-1",
                      t.status === "confirmed" && "bg-success/10 text-success ring-success/30",
                      t.status === "pending" && "bg-warning/10 text-warning ring-warning/30",
                      t.status === "failed" && "bg-destructive/10 text-destructive ring-destructive/30"
                    ), children: t.status })
                  ] }),
                  /* @__PURE__ */ jsx("div", { className: "mt-0.5 text-[11px] text-muted-foreground", children: new Date(t.created_at).toLocaleString() })
                ] }),
                /* @__PURE__ */ jsxs("div", { className: "text-right shrink-0", children: [
                  /* @__PURE__ */ jsx("div", { className: "text-sm font-num text-tabular", children: Number(t.amount).toLocaleString(void 0, { maximumFractionDigits: 4 }) }),
                  /* @__PURE__ */ jsx("div", { className: "text-[10px] text-muted-foreground", children: t.token })
                ] })
              ] }),
              (address2 || from || url) && /* @__PURE__ */ jsxs("div", { className: "mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-muted-foreground", children: [
                from && t.type === "deposit" && /* @__PURE__ */ jsxs("span", { children: [
                  "from ",
                  from.slice(0, 6),
                  "\u2026",
                  from.slice(-4)
                ] }),
                address2 && t.type === "withdraw" && /* @__PURE__ */ jsxs("span", { children: [
                  "to ",
                  address2.slice(0, 6),
                  "\u2026",
                  address2.slice(-4)
                ] }),
                url && /* @__PURE__ */ jsxs(
                  "a",
                  {
                    href: url,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    className: "inline-flex items-center gap-1 text-primary hover:underline",
                    title: hash ?? "",
                    children: [
                      hash.slice(0, 6),
                      "\u2026",
                      hash.slice(-4),
                      /* @__PURE__ */ jsx(ExternalLink, { className: "h-3 w-3" })
                    ]
                  }
                )
              ] })
            ] }, t.id);
          }),
          (txs.data ?? []).length === 0 && /* @__PURE__ */ jsx("li", { className: "px-4 py-6 text-center text-xs text-muted-foreground", children: "No transactions yet" })
        ] }),
        /* @__PURE__ */ jsxs("table", { className: "hidden sm:table w-full text-sm", children: [
          /* @__PURE__ */ jsx("thead", { className: "text-left text-[11px] uppercase tracking-wider text-muted-foreground", children: /* @__PURE__ */ jsxs("tr", { children: [
            /* @__PURE__ */ jsx("th", { className: "px-3 py-2 font-medium", children: "Time" }),
            /* @__PURE__ */ jsx("th", { className: "px-3 py-2 font-medium", children: "Type" }),
            /* @__PURE__ */ jsx("th", { className: "px-3 py-2 font-medium", children: "Token" }),
            /* @__PURE__ */ jsx("th", { className: "px-3 py-2 font-medium text-right", children: "Amount" }),
            /* @__PURE__ */ jsx("th", { className: "px-3 py-2 font-medium", children: "Status" }),
            /* @__PURE__ */ jsx("th", { className: "px-3 py-2 font-medium", children: "Wallet / To" }),
            /* @__PURE__ */ jsx("th", { className: "px-3 py-2 font-medium", children: "Tx" })
          ] }) }),
          /* @__PURE__ */ jsxs("tbody", { children: [
            (txs.data ?? []).map((t) => {
              const hash = t.tx_hash;
              const chain = t.chain ?? "polygon";
              const address2 = t.to_address;
              const url = hash ? explorerTx(chain, hash) : null;
              return /* @__PURE__ */ jsxs("tr", { className: "border-t border-border/60", children: [
                /* @__PURE__ */ jsx("td", { className: "px-3 py-1.5 text-[11px] text-muted-foreground", children: new Date(t.created_at).toLocaleString() }),
                /* @__PURE__ */ jsx("td", { className: "px-3 py-1.5", children: /* @__PURE__ */ jsx("span", { className: cn(
                  "text-xs capitalize",
                  t.type === "deposit" && "text-success",
                  t.type === "withdraw" && "text-warning",
                  t.type === "fee" && "text-destructive",
                  t.type === "reward" && "text-primary"
                ), children: t.type }) }),
                /* @__PURE__ */ jsx("td", { className: "px-3 py-1.5 text-xs", children: t.token }),
                /* @__PURE__ */ jsx("td", { className: "px-3 py-1.5 text-right text-tabular", children: Number(t.amount).toLocaleString(void 0, { maximumFractionDigits: 4 }) }),
                /* @__PURE__ */ jsx("td", { className: "px-3 py-1.5 text-xs", children: /* @__PURE__ */ jsx("span", { className: cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ring-1",
                  t.status === "confirmed" && "bg-success/10 text-success ring-success/30",
                  t.status === "pending" && "bg-warning/10 text-warning ring-warning/30",
                  t.status === "failed" && "bg-destructive/10 text-destructive ring-destructive/30"
                ), children: t.status }) }),
                /* @__PURE__ */ jsx("td", { className: "px-3 py-1.5 text-[11px] font-mono text-muted-foreground", children: address2 ? `${address2.slice(0, 6)}\u2026${address2.slice(-4)}` : "\u2014" }),
                /* @__PURE__ */ jsx("td", { className: "px-3 py-1.5 text-xs", children: url ? /* @__PURE__ */ jsxs(
                  "a",
                  {
                    href: url,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    className: "inline-flex items-center gap-1 text-primary hover:underline font-mono",
                    title: hash ?? "",
                    children: [
                      hash.slice(0, 6),
                      "\u2026",
                      hash.slice(-4),
                      /* @__PURE__ */ jsx(ExternalLink, { className: "h-3 w-3" })
                    ]
                  }
                ) : /* @__PURE__ */ jsx("span", { className: "text-muted-foreground", children: "\u2014" }) })
              ] }, t.id);
            }),
            (txs.data ?? []).length === 0 && /* @__PURE__ */ jsx("tr", { children: /* @__PURE__ */ jsx("td", { colSpan: 7, className: "px-3 py-6 text-center text-xs text-muted-foreground", children: "No transactions yet" }) })
          ] })
        ] })
      ] })
    ] }) }),
    /* @__PURE__ */ jsx(Dialog, { open: actOpen, onOpenChange: setActOpen, children: /* @__PURE__ */ jsxs(DialogContent, { className: "max-w-2xl", children: [
      /* @__PURE__ */ jsxs(DialogHeader, { children: [
        /* @__PURE__ */ jsx(DialogTitle, { children: "Activity timeline" }),
        /* @__PURE__ */ jsx(DialogDescription, { children: "Audit log \u2014 immutable" })
      ] }),
      /* @__PURE__ */ jsxs("ol", { className: "max-h-[60vh] overflow-auto space-y-2", children: [
        (activity.data ?? []).map((a) => /* @__PURE__ */ jsxs("li", { className: "flex gap-3 text-xs", children: [
          /* @__PURE__ */ jsx("span", { className: "text-muted-foreground tabular-nums shrink-0", children: new Date(a.created_at).toLocaleTimeString() }),
          /* @__PURE__ */ jsx("span", { className: "font-mono text-foreground", children: a.action }),
          /* @__PURE__ */ jsx("span", { className: "text-muted-foreground truncate", children: JSON.stringify(a.details) })
        ] }, a.id)),
        (activity.data ?? []).length === 0 && /* @__PURE__ */ jsx("li", { className: "text-xs text-muted-foreground", children: "No activity yet" })
      ] })
    ] }) }),
    /* @__PURE__ */ jsx(Dialog, { open: moveOpen, onOpenChange: setMoveOpen, children: /* @__PURE__ */ jsxs(DialogContent, { children: [
      /* @__PURE__ */ jsx(DialogHeader, { children: /* @__PURE__ */ jsxs(DialogTitle, { className: "capitalize", children: [
        moveKind,
        " pUSD",
        (wallets.data ?? []).find((x) => x.id === moveWalletId)?.paper_mode ? " (paper)" : ""
      ] }) }),
      /* @__PURE__ */ jsxs("div", { className: "space-y-3", children: [
        /* @__PURE__ */ jsxs("div", { className: "space-y-1.5", children: [
          /* @__PURE__ */ jsx(Label, { htmlFor: "amount", children: "Amount (pUSD)" }),
          /* @__PURE__ */ jsx(
            Input,
            {
              id: "amount",
              type: "number",
              min: "0",
              step: "0.01",
              value: moveAmount,
              onChange: (e) => setMoveAmount(e.target.value),
              placeholder: "100.00"
            }
          )
        ] }),
        moveKind === "withdraw" && !(wallets.data ?? []).find((x) => x.id === moveWalletId)?.paper_mode && /* @__PURE__ */ jsxs("div", { className: "space-y-1.5", children: [
          /* @__PURE__ */ jsx(Label, { htmlFor: "to", children: "Destination address (Polygon)" }),
          /* @__PURE__ */ jsx(
            Input,
            {
              id: "to",
              value: moveTo,
              onChange: (e) => setMoveTo(e.target.value),
              placeholder: "0x\u2026",
              spellCheck: false
            }
          ),
          /* @__PURE__ */ jsxs("p", { className: "text-[11px] text-muted-foreground", children: [
            "On-chain withdraw sends ",
            /* @__PURE__ */ jsx("strong", { children: "pUSD" }),
            " when available (Polymarket collateral). Confirming may take ~30s."
          ] })
        ] })
      ] }),
      /* @__PURE__ */ jsxs(DialogFooter, { children: [
        /* @__PURE__ */ jsx(Button, { variant: "ghost", onClick: () => setMoveOpen(false), children: "Cancel" }),
        /* @__PURE__ */ jsx(Button, { onClick: () => moveMut.mutate(), disabled: moveMut.isPending, children: moveMut.isPending ? "Submitting\u2026" : `Confirm ${moveKind}` })
      ] })
    ] }) }),
    onchainWallet && /* @__PURE__ */ jsx(
      WalletDepositDialog,
      {
        open: onchainOpen,
        onOpenChange: (v) => {
          setOnchainOpen(v);
          if (!v) setOnchainWallet(null);
        },
        address: onchainWallet.address,
        label: onchainWallet.label
      }
    ),
    /* @__PURE__ */ jsx(
      WalletTokensDialog,
      {
        open: !!tokensWallet,
        onOpenChange: (v) => {
          if (!v) setTokensWallet(null);
        },
        walletAddress: tokensWallet?.address,
        walletLabel: tokensWallet?.label
      }
    ),
    /* @__PURE__ */ jsx(Dialog, { open: claimOpen, onOpenChange: setClaimOpen, children: /* @__PURE__ */ jsxs(DialogContent, { children: [
      /* @__PURE__ */ jsxs(DialogHeader, { children: [
        /* @__PURE__ */ jsx(DialogTitle, { children: "Claim Rewards" }),
        /* @__PURE__ */ jsxs(DialogDescription, { children: [
          "Credit $",
          (rewards.data?.unclaimed ?? 0).toLocaleString(void 0, { maximumFractionDigits: 2 }),
          " pUSD into a paper wallet."
        ] })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "space-y-2", children: [
        /* @__PURE__ */ jsx(Label, { children: "Destination wallet" }),
        /* @__PURE__ */ jsxs(
          "select",
          {
            className: "w-full rounded-md border bg-background px-3 py-2 text-sm",
            value: claimWalletId,
            onChange: (e) => setClaimWalletId(e.target.value),
            children: [
              /* @__PURE__ */ jsx("option", { value: "", disabled: true, children: "Select a wallet\u2026" }),
              rows.map((w) => /* @__PURE__ */ jsxs("option", { value: w.id, disabled: w.status !== "active", children: [
                w.label,
                " \xB7 $",
                Number(w.balance_usdc ?? 0).toLocaleString(void 0, { maximumFractionDigits: 2 }),
                " pUSD",
                w.status !== "active" ? ` (${w.status})` : ""
              ] }, w.id))
            ]
          }
        )
      ] }),
      /* @__PURE__ */ jsxs(DialogFooter, { children: [
        /* @__PURE__ */ jsx(Button, { variant: "secondary", onClick: () => setClaimOpen(false), children: "Cancel" }),
        /* @__PURE__ */ jsx(
          Button,
          {
            disabled: !claimWalletId || claimMut.isPending,
            onClick: () => claimMut.mutate(claimWalletId),
            children: claimMut.isPending ? "Claiming\u2026" : "Confirm Claim"
          }
        )
      ] })
    ] }) }),
    /* @__PURE__ */ jsx(Dialog, { open: !!detailWallet, onOpenChange: closeDetail, children: /* @__PURE__ */ jsx(DialogContent, { className: "max-w-lg", children: detailWallet && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsxs(DialogHeader, { children: [
        /* @__PURE__ */ jsxs(DialogTitle, { className: "flex items-center gap-2", children: [
          /* @__PURE__ */ jsx(CustomWalletIcon, { className: "h-4 w-4" }),
          detailWallet.label
        ] }),
        /* @__PURE__ */ jsx(DialogDescription, { children: "Wallet address, QR code, and private key export. Treat the private key like a password \u2014 anyone with it controls this wallet." })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "space-y-4", children: [
        /* @__PURE__ */ jsx("div", { className: "flex items-center justify-center rounded-xl border border-border/60 bg-background/60 p-4", children: qrDataUrl ? /* @__PURE__ */ jsx("img", { src: qrDataUrl, alt: `QR code for ${detailWallet.address}`, className: "h-48 w-48 rounded-md" }) : /* @__PURE__ */ jsx("div", { className: "h-48 w-48 grid place-items-center text-muted-foreground", children: /* @__PURE__ */ jsx(QrCode, { className: "h-8 w-8 animate-pulse" }) }) }),
        /* @__PURE__ */ jsxs("div", { className: "space-y-1.5", children: [
          /* @__PURE__ */ jsxs(Label, { children: [
            "Address (",
            detailWallet.network,
            ")"
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "flex gap-1.5", children: [
            /* @__PURE__ */ jsx(Input, { readOnly: true, value: detailWallet.address, className: "font-mono text-xs" }),
            /* @__PURE__ */ jsx(
              Button,
              {
                size: "icon",
                variant: "secondary",
                "aria-label": "Copy address",
                onClick: () => copy(detailWallet.address, "Address"),
                children: /* @__PURE__ */ jsx(Copy, { className: "h-3.5 w-3.5" })
              }
            )
          ] }),
          /* @__PURE__ */ jsx(
            "a",
            {
              href: `https://polygonscan.com/address/${detailWallet.address}`,
              target: "_blank",
              rel: "noopener noreferrer",
              className: "inline-flex items-center gap-1 text-[11px] text-primary hover:underline",
              children: "Verify on PolygonScan \u2197"
            }
          )
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "space-y-1.5", children: [
          /* @__PURE__ */ jsxs("div", { className: "flex items-center justify-between", children: [
            /* @__PURE__ */ jsx(Label, { children: "Private key" }),
            revealed && /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                onClick: () => setShowKey((s) => !s),
                className: "inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground",
                children: showKey ? /* @__PURE__ */ jsxs(Fragment, { children: [
                  /* @__PURE__ */ jsx(EyeOff, { className: "h-3 w-3" }),
                  " Hide"
                ] }) : /* @__PURE__ */ jsxs(Fragment, { children: [
                  /* @__PURE__ */ jsx(Eye, { className: "h-3 w-3" }),
                  " Show"
                ] })
              }
            )
          ] }),
          !revealed ? detailWallet.source === "watch_only" ? /* @__PURE__ */ jsx("div", { className: "rounded-md bg-muted/30 ring-1 ring-border p-3 text-xs text-muted-foreground", children: "Watch-only wallet \u2014 no private key on file." }) : /* @__PURE__ */ jsxs(Fragment, { children: [
            /* @__PURE__ */ jsx("div", { className: "rounded-md bg-warning/10 ring-1 ring-warning/30 p-3 text-xs text-warning", children: "Revealing your private key gives full control of this wallet. Make sure no one is looking at your screen." }),
            /* @__PURE__ */ jsxs(
              Button,
              {
                variant: "secondary",
                className: "w-full gap-1.5",
                disabled: revealMut.isPending,
                onClick: () => revealMut.mutate(detailWallet.id),
                children: [
                  /* @__PURE__ */ jsx(KeyRound, { className: "h-3.5 w-3.5" }),
                  revealMut.isPending ? "Decrypting\u2026" : "Reveal private key"
                ]
              }
            )
          ] }) : /* @__PURE__ */ jsxs("div", { className: "flex gap-1.5", children: [
            /* @__PURE__ */ jsx(
              Input,
              {
                readOnly: true,
                type: showKey ? "text" : "password",
                value: revealed.privateKey,
                className: "font-mono text-xs"
              }
            ),
            /* @__PURE__ */ jsx(
              Button,
              {
                size: "icon",
                variant: "secondary",
                "aria-label": "Copy private key",
                onClick: () => copy(revealed.privateKey, "Private key"),
                children: /* @__PURE__ */ jsx(Copy, { className: "h-3.5 w-3.5" })
              }
            )
          ] })
        ] })
      ] }),
      /* @__PURE__ */ jsxs(DialogFooter, { className: "gap-2 sm:gap-2", children: [
        /* @__PURE__ */ jsx(Button, { variant: "ghost", onClick: () => closeDetail(false), children: "Close" }),
        /* @__PURE__ */ jsxs(
          Button,
          {
            variant: "secondary",
            className: "gap-1.5",
            disabled: detailWallet.source !== "watch_only" && !revealed,
            onClick: downloadExport,
            children: [
              /* @__PURE__ */ jsx(Download, { className: "h-3.5 w-3.5" }),
              "Download ",
              revealed ? "wallet + key" : "address"
            ]
          }
        )
      ] })
    ] }) }) })
  ] });
}
function fmtBal(n, max = 2) {
  return n.toLocaleString(void 0, {
    maximumFractionDigits: max,
    minimumFractionDigits: max === 2 ? 2 : 0
  });
}
function LiveTot({
  label,
  value,
  accent
}) {
  return /* @__PURE__ */ jsxs(
    "div",
    {
      className: cn(
        "rounded-lg border px-2 py-1.5 text-center",
        accent ? "border-warning/40 bg-warning/10" : "border-border/40 bg-background/30"
      ),
      children: [
        /* @__PURE__ */ jsx(
          "div",
          {
            className: cn(
              "text-[8px] font-bold uppercase tracking-wider",
              accent ? "text-warning" : "text-muted-foreground"
            ),
            children: label
          }
        ),
        /* @__PURE__ */ jsx("div", { className: "mt-0.5 text-[11px] sm:text-xs font-num truncate", children: value })
      ]
    }
  );
}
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
  onDelete
}) {
  const isFrozen = w.status === "frozen";
  const isDisabled = w.status === "disabled";
  const shortAddr = `${w.address.slice(0, 6)}\u2026${w.address.slice(-4)}`;
  const ledger = Number(w.balance_usdc ?? 0);
  const pUsd = diag?.ok ? Number(diag.pUsd ?? 0) : null;
  const usdc = diag?.ok ? Number(diag.usdcNative ?? 0) : null;
  const usdce = diag?.ok ? Number(diag.usdcBridged ?? 0) : null;
  const matic = diag?.ok ? Number(diag.matic ?? 0) : null;
  const main = pUsd != null && Number.isFinite(pUsd) ? pUsd : ledger;
  const source = w.source === "imported" ? "IMPORTED" : w.source === "watch_only" ? "WATCH" : "LIVE";
  const mismatch = pUsd != null && Math.abs(ledger - pUsd) > 1e-3;
  return /* @__PURE__ */ jsxs(
    "div",
    {
      role: "button",
      tabIndex: 0,
      onClick: onOpen,
      onKeyDown: (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      },
      className: cn(
        "group relative overflow-hidden rounded-2xl border border-warning/30 bg-gradient-to-b from-warning/[0.08] via-card/80 to-card/50 p-4 shadow-xl",
        "transition-all hover:-translate-y-0.5 hover:border-warning/50 hover:shadow-[0_12px_40px_-12px_hsl(var(--warning)/0.35)]",
        "cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-warning/50",
        isFrozen && "ring-1 ring-warning/40",
        isDisabled && "opacity-80 ring-1 ring-destructive/30"
      ),
      children: [
        /* @__PURE__ */ jsx("div", { className: "pointer-events-none absolute -top-14 -right-10 h-36 w-36 rounded-full bg-warning/15 blur-3xl opacity-50" }),
        /* @__PURE__ */ jsxs("div", { className: "relative flex items-start gap-3", children: [
          /* @__PURE__ */ jsx("div", { className: "grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-warning/15 ring-1 ring-warning/35", children: /* @__PURE__ */ jsx(CustomWalletIcon, { className: "h-5 w-5" }) }),
          /* @__PURE__ */ jsxs("div", { className: "min-w-0 flex-1", children: [
            /* @__PURE__ */ jsxs("div", { className: "flex flex-wrap items-center gap-1.5", children: [
              /* @__PURE__ */ jsx("h3", { className: "text-base font-semibold text-foreground truncate", title: w.label, children: w.label }),
              w.role && /* @__PURE__ */ jsx("span", { className: "shrink-0 rounded-md border border-border/60 bg-background/50 px-1.5 py-0.5 text-[9px] uppercase tracking-widest text-muted-foreground", children: w.role })
            ] }),
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                onClick: (e) => {
                  e.stopPropagation();
                  onCopy();
                },
                title: w.address,
                className: "mt-1 inline-flex items-center gap-1 text-[11px] font-mono text-muted-foreground hover:text-foreground",
                children: [
                  shortAddr,
                  /* @__PURE__ */ jsxs("span", { className: "text-muted-foreground/70", children: [
                    "\xB7 ",
                    w.network || "polygon"
                  ] }),
                  /* @__PURE__ */ jsx(Copy, { className: "h-3 w-3" })
                ]
              }
            )
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "flex flex-col items-end gap-1 shrink-0", children: [
            /* @__PURE__ */ jsxs(
              "span",
              {
                className: cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1",
                  w.status === "active" && "bg-success/10 text-success ring-success/30",
                  isFrozen && "bg-warning/10 text-warning ring-warning/30",
                  isDisabled && "bg-destructive/10 text-destructive ring-destructive/30"
                ),
                children: [
                  /* @__PURE__ */ jsx(KeyRound, { className: "h-2.5 w-2.5" }),
                  w.status
                ]
              }
            ),
            /* @__PURE__ */ jsx("span", { className: "rounded-full bg-success/15 text-success ring-1 ring-success/30 px-2 py-0.5 text-[9px] font-bold tracking-widest", children: source })
          ] })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "relative mt-3 rounded-xl border border-warning/25 bg-background/35 p-3", children: [
          /* @__PURE__ */ jsx("div", { className: "text-[10px] font-bold uppercase tracking-widest text-warning font-display", children: "On-chain pUSD" }),
          /* @__PURE__ */ jsx("div", { className: "mt-0.5 text-2xl font-num", children: syncing ? /* @__PURE__ */ jsx("span", { className: "text-muted-foreground text-lg font-display", children: "Syncing\u2026" }) : /* @__PURE__ */ jsxs(Fragment, { children: [
            "$",
            fmtBal(main, 4),
            /* @__PURE__ */ jsx("span", { className: "ml-1.5 text-sm font-semibold font-display text-warning", children: "pUSD" })
          ] }) }),
          diag && !diag.ok && /* @__PURE__ */ jsxs("div", { className: "mt-1 text-[10px] text-destructive", children: [
            "Chain sync failed \u2014 ledger $",
            fmtBal(ledger),
            ". Resync below."
          ] }),
          mismatch && /* @__PURE__ */ jsxs("div", { className: "mt-1 text-[10px] text-warning", children: [
            "Ledger $",
            fmtBal(ledger),
            " differs from chain"
          ] })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "relative mt-2 grid grid-cols-3 gap-1.5", children: [
          /* @__PURE__ */ jsx(BalCell, { label: "pUSD", value: pUsd != null ? fmtBal(pUsd, 4) : "\u2014", accent: true }),
          /* @__PURE__ */ jsx(BalCell, { label: "USDC", value: usdc != null ? fmtBal(usdc, 4) : "\u2014" }),
          /* @__PURE__ */ jsx(BalCell, { label: "USDC.e", value: usdce != null ? fmtBal(usdce, 4) : "\u2014" }),
          /* @__PURE__ */ jsx(BalCell, { label: "POL", value: matic != null ? fmtBal(matic, 4) : "\u2014" }),
          /* @__PURE__ */ jsx(BalCell, { label: "Ledger", value: fmtBal(ledger) }),
          /* @__PURE__ */ jsx(
            BalCell,
            {
              label: "Rewards",
              value: fmtBal(Number(w.rewards_usdc ?? 0))
            }
          ),
          /* @__PURE__ */ jsx(BalCell, { label: "YES", value: fmtBal(Number(w.balance_yes ?? 0)) }),
          /* @__PURE__ */ jsx(BalCell, { label: "NO", value: fmtBal(Number(w.balance_no ?? 0)) }),
          /* @__PURE__ */ jsx(
            BalCell,
            {
              label: "Synced",
              value: diag?.ok ? new Date(diag.fetchedAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit"
              }) : syncing ? "\u2026" : "\u2014"
            }
          )
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "relative mt-3 space-y-2", onClick: (e) => e.stopPropagation(), children: [
          /* @__PURE__ */ jsxs("div", { className: "grid grid-cols-2 gap-2", children: [
            /* @__PURE__ */ jsxs(
              Button,
              {
                size: "sm",
                variant: "secondary",
                className: "h-9 gap-1.5 text-xs border border-border/50 hover:bg-success/10 hover:text-success",
                disabled: isDisabled || isFrozen,
                onClick: (e) => {
                  e.stopPropagation();
                  onDeposit();
                },
                children: [
                  /* @__PURE__ */ jsx(ArrowDownToLine, { className: "h-3.5 w-3.5" }),
                  " Deposit"
                ]
              }
            ),
            /* @__PURE__ */ jsxs(
              Button,
              {
                size: "sm",
                variant: "secondary",
                className: "h-9 gap-1.5 text-xs border border-border/50 hover:bg-warning/10 hover:text-warning",
                disabled: isDisabled || isFrozen,
                onClick: (e) => {
                  e.stopPropagation();
                  onWithdraw();
                },
                children: [
                  /* @__PURE__ */ jsx(ArrowUpFromLine, { className: "h-3.5 w-3.5" }),
                  " Withdraw"
                ]
              }
            )
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "grid grid-cols-2 gap-2", children: [
            /* @__PURE__ */ jsx(
              Button,
              {
                size: "sm",
                variant: "ghost",
                className: "h-8 text-[11px] border border-dashed border-border/50",
                onClick: (e) => {
                  e.stopPropagation();
                  onTokens();
                },
                children: "All tokens"
              }
            ),
            /* @__PURE__ */ jsxs(
              Button,
              {
                size: "sm",
                variant: "ghost",
                className: "h-8 gap-1 text-[11px] border border-dashed border-border/50",
                disabled: syncing,
                onClick: (e) => {
                  e.stopPropagation();
                  onResync();
                },
                children: [
                  /* @__PURE__ */ jsx(RefreshCw, { className: cn("h-3 w-3", syncing && "animate-spin") }),
                  " Resync"
                ]
              }
            )
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "flex items-center justify-between gap-1 pt-1 border-t border-border/40", children: [
            /* @__PURE__ */ jsx("div", { className: "flex items-center gap-0.5", children: isAdmin ? /* @__PURE__ */ jsxs(Fragment, { children: [
              /* @__PURE__ */ jsxs(
                Button,
                {
                  size: "sm",
                  variant: "ghost",
                  className: "h-7 px-2 text-[10px] uppercase tracking-wider",
                  onClick: (e) => {
                    e.stopPropagation();
                    onFreeze();
                  },
                  children: [
                    /* @__PURE__ */ jsx(Lock, { className: "h-3 w-3 mr-1" }),
                    isFrozen ? "Unfreeze" : "Freeze"
                  ]
                }
              ),
              /* @__PURE__ */ jsxs(
                Button,
                {
                  size: "sm",
                  variant: "ghost",
                  className: "h-7 px-2 text-[10px] uppercase tracking-wider",
                  onClick: (e) => {
                    e.stopPropagation();
                    onDisable();
                  },
                  children: [
                    /* @__PURE__ */ jsx(ShieldAlert, { className: "h-3 w-3 mr-1" }),
                    isDisabled ? "Enable" : "Disable"
                  ]
                }
              )
            ] }) : /* @__PURE__ */ jsx("span", { className: "text-[10px] text-muted-foreground/70 px-1", children: "Tap for details" }) }),
            /* @__PURE__ */ jsx(
              Button,
              {
                size: "sm",
                variant: "ghost",
                className: "h-7 w-7 p-0 text-muted-foreground hover:text-destructive",
                title: `Delete ${w.label}`,
                onClick: (e) => {
                  e.stopPropagation();
                  onDelete();
                },
                children: /* @__PURE__ */ jsx(Trash2, { className: "h-3.5 w-3.5" })
              }
            )
          ] })
        ] })
      ]
    }
  );
}
function BalCell({
  label,
  value,
  accent
}) {
  return /* @__PURE__ */ jsxs(
    "div",
    {
      className: cn(
        "rounded-lg border px-1.5 py-1.5 text-center",
        accent ? "border-warning/35 bg-warning/10" : "border-border/40 bg-background/25"
      ),
      children: [
        /* @__PURE__ */ jsx(
          "div",
          {
            className: cn(
              "text-[8px] font-bold uppercase tracking-wider",
              accent ? "text-warning" : "text-muted-foreground"
            ),
            children: label
          }
        ),
        /* @__PURE__ */ jsx("div", { className: "mt-0.5 text-[10px] font-num truncate", children: value })
      ]
    }
  );
}
function Bal({ label, value }) {
  return /* @__PURE__ */ jsxs("div", { className: "rounded-md bg-muted/30 px-2 py-1.5", children: [
    /* @__PURE__ */ jsx("div", { className: "text-[10px] uppercase tracking-wider text-muted-foreground font-display", children: label }),
    /* @__PURE__ */ jsx("div", { className: "text-sm font-num text-tabular", children: Number(value ?? 0).toLocaleString(void 0, { maximumFractionDigits: 2 }) })
  ] });
}
function OnchainPreview({ address, q }) {
  return /* @__PURE__ */ jsxs("div", { className: "rounded-md ring-1 ring-border bg-muted/30 p-2.5 mt-1.5 space-y-1.5", children: [
    /* @__PURE__ */ jsxs("div", { className: "flex items-center justify-between text-[11px]", children: [
      /* @__PURE__ */ jsx("span", { className: "text-success font-medium", children: "\u2713 Valid \xB7 Polygon" }),
      /* @__PURE__ */ jsx("span", { className: "text-muted-foreground", children: q.isFetching ? "Refreshing\u2026" : q.data ? `Block ${q.data.blockNumber}` : "" })
    ] }),
    /* @__PURE__ */ jsx("div", { className: "font-mono text-[11px] break-all text-muted-foreground", children: address }),
    q.isLoading ? /* @__PURE__ */ jsx("div", { className: "text-[11px] text-muted-foreground", children: "Fetching on-chain balances\u2026" }) : q.isError ? /* @__PURE__ */ jsxs("div", { className: "text-[11px] text-destructive", children: [
      "RPC error: ",
      q.error?.message ?? "unknown"
    ] }) : q.data ? /* @__PURE__ */ jsxs("div", { className: "grid grid-cols-2 gap-2 pt-0.5", children: [
      /* @__PURE__ */ jsxs("div", { className: "rounded bg-primary/10 ring-1 ring-primary/25 px-2 py-1.5", children: [
        /* @__PURE__ */ jsx("div", { className: "text-[10px] text-primary font-semibold", children: "pUSD" }),
        /* @__PURE__ */ jsx("div", { className: "font-num text-sm", children: Number(q.data.pUsd ?? 0).toLocaleString(void 0, { maximumFractionDigits: 4 }) })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "rounded bg-background/60 px-2 py-1.5", children: [
        /* @__PURE__ */ jsx("div", { className: "text-[10px] text-muted-foreground", children: "USDC" }),
        /* @__PURE__ */ jsx("div", { className: "font-num text-sm", children: Number(q.data.usdcNative ?? q.data.usdc).toLocaleString(void 0, { maximumFractionDigits: 4 }) })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "rounded bg-background/60 px-2 py-1.5 col-span-2", children: [
        /* @__PURE__ */ jsx("div", { className: "text-[10px] text-muted-foreground", children: "POL / MATIC" }),
        /* @__PURE__ */ jsx("div", { className: "font-num text-sm", children: Number(q.data.matic).toLocaleString(void 0, { maximumFractionDigits: 4 }) })
      ] })
    ] }) : null
  ] });
}
export {
  Route
};
