import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { format } from "date-fns";
import { Search, ShieldCheck, ShieldOff } from "lucide-react";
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
import { toast } from "sonner";
import { listAdminUsers, setUserAdminRole, type AdminUser } from "@/lib/admin.functions";

export const Route = createFileRoute("/_authenticated/admin/users")({
  component: AdminUsers,
  head: () => ({ meta: [{ title: "Admin · Users" }] }),
});

function AdminUsers() {
  const listUsers = useServerFn(listAdminUsers);
  const toggleRole = useServerFn(setUserAdminRole);
  const qc = useQueryClient();
  const [query, setQuery] = useState("");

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
          {usersQ.data?.length ?? 0} registered · grant or revoke admin access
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
                  />
                ))}
              </ul>

              {/* Desktop: table */}
              <div className="hidden lg:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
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
                      return (
                        <TableRow key={u.id}>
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
                          <TableCell className="text-right">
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
}: {
  u: AdminUser;
  pending: boolean;
  onToggle: (grant: boolean) => void;
}) {
  const isAdmin = u.roles.includes("admin");
  return (
    <li className="rounded-lg border border-border/60 bg-card p-3.5 space-y-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold truncate">{u.display_name ?? "—"}</div>
          <div className="text-xs text-muted-foreground truncate">{u.email ?? u.id}</div>
        </div>
        <RoleBadges roles={u.roles} />
      </div>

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
    </li>
  );
}
