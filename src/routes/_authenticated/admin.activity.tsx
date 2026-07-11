import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { format, formatDistanceToNow } from "date-fns";
import { useMemo, useState } from "react";
import { z } from "zod";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Activity as ActivityIcon,
  Download,
  RefreshCw,
  Search,
  Filter,
  X,
  Cpu,
  User as UserIcon,
  Clock,
  ChevronRight,
} from "lucide-react";
import { listAdminActivity, type AdminActivity } from "@/lib/admin.functions";

const searchSchema = z.object({ user: z.string().uuid().optional() });

export const Route = createFileRoute("/_authenticated/admin/activity")({
  validateSearch: searchSchema,
  component: AdminActivityPage,
  head: () => ({ meta: [{ title: "Admin · Activity" }] }),
});

type KindFilter = "all" | "system" | "wallet";
type WindowFilter = "all" | "1h" | "24h" | "7d";

function withinWindow(ts: string, win: WindowFilter) {
  if (win === "all") return true;
  const ms = { "1h": 3600e3, "24h": 86400e3, "7d": 7 * 86400e3 }[win];
  return Date.now() - new Date(ts).getTime() <= ms;
}

function AdminActivityPage() {
  const { user: userId } = Route.useSearch();
  const navigate = useNavigate({ from: "/admin/activity" });
  const listActivity = useServerFn(listAdminActivity);

  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [win, setWin] = useState<WindowFilter>("all");
  const [selected, setSelected] = useState<AdminActivity | null>(null);

  const q = useQuery({
    queryKey: ["admin", "activity", userId ?? "all"],
    queryFn: () => listActivity({ data: { userId, limit: 200 } }),
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  const rows = q.data ?? [];

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows.filter((r) => {
      if (kind !== "all" && r.kind !== kind) return false;
      if (!withinWindow(r.created_at, win)) return false;
      if (!term) return true;
      return (
        r.action.toLowerCase().includes(term) ||
        (r.details ?? "").toLowerCase().includes(term) ||
        (r.user_email ?? "").toLowerCase().includes(term) ||
        (r.user_id ?? "").toLowerCase().includes(term)
      );
    });
  }, [rows, query, kind, win]);

  const stats = useMemo(() => {
    const total = rows.length;
    const sys = rows.filter((r) => r.kind === "system").length;
    const wal = total - sys;
    const last = rows[0]?.created_at;
    const lastHour = rows.filter((r) => withinWindow(r.created_at, "1h")).length;
    return { total, sys, wal, last, lastHour };
  }, [rows]);

  const exportCsv = () => {
    const header = ["timestamp", "kind", "action", "user_email", "user_id", "details"];
    const lines = filtered.map((r) =>
      [
        r.created_at,
        r.kind,
        r.action,
        r.user_email ?? "",
        r.user_id ?? "",
        (r.details ?? "").replace(/[\r\n]+/g, " "),
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(",")
    );
    const blob = new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `activity-${format(new Date(), "yyyyMMdd-HHmm")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const clearFilters = () => {
    setQuery("");
    setKind("all");
    setWin("all");
    if (userId) navigate({ search: {} });
  };

  const filterCount =
    (query ? 1 : 0) + (kind !== "all" ? 1 : 0) + (win !== "all" ? 1 : 0) + (userId ? 1 : 0);

  return (
    <div className="max-w-7xl mx-auto space-y-5 sm:space-y-6">
      {/* Header */}
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight flex items-center gap-2">
            <ActivityIcon className="h-5 w-5 text-primary shrink-0" />
            Activity Log
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Real-time audit trail of wallet and system events
            {userId && (
              <>
                {" · filtered to "}
                <code className="font-mono text-xs">{userId.slice(0, 8)}…</code>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => q.refetch()}
            disabled={q.isFetching}
            className="h-8"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${q.isFetching ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline ml-1.5">Refresh</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={exportCsv}
            disabled={filtered.length === 0}
            className="h-8"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline ml-1.5">Export</span>
          </Button>
        </div>
      </header>

      {/* Stat strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
        <StatTile label="Total events" value={stats.total} />
        <StatTile label="Last hour" value={stats.lastHour} accent />
        <StatTile label="System" value={stats.sys} />
        <StatTile label="Wallet" value={stats.wal} />
      </div>

      {/* Filter bar */}
      <Card>
        <CardContent className="p-3 sm:p-4">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto_auto] gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search action, details, user…"
                className="pl-8 h-9"
              />
            </div>
            <Select value={kind} onValueChange={(v) => setKind(v as KindFilter)}>
              <SelectTrigger className="h-9 sm:w-[130px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sources</SelectItem>
                <SelectItem value="system">System</SelectItem>
                <SelectItem value="wallet">Wallet</SelectItem>
              </SelectContent>
            </Select>
            <Select value={win} onValueChange={(v) => setWin(v as WindowFilter)}>
              <SelectTrigger className="h-9 sm:w-[140px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All time</SelectItem>
                <SelectItem value="1h">Last hour</SelectItem>
                <SelectItem value="24h">Last 24 hours</SelectItem>
                <SelectItem value="7d">Last 7 days</SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="sm"
              onClick={clearFilters}
              disabled={filterCount === 0}
              className="h-9"
            >
              <X className="h-3.5 w-3.5 mr-1" /> Clear
              {filterCount > 0 && (
                <Badge variant="secondary" className="ml-1.5 h-4 px-1.5 text-[10px]">
                  {filterCount}
                </Badge>
              )}
            </Button>
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Filter className="h-3 w-3" />
              Showing <span className="text-foreground font-medium">{filtered.length}</span> of {rows.length}
            </span>
            {stats.last && (
              <span className="hidden sm:flex items-center gap-1.5">
                <Clock className="h-3 w-3" />
                Latest {formatDistanceToNow(new Date(stats.last), { addSuffix: true })}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Events */}
      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-base">Events</CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          {q.isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : q.isError ? (
            <p className="text-sm text-destructive py-6">
              Failed to load: {(q.error as Error).message}
            </p>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <ActivityIcon className="h-8 w-8 mx-auto text-muted-foreground/40" />
              <p className="text-sm text-muted-foreground">
                {rows.length === 0 ? "No activity recorded yet." : "No events match these filters."}
              </p>
              {rows.length > 0 && filterCount > 0 && (
                <Button variant="link" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            <>
              {/* Mobile: timeline cards */}
              <ul className="lg:hidden space-y-2">
                {filtered.map((row) => (
                  <ActivityCard
                    key={`${row.kind}-${row.id}`}
                    row={row}
                    onClick={() => setSelected(row)}
                  />
                ))}
              </ul>

              {/* Desktop: dense table */}
              <div className="hidden lg:block overflow-x-auto -mx-2">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="w-44">When</TableHead>
                      <TableHead className="w-24">Source</TableHead>
                      <TableHead className="w-56">User</TableHead>
                      <TableHead className="w-64">Action</TableHead>
                      <TableHead>Details</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((row) => (
                      <TableRow
                        key={`${row.kind}-${row.id}`}
                        className="cursor-pointer"
                        onClick={() => setSelected(row)}
                      >
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                          <div className="font-medium text-foreground">
                            {format(new Date(row.created_at), "MMM d, HH:mm:ss")}
                          </div>
                          <div className="text-[10px]">
                            {formatDistanceToNow(new Date(row.created_at), { addSuffix: true })}
                          </div>
                        </TableCell>
                        <TableCell>
                          <KindBadge kind={row.kind} />
                        </TableCell>
                        <TableCell className="text-xs">
                          <UserCell row={row} />
                        </TableCell>
                        <TableCell className="font-mono text-xs">{row.action}</TableCell>
                        <TableCell className="text-xs text-muted-foreground max-w-md truncate">
                          {row.details ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Detail drawer */}
      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="w-full sm:max-w-md overflow-y-auto">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  <KindBadge kind={selected.kind} />
                  Event detail
                </SheetTitle>
                <SheetDescription>
                  {format(new Date(selected.created_at), "PPpp")}
                </SheetDescription>
              </SheetHeader>
              <div className="mt-5 space-y-4 text-sm">
                <DetailRow label="Action">
                  <code className="font-mono text-xs break-all">{selected.action}</code>
                </DetailRow>
                <DetailRow label="Source">
                  <KindBadge kind={selected.kind} />
                </DetailRow>
                <DetailRow label="User">
                  <UserCell row={selected} verbose />
                </DetailRow>
                {selected.user_id && (
                  <DetailRow label="User ID">
                    <code className="font-mono text-[11px] break-all">{selected.user_id}</code>
                  </DetailRow>
                )}
                <DetailRow label="Event ID">
                  <code className="font-mono text-[11px] break-all">{selected.id}</code>
                </DetailRow>
                <DetailRow label="Details">
                  <pre className="whitespace-pre-wrap break-words font-mono text-[11px] rounded-md border bg-muted/40 p-2 max-h-64 overflow-auto">
                    {selected.details ?? "—"}
                  </pre>
                </DetailRow>
                {selected.user_id && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={() => {
                      navigate({ search: { user: selected.user_id! } });
                      setSelected(null);
                    }}
                  >
                    Filter to this user
                  </Button>
                )}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function StatTile({ label, value, accent }: { label: string; value: number; accent?: boolean }) {
  return (
    <div
      className={`rounded-lg border p-3 ${
        accent ? "bg-primary/5 border-primary/30" : "bg-card"
      }`}
    >
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="text-lg sm:text-xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function KindBadge({ kind }: { kind: string }) {
  const isSystem = kind === "system";
  return (
    <Badge
      variant="outline"
      className={`text-[10px] gap-1 ${
        isSystem
          ? "border-chart-2/40 text-chart-2 bg-chart-2/5"
          : "border-chart-3/40 text-chart-3 bg-chart-3/5"
      }`}
    >
      {isSystem ? <Cpu className="h-2.5 w-2.5" /> : <UserIcon className="h-2.5 w-2.5" />}
      {kind}
    </Badge>
  );
}

function UserCell({ row, verbose }: { row: AdminActivity; verbose?: boolean }) {
  if (!row.user_id && !row.user_email)
    return <span className="text-muted-foreground italic">system</span>;
  return (
    <div className="min-w-0">
      <div className="truncate text-foreground">{row.user_email ?? "—"}</div>
      {(verbose || !row.user_email) && row.user_id && (
        <div className="font-mono text-[10px] text-muted-foreground truncate">
          {row.user_id.slice(0, verbose ? 36 : 8)}
          {!verbose && "…"}
        </div>
      )}
    </div>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div>{children}</div>
    </div>
  );
}

function ActivityCard({ row, onClick }: { row: AdminActivity; onClick: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="w-full text-left rounded-lg border border-border/60 bg-card p-3 space-y-1.5 active:scale-[0.99] transition-transform"
      >
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
          <div className="font-mono text-xs truncate">{row.action}</div>
          <div className="flex items-center gap-1 shrink-0">
            <KindBadge kind={row.kind} />
            <ChevronRight className="h-3 w-3 text-muted-foreground" />
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="truncate">
            {row.user_email ?? (row.user_id ? `${row.user_id.slice(0, 8)}…` : "system")}
          </span>
          <span className="shrink-0 whitespace-nowrap">
            {formatDistanceToNow(new Date(row.created_at), { addSuffix: true })}
          </span>
        </div>
        {row.details && (
          <div className="text-[11px] text-muted-foreground/80 break-words line-clamp-2 pt-0.5">
            {row.details}
          </div>
        )}
      </button>
    </li>
  );
}
