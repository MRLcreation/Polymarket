import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { format } from "date-fns";
import {
  Users,
  Activity,
  ShieldCheck,
  UserPlus,
  ArrowUpRight,
  Settings as SettingsIcon,
  ScrollText,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getAdminStats } from "@/lib/admin.functions";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";

export const Route = createFileRoute("/_authenticated/admin/")({
  component: AdminDashboard,
  head: () => ({
    meta: [
      { title: "Admin · Dashboard" },
      { name: "description", content: "Admin dashboard with system stats and recent signups." },
    ],
  }),
});

function AdminDashboard() {
  const fetchStats = useServerFn(getAdminStats);
  const q = useQuery({
    queryKey: ["admin", "stats"],
    queryFn: () => fetchStats(),
    refetchInterval: 30_000,
    refetchOnWindowFocus: false,
    staleTime: 15_000,
  });

  const tiles = [
    { label: "Total users", value: q.data?.total_users, icon: Users, accent: "text-primary" },
    { label: "Admins", value: q.data?.total_admins, icon: ShieldCheck, accent: "text-destructive" },
    { label: "Wallets", value: q.data?.total_wallets, icon: CustomWalletIcon, accent: "text-chart-2" },
    { label: "Activity · 24h", value: q.data?.activity_24h, icon: Activity, accent: "text-success" },
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-5 sm:space-y-6">
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight truncate">
            Admin Dashboard
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            System-wide overview · refreshes every 30s
          </p>
        </div>
        <Link
          to="/admin/users"
          className="shrink-0 inline-flex items-center gap-1 text-xs sm:text-sm text-primary hover:underline whitespace-nowrap"
        >
          Manage <span className="hidden sm:inline">users</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </header>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {tiles.map((t) => {
          const Icon = t.icon;
          return (
            <Card key={t.label}>
              <CardContent className="p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] sm:text-xs uppercase tracking-wider text-muted-foreground truncate">
                    {t.label}
                  </span>
                  <Icon className={`h-4 w-4 shrink-0 ${t.accent}`} />
                </div>
                <div className="mt-2 sm:mt-3 text-2xl sm:text-3xl font-semibold tabular-nums">
                  {q.isLoading ? (
                    <Skeleton className="h-7 sm:h-8 w-16" />
                  ) : (
                    (t.value ?? 0).toLocaleString()
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 space-y-0">
            <CardTitle className="text-base flex items-center gap-2 min-w-0">
              <UserPlus className="h-4 w-4 shrink-0" />
              <span className="truncate">Recent signups</span>
            </CardTitle>
            <span className="text-[11px] sm:text-xs text-muted-foreground whitespace-nowrap">
              {q.data ? `${q.data.signups_7d} in 7d` : ""}
            </span>
          </CardHeader>
          <CardContent>
            {q.isLoading ? (
              <div className="space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : (q.data?.recent_signups ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground py-6 text-center">No signups yet.</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {q.data!.recent_signups.map((u) => (
                  <li
                    key={u.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">{u.display_name ?? "—"}</div>
                      <div className="text-xs text-muted-foreground truncate">
                        {u.email ?? u.id}
                      </div>
                    </div>
                    <span className="text-[11px] sm:text-xs text-muted-foreground whitespace-nowrap">
                      {format(new Date(u.created_at), "MMM d, HH:mm")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Quick links</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <QuickLink to="/admin/users" icon={Users} label="Manage users & roles" />
            <QuickLink to="/admin/activity" icon={ScrollText} label="Review activity logs" />
            <QuickLink to="/admin/settings" icon={SettingsIcon} label="System settings" />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function QuickLink({
  to,
  icon: Icon,
  label,
}: {
  to: string;
  icon: typeof Users;
  label: string;
}) {
  return (
    <Link
      to={to}
      className="flex items-center gap-3 rounded-md border border-border/60 px-3 py-2.5 text-sm hover:bg-accent/40 active:bg-accent/60 transition-colors"
    >
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-accent/30">
        <Icon className="h-3.5 w-3.5" />
      </span>
      <span className="truncate">{label}</span>
      <ArrowUpRight className="ml-auto h-3.5 w-3.5 text-muted-foreground" />
    </Link>
  );
}
