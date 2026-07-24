import { Fragment, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { format } from "date-fns";
import {
  Search,
  ShieldCheck,
  ShieldOff,
  ChevronDown,
  Play,
  Square,
  Trash2,
  Loader2,
  RefreshCw,
  Activity as ActivityIcon,
} from "lucide-react";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  listAdminUsers,
  setUserAdminRole,
  getAdminUserDetail,
  adminSetUserEngine,
  adminWipeUserAccount,
  type AdminUser,
  type AdminUserDetail,
  type AdminWalletDetail,
} from "@/lib/admin.functions";

export const Route = createFileRoute("/_authenticated/admin/users")({
  component: AdminUsers,
  head: () => ({ meta: [{ title: "Admin · Users" }] }),
});

function AdminUsers() {
  const listUsers = useServerFn(listAdminUsers);
  const toggleRole = useServerFn(setUserAdminRole);
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const toggleExpanded = (id: string) =>
    setExpandedId((cur) => (cur === id ? null : id));

  const usersQ = useQuery({
    queryKey: ["admin", "users"],
    queryFn: () => listUsers(),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const mut = useMutation({
    mutationFn: (vars: { userId: string; grant: boolean }) => toggleRole({ data: vars }),
    onSuccess: (_d, vars) => {
      toast.success(vars.grant ? "Admin role granted" : "Admin role removed");
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
      qc.invalidateQueries({ queryKey: ["admin", "stats"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const filtered = useMemo(() => {
    const list = usersQ.data ?? [];
    if (!query) return list;
    const q = query.toLowerCase();
    return list.filter(
      (u) =>
        (u.email ?? "").toLowerCase().includes(q) ||
        (u.display_name ?? "").toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q),
    );
  }, [usersQ.data, query]);

  return (
    <div className="max-w-7xl mx-auto space-y-5 sm:space-y-6">
      <header>
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Users</h1>
        <p className="text-xs sm:text-sm text-muted-foreground">
          {usersQ.data?.length ?? 0} registered · expand a row for live account
          details, bot controls & account wipe
        </p>
      </header>

      <Card>
        <CardHeader className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] gap-3 sm:items-center space-y-0">
          <CardTitle className="text-base">Registered users</CardTitle>
          <div className="relative w-full sm:w-72">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              className="pl-8"
              placeholder="Search name, email, ID…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search users"
            />
          </div>
        </CardHeader>
        <CardContent>
          {usersQ.isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : usersQ.isError ? (
            <p className="text-sm text-destructive">
              Failed to load: {(usersQ.error as Error).message}
            </p>
          ) : filtered.length === 0 ? (
            <p className="text-sm text-muted-foreground py-8 text-center">
              No users match your search.
            </p>
          ) : (
            <>
              {/* Mobile / tablet: cards */}
              <ul className="lg:hidden space-y-2.5">
                {filtered.map((u) => (
                  <UserCard
                    key={u.id}
                    u={u}
                    pending={mut.isPending && mut.variables?.userId === u.id}
                    onToggle={(grant) => mut.mutate({ userId: u.id, grant })}
                    expanded={expandedId === u.id}
                    onExpand={() => toggleExpanded(u.id)}
                  />
                ))}
              </ul>

              {/* Desktop: table */}
              <div className="hidden lg:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8" />
                      <TableHead>Name</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>Roles</TableHead>
                      <TableHead className="text-right">Wallets</TableHead>
                      <TableHead>Joined</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((u) => {
                      const isAdmin = u.roles.includes("admin");
                      const pending = mut.isPending && mut.variables?.userId === u.id;
                      const open = expandedId === u.id;
                      return (
                        <Fragment key={u.id}>
                          <TableRow
                            className={cn("cursor-pointer", open && "bg-white/[0.03]")}
                            onClick={() => toggleExpanded(u.id)}
                          >
                            <TableCell className="pr-0">
                              <ChevronDown
                                className={cn(
                                  "h-4 w-4 text-muted-foreground transition-transform",
                                  open && "rotate-180",
                                )}
                              />
                            </TableCell>
                            <TableCell className="font-medium">{u.display_name ?? "—"}</TableCell>
                            <TableCell className="text-muted-foreground">
                              {u.email ?? "—"}
                            </TableCell>
                            <TableCell>
                              <RoleBadges roles={u.roles} />
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {u.wallet_count}
                            </TableCell>
                            <TableCell className="text-muted-foreground text-xs">
                              {format(new Date(u.created_at), "MMM d, yyyy")}
                            </TableCell>
                            <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                              <div className="flex justify-end gap-2">
                                <Link
                                  to="/admin/activity"
                                  search={{ user: u.id }}
                                  className="text-xs text-primary hover:underline self-center"
                                >
                                  Activity
                                </Link>
                                <Button
                                  size="sm"
                                  variant={isAdmin ? "outline" : "default"}
                                  disabled={pending}
                                  onClick={() => mut.mutate({ userId: u.id, grant: !isAdmin })}
                                  className="gap-1.5"
                                >
                                  {isAdmin ? (
                                    <ShieldOff className="h-3.5 w-3.5" />
                                  ) : (
                                    <ShieldCheck className="h-3.5 w-3.5" />
                                  )}
                                  {isAdmin ? "Revoke admin" : "Make admin"}
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                          {open && (
                            <TableRow className="hover:bg-transparent">
                              <TableCell colSpan={7} className="p-0">
                                <div className="p-3 sm:p-4 bg-white/[0.02] border-t border-border/40">
                                  <UserDetailPanel userId={u.id} />
                                </div>
                              </TableCell>
                            </TableRow>
                          )}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function RoleBadges({ roles }: { roles: string[] }) {
  if (roles.length === 0)
    return <span className="text-xs text-muted-foreground">none</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {roles.map((r) => (
        <Badge
          key={r}
          variant={r === "admin" ? "default" : "secondary"}
          className="text-xs"
        >
          {r}
        </Badge>
      ))}
    </div>
  );
}

function UserCard({
  u,
  pending,
  onToggle,
  expanded,
  onExpand,
}: {
  u: AdminUser;
  pending: boolean;
  onToggle: (grant: boolean) => void;
  expanded: boolean;
  onExpand: () => void;
}) {
  const isAdmin = u.roles.includes("admin");
  return (
    <li className="rounded-lg border border-border/60 bg-card p-3.5 space-y-3">
      <button
        type="button"
        onClick={onExpand}
        className="w-full grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-3 text-left"
      >
        <div className="min-w-0">
          <div className="text-sm font-semibold truncate">{u.display_name ?? "—"}</div>
          <div className="text-xs text-muted-foreground truncate">{u.email ?? u.id}</div>
        </div>
        <RoleBadges roles={u.roles} />
        <ChevronDown
          className={cn(
            "h-4 w-4 text-muted-foreground transition-transform mt-0.5",
            expanded && "rotate-180",
          )}
        />
      </button>

      <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <CustomWalletIcon className="h-3 w-3" />
          <span className="tabular-nums">{u.wallet_count}</span> wallets
        </span>
        <span>·</span>
        <span>Joined {format(new Date(u.created_at), "MMM d, yyyy")}</span>
      </div>

      <div className="flex items-center gap-2 pt-1">
        <Link
          to="/admin/activity"
          search={{ user: u.id }}
          className="flex-1 inline-flex items-center justify-center rounded-md border border-border/60 px-3 py-2 text-xs text-primary hover:bg-accent/40 active:bg-accent/60"
        >
          View activity
        </Link>
        <Button
          size="sm"
          variant={isAdmin ? "outline" : "default"}
          disabled={pending}
          onClick={() => onToggle(!isAdmin)}
          className="flex-1 gap-1.5"
        >
          {isAdmin ? (
            <ShieldOff className="h-3.5 w-3.5" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5" />
          )}
          {isAdmin ? "Revoke" : "Make admin"}
        </Button>
      </div>

      {expanded && (
        <div className="pt-1 border-t border-border/40">
          <UserDetailPanel userId={u.id} />
        </div>
      )}
    </li>
  );
}

// ── Live per-user detail: balances, engine state, bot controls, wipe ─────────
function UserDetailPanel({ userId }: { userId: string }) {
  const fetchDetail = useServerFn(getAdminUserDetail);
  const setEngine = useServerFn(adminSetUserEngine);
  const wipe = useServerFn(adminWipeUserAccount);
  const qc = useQueryClient();

  const detailQ = useQuery({
    queryKey: ["admin", "user-detail", userId],
    queryFn: () => fetchDetail({ data: { userId } }),
    refetchInterval: 15_000,
    refetchOnWindowFocus: false,
    staleTime: 5_000,
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["admin", "user-detail", userId] });
    qc.invalidateQueries({ queryKey: ["admin", "users"] });
    qc.invalidateQueries({ queryKey: ["admin", "stats"] });
  };

  const engineMut = useMutation({
    mutationFn: (vars: {
      running: boolean;
      scope?: "paper" | "live" | "all";
      walletId?: string;
    }) => setEngine({ data: { userId, ...vars } }),
    onSuccess: (r, vars) => {
      toast.success(
        vars.running
          ? `Started ${r.affected} engine(s)`
          : `Stopped ${r.affected} engine(s)`,
      );
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const wipeMut = useMutation({
    mutationFn: () => wipe({ data: { userId } }),
    onSuccess: (r) => {
      toast.success(
        `Account wiped clean — ${r.wiped} old wallet(s) removed, ${r.seeded} fresh starters at $10,000, engines off.`,
      );
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const busy = engineMut.isPending || wipeMut.isPending;
  const targetWallet = engineMut.variables?.walletId;

  if (detailQ.isLoading) {
    return (
      <div className="space-y-2 py-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (detailQ.isError) {
    return (
      <p className="text-sm text-destructive py-3">
        Failed to load account: {(detailQ.error as Error).message}
      </p>
    );
  }
  const d = detailQ.data as AdminUserDetail;

  return (
    <div className="space-y-4 pt-3">
      {/* Live indicator + top-level bot controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                detailQ.isFetching ? "bg-success animate-pulse" : "bg-success/60",
              )}
            />
            Live · refreshes every 15s
          </span>
          <button
            type="button"
            onClick={() => detailQ.refetch()}
            className="inline-flex items-center gap-1 hover:text-foreground"
          >
            <RefreshCw
              className={cn("h-3 w-3", detailQ.isFetching && "animate-spin")}
            />
            Refresh
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => engineMut.mutate({ running: true, scope: "paper" })}
            className="h-8 gap-1.5 border-success/40 text-success hover:bg-success/10"
          >
            {engineMut.isPending && engineMut.variables?.running && !targetWallet ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Start all paper bots
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => engineMut.mutate({ running: false, scope: "all" })}
            className="h-8 gap-1.5"
          >
            <Square className="h-3.5 w-3.5" />
            Stop all bots
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  `WIPE this user's paper account?\n\n${d.email ?? d.id}\n\nDeletes all paper wallets/trades/orders/positions then reseeds 3 fresh $10,000 starter wallets with engines OFF. Live wallets are NOT touched. Cannot be undone.`,
                )
              ) {
                wipeMut.mutate();
              }
            }}
            className="h-8 gap-1.5"
          >
            {wipeMut.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            Wipe &amp; start fresh
          </Button>
        </div>
      </div>

      {/* Aggregate live stats */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        <StatTile label="Cash (USDC)" value={`$${fmt(d.totals.balance_usdc)}`} />
        <StatTile
          label="PnL · 24h"
          value={`${d.totals.pnl_24h >= 0 ? "+" : ""}$${fmt(d.totals.pnl_24h)}`}
          accent={d.totals.pnl_24h >= 0 ? "text-success" : "text-destructive"}
        />
        <StatTile label="Rewards" value={`$${fmt(d.totals.rewards_usdc)}`} />
        <StatTile
          label="Engines on"
          value={`${d.totals.engines_running}/${d.totals.wallets}`}
          accent={d.totals.engines_running > 0 ? "text-success" : undefined}
        />
        <StatTile label="Open orders" value={String(d.totals.open_orders)} />
        <StatTile label="Trades · 24h" value={String(d.totals.trades_24h)} />
      </div>

      {/* Wallets with per-wallet engine control */}
      <div>
        <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
          Wallets ({d.wallets.length})
        </h3>
        {d.wallets.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">No wallets.</p>
        ) : (
          <div className="space-y-1.5">
            {d.wallets.map((w) => (
              <WalletRow
                key={w.id}
                w={w}
                busy={busy}
                pending={targetWallet === w.id && engineMut.isPending}
                onToggle={() =>
                  engineMut.mutate({ running: !w.engine_running, walletId: w.id })
                }
              />
            ))}
          </div>
        )}
      </div>

      {/* Recent trades + activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div>
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
            Recent trades
          </h3>
          {d.recent_trades.length === 0 ? (
            <p className="text-xs text-muted-foreground py-2">No trades yet.</p>
          ) : (
            <ul className="space-y-1">
              {d.recent_trades.map((t) => (
                <li
                  key={t.id}
                  className="flex items-center justify-between gap-2 text-xs rounded-md border border-border/40 px-2.5 py-1.5"
                >
                  <span className="min-w-0 truncate">
                    <span
                      className={cn(
                        "font-semibold",
                        t.side === "BUY" ? "text-success" : "text-destructive",
                      )}
                    >
                      {t.side ?? "—"}
                    </span>{" "}
                    <span className="text-muted-foreground truncate">
                      {t.market ?? "market"}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {fmt(t.size)} @ ${t.price.toFixed(3)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
            Recent activity
          </h3>
          {d.recent_activity.length === 0 ? (
            <p className="text-xs text-muted-foreground py-2">No activity yet.</p>
          ) : (
            <ul className="space-y-1">
              {d.recent_activity.slice(0, 6).map((a) => (
                <li
                  key={a.id}
                  className="flex items-center justify-between gap-2 text-xs rounded-md border border-border/40 px-2.5 py-1.5"
                >
                  <span className="min-w-0 truncate flex items-center gap-1.5">
                    <ActivityIcon className="h-3 w-3 shrink-0 text-muted-foreground" />
                    <span className="truncate">{a.action}</span>
                  </span>
                  <span className="shrink-0 text-muted-foreground whitespace-nowrap">
                    {format(new Date(a.created_at), "MMM d, HH:mm")}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function StatTile({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div className="rounded-lg border border-border/50 bg-background/40 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground truncate">
        {label}
      </div>
      <div className={cn("mt-0.5 text-sm font-semibold tabular-nums", accent)}>
        {value}
      </div>
    </div>
  );
}

function WalletRow({
  w,
  busy,
  pending,
  onToggle,
}: {
  w: AdminWalletDetail;
  busy: boolean;
  pending: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2",
        w.engine_running ? "border-success/30 bg-success/5" : "border-border/50",
      )}
    >
      <span
        className={cn(
          "h-1.5 w-1.5 rounded-full shrink-0",
          w.engine_running ? "bg-success animate-pulse" : "bg-muted-foreground/40",
        )}
      />
      <span className="text-xs font-medium truncate max-w-[8rem]">{w.label}</span>
      <Badge
        variant={w.paper_mode ? "secondary" : "default"}
        className="text-[10px] px-1.5 py-0"
      >
        {w.paper_mode ? "Paper" : "Live"}
      </Badge>
      {w.mode && (
        <span className="text-[10px] text-muted-foreground uppercase tracking-wide">
          {w.mode === "delta_neutral" ? "DN" : "DIR"}
        </span>
      )}
      <span className="text-xs tabular-nums text-muted-foreground">
        ${fmt(w.balance_usdc)}
      </span>
      <span className="text-[10px] text-muted-foreground">
        {w.open_orders} ord · {w.open_positions} pos
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={onToggle}
        className={cn(
          "ml-auto h-7 gap-1.5 text-xs",
          w.engine_running
            ? "border-border/60"
            : "border-success/40 text-success hover:bg-success/10",
        )}
      >
        {pending ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : w.engine_running ? (
          <Square className="h-3 w-3" />
        ) : (
          <Play className="h-3 w-3" />
        )}
        {w.engine_running ? "Stop" : "Start"}
      </Button>
    </div>
  );
}

function fmt(n: number): string {
  return Number(n ?? 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
