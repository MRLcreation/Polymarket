// Market Diagnostics — CLOB preflight metadata + local markets row + ledger audit.
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Database,
  ExternalLink,
  Loader2,
  Radar,
  RefreshCw,
  Search,
  Stethoscope,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LedgerAuditPanel } from "@/components/ledger-audit-panel";
import { getMarketDiagnostics } from "@/lib/market-diagnostics.functions";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const searchSchema = z.object({
  conditionId: z
    .string()
    .optional()
    .transform((v) => {
      const t = v?.trim();
      return t ? t : undefined;
    }),
  slug: z
    .string()
    .optional()
    .transform((v) => {
      const t = v?.trim();
      return t ? t : undefined;
    }),
});

export const Route = createFileRoute("/_authenticated/diagnostics")({
  head: () => ({ meta: [{ title: "Diagnostics — Polymarket Liquidity Suite" }] }),
  validateSearch: (s) => searchSchema.parse(s ?? {}),
  component: DiagnosticsPage,
});

const card =
  "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";
const field =
  "h-11 rounded-xl border-border/50 bg-background/40 font-display text-sm";
const labelCls =
  "text-[10px] font-semibold uppercase tracking-wider text-muted-foreground font-display";

function DiagnosticsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const fetchDiag = useServerFn(getMarketDiagnostics);

  const [cid, setCid] = useState(search.conditionId ?? "");
  const [slug, setSlug] = useState(search.slug ?? "");

  // Keep inputs in sync when URL search changes (back/forward, deep links)
  useEffect(() => {
    setCid(search.conditionId ?? "");
    setSlug(search.slug ?? "");
  }, [search.conditionId, search.slug]);

  const key = useMemo(() => {
    if (search.conditionId) return { condition_id: search.conditionId } as const;
    if (search.slug) return { slug: search.slug } as const;
    return null;
  }, [search.conditionId, search.slug]);

  const diagQ = useQuery({
    enabled: !!key,
    queryKey: ["diagnostics", key],
    queryFn: () => fetchDiag({ data: key! }),
    refetchInterval: 30_000,
    staleTime: 15_000,
    retry: 1,
    placeholderData: (prev) => prev,
  });

  const d = diagQ.data;
  // Server computes strict tradable (active===true && accepting===true && no error)
  const tradable = !!(d && (d.tradable === true || (
    // Back-compat if older payload without tradable field
    !d.clob_error && d.active === true && d.accepting_orders === true
  )));

  const healthItems = d
    ? [
        {
          label: "CLOB reach",
          ok: !d.clob_error,
          detail: d.clob_error ? d.clob_error : "OK",
        },
        {
          label: "Active",
          ok: d.active === true,
          detail: String(d.active ?? "—"),
        },
        {
          label: "Accepting orders",
          ok: d.accepting_orders === true,
          detail: String(d.accepting_orders ?? "—"),
        },
        {
          label: "Local row",
          ok: !!d.local,
          detail: d.local ? d.local.status ?? "synced" : "not synced",
        },
      ]
    : [];

  function runLookup(e?: React.FormEvent) {
    e?.preventDefault();
    const conditionId = cid.trim() || undefined;
    const slugVal = slug.trim() || undefined;
    if (!conditionId && !slugVal) {
      toast.message("Enter a condition ID or market slug");
      navigate({ search: {} });
      return;
    }
    navigate({
      search: {
        conditionId,
        // Prefer condition id when both filled — avoid ambiguous dual keys
        slug: conditionId ? undefined : slugVal,
      },
    });
  }

  function copy(text: string, label: string) {
    void navigator.clipboard.writeText(text).then(
      () => toast.success(`${label} copied`),
      () => toast.error("Copy failed"),
    );
  }

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-5xl mx-auto overflow-x-hidden">
      {/* Hero */}
      <section className={cn(card, "relative p-4 sm:p-6 border-primary/20 ring-1 ring-primary/10")}>
        <div className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-primary/55 to-transparent" />
        <div className="pointer-events-none absolute -right-12 -top-16 h-40 w-40 rounded-full bg-primary/10 blur-3xl" />

        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3 sm:gap-4 min-w-0">
            <span className="grid h-12 w-12 sm:h-14 sm:w-14 shrink-0 place-items-center rounded-2xl bg-primary/15 text-primary ring-1 ring-primary/30 shadow-sm">
              <Stethoscope className="h-6 w-6 sm:h-7 sm:w-7" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight font-display">
                  Diagnostics
                </h1>
                <span className="rounded-full bg-primary/12 text-primary ring-1 ring-primary/25 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                  Preflight lab
                </span>
              </div>
              <p className="mt-1.5 text-xs sm:text-sm text-muted-foreground max-w-xl leading-relaxed">
                Inspect live CLOB metadata (fees, tick, min size, accepting orders) against your
                local market row before you trade.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link
                  to="/markets"
                  preload="intent"
                  className="inline-flex h-8 items-center rounded-lg border border-border/50 bg-background/40 px-2.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:border-primary/30 transition-colors"
                >
                  Markets →
                </Link>
                <Link
                  to="/engine"
                  preload="intent"
                  className="inline-flex h-8 items-center rounded-lg border border-border/50 bg-background/40 px-2.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:border-primary/30 transition-colors"
                >
                  Engine →
                </Link>
                <a
                  href="https://clob.polymarket.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border/50 bg-background/40 px-2.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:border-primary/30 transition-colors"
                >
                  CLOB API <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          </div>

          {d && (
            <div
              className={cn(
                "shrink-0 rounded-xl border px-4 py-3 min-w-[9.5rem]",
                tradable
                  ? "border-success/30 bg-success/10"
                  : "border-warning/30 bg-warning/10",
              )}
            >
              <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
                Trade gate
              </div>
              <div
                className={cn(
                  "mt-1 flex items-center gap-1.5 text-sm font-semibold font-display",
                  tradable ? "text-success" : "text-warning",
                )}
              >
                {tradable ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : (
                  <AlertTriangle className="h-4 w-4" />
                )}
                {tradable ? "Likely OK" : "Check flags"}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Ledger audit */}
      <section className={card}>
        <div className="flex items-center gap-2.5 border-b border-border/40 px-4 sm:px-5 py-3.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-chart-2/15 text-chart-2 ring-1 ring-chart-2/30">
            <Activity className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold font-display">Ledger reconciliation</h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Paper cash vs inventory forensic audit
            </p>
          </div>
        </div>
        <div className="p-3 sm:p-4">
          <LedgerAuditPanel />
        </div>
      </section>

      {/* Lookup */}
      <section className={card}>
        <div className="flex items-center justify-between gap-2 border-b border-border/40 px-4 sm:px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
              <Search className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold font-display">Market lookup</h2>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Condition ID or market slug
              </p>
            </div>
          </div>
          {key && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="rounded-lg h-8 gap-1.5 text-xs"
              onClick={() => diagQ.refetch()}
              disabled={diagQ.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", diagQ.isFetching && "animate-spin")} />
              Refresh
            </Button>
          )}
        </div>

        <form
          className="p-4 sm:p-5 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={runLookup}
        >
          <div className="space-y-1.5">
            <Label htmlFor="cid" className={labelCls}>
              Condition ID
            </Label>
            <Input
              id="cid"
              value={cid}
              onChange={(e) => setCid(e.target.value)}
              placeholder="0x…"
              className={cn(field, "font-mono text-xs")}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="slug" className={labelCls}>
              Slug
            </Label>
            <Input
              id="slug"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="world-cup-winner-france"
              className={field}
            />
          </div>
          <Button type="submit" className="h-11 rounded-xl font-semibold gap-2 min-w-[7.5rem]">
            <Radar className="h-4 w-4" />
            Look up
          </Button>
        </form>
      </section>

      {/* Empty state */}
      {!key && (
        <div className="rounded-2xl border border-dashed border-border/50 bg-card/50 px-4 py-12 text-center">
          <Radar className="mx-auto h-8 w-8 text-muted-foreground/50 mb-3" />
          <p className="text-sm font-medium text-foreground/90">No market selected</p>
          <p className="mt-1 text-xs text-muted-foreground max-w-sm mx-auto">
            Paste a condition ID or slug above. You can also open Diagnostics from an event desk
            when available.
          </p>
        </div>
      )}

      {/* Loading */}
      {key && diagQ.isLoading && !d && (
        <div className={cn(card, "flex items-center justify-center gap-2 py-14 text-sm text-muted-foreground")}>
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          Fetching CLOB metadata…
        </div>
      )}

      {/* Error */}
      {diagQ.error && (
        <div className="rounded-2xl border border-destructive/35 bg-destructive/10 px-4 py-3.5 flex items-start gap-2.5 text-sm text-destructive">
          <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{(diagQ.error as Error).message}</span>
        </div>
      )}

      {/* Results */}
      {d && (
        <>
          {/* Health chips */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            {healthItems.map((h) => (
              <div
                key={h.label}
                className={cn(
                  "rounded-xl border px-3 py-2.5 min-w-0",
                  h.ok
                    ? "border-success/25 bg-success/5"
                    : "border-warning/30 bg-warning/5",
                )}
              >
                <div className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-wider text-muted-foreground font-display">
                  {h.ok ? (
                    <CheckCircle2 className="h-3 w-3 text-success" />
                  ) : (
                    <AlertTriangle className="h-3 w-3 text-warning" />
                  )}
                  {h.label}
                </div>
                <div
                  className={cn(
                    "mt-1 text-xs font-semibold truncate font-display",
                    h.ok ? "text-success" : "text-warning",
                  )}
                >
                  {h.detail}
                </div>
              </div>
            ))}
          </div>

          <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
            {/* CLOB card */}
            <section className={card}>
              <div className="flex items-center justify-between gap-2 border-b border-border/40 px-4 sm:px-5 py-3.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sky-500/12 text-sky-400 ring-1 ring-sky-500/30">
                    <Radar className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold font-display">CLOB preflight</h2>
                    <p className="text-[11px] text-muted-foreground mt-0.5 truncate font-mono">
                      clob.polymarket.com/markets/…
                    </p>
                  </div>
                </div>
              </div>
              <div className="p-4 sm:p-5">
                {d.clob_error ? (
                  <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-3 text-sm text-destructive">
                    {d.clob_error}
                  </div>
                ) : (
                  <dl className="space-y-0 divide-y divide-border/40">
                    <Field k="Fee rate (bps)" v={fmt(d.fee_rate_bps)} mono />
                    <Field k="Minimum tick" v={fmt(d.minimum_tick_size)} mono />
                    <Field k="Min order size" v={fmt(d.minimum_order_size)} mono />
                    <Field k="Active" v={String(d.active ?? "—")} ok={d.active === true} />
                    <Field
                      k="Accepting orders"
                      v={String(d.accepting_orders ?? "—")}
                      ok={d.accepting_orders === true}
                    />
                    <Field k="Neg risk" v={String(d.neg_risk ?? "—")} />
                    <Field
                      k="Condition ID"
                      v={d.condition_id || "—"}
                      mono
                      onCopy={
                        d.condition_id
                          ? () => copy(d.condition_id, "Condition ID")
                          : undefined
                      }
                    />
                  </dl>
                )}
              </div>
            </section>

            {/* Local DB card */}
            <section className={card}>
              <div className="flex items-center gap-2.5 border-b border-border/40 px-4 sm:px-5 py-3.5">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-500/12 text-emerald-400 ring-1 ring-emerald-500/30">
                  <Database className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold font-display">Local market row</h2>
                  <p className="text-[11px] text-muted-foreground mt-0.5">public.markets</p>
                </div>
              </div>
              <div className="p-4 sm:p-5">
                {!d.local ? (
                  <div className="rounded-xl border border-dashed border-border/50 bg-background/30 px-3 py-6 text-center text-sm text-muted-foreground leading-relaxed">
                    Not synced locally yet.
                    <br />
                    <span className="text-xs">
                      Created on first trade via <code className="font-mono">ensureMarket</code>.
                    </span>
                  </div>
                ) : (
                  <dl className="space-y-0 divide-y divide-border/40">
                    <Field k="Status" v={d.local.status ?? "—"} ok={d.local.status === "Active"} />
                    <Field k="Spread" v={fmt(d.local.spread)} mono />
                    <Field k="Midpoint" v={fmt(d.local.midpoint)} mono />
                    <Field
                      k="Slug"
                      v={d.local.slug ?? "—"}
                      mono
                      onCopy={
                        d.local.slug ? () => copy(d.local!.slug!, "Slug") : undefined
                      }
                    />
                    <Field k="Name" v={d.local.name ?? "—"} />
                    <Field k="Last synced" v={d.local.last_synced_at ?? "—"} mono />
                    {d.local.condition_id && (
                      <Field
                        k="Local condition"
                        v={d.local.condition_id}
                        mono
                        onCopy={() => copy(d.local!.condition_id!, "Condition ID")}
                      />
                    )}
                    {(d.local.clob_token_id_yes || d.local.clob_token_id_no) && (
                      <>
                        <Field
                          k="Token YES"
                          v={
                            d.local.clob_token_id_yes
                              ? `${d.local.clob_token_id_yes.slice(0, 10)}…`
                              : "—"
                          }
                          mono
                          onCopy={
                            d.local.clob_token_id_yes
                              ? () => copy(d.local!.clob_token_id_yes!, "YES token")
                              : undefined
                          }
                        />
                        <Field
                          k="Token NO"
                          v={
                            d.local.clob_token_id_no
                              ? `${d.local.clob_token_id_no.slice(0, 10)}…`
                              : "—"
                          }
                          mono
                          onCopy={
                            d.local.clob_token_id_no
                              ? () => copy(d.local!.clob_token_id_no!, "NO token")
                              : undefined
                          }
                        />
                      </>
                    )}
                  </dl>
                )}
              </div>
            </section>
          </div>

          {/* Raw JSON */}
          {d.clob && (
            <section className={card}>
              <div className="flex items-center justify-between gap-2 border-b border-border/40 px-4 sm:px-5 py-3.5">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold font-display">Raw CLOB payload</h2>
                  <p className="text-[11px] text-muted-foreground mt-0.5">Full response for support / debug</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-lg h-8 gap-1.5 text-xs shrink-0"
                  onClick={() => copy(JSON.stringify(d.clob, null, 2), "JSON")}
                >
                  <ClipboardCopy className="h-3.5 w-3.5" />
                  Copy
                </Button>
              </div>
              <pre className="max-h-80 overflow-auto p-4 text-[11px] leading-relaxed font-mono text-muted-foreground bg-background/40">
                {JSON.stringify(d.clob, null, 2)}
              </pre>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function fmt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  return String(n);
}

function Field({
  k,
  v,
  mono,
  ok,
  onCopy,
}: {
  k: string;
  v: string;
  mono?: boolean;
  ok?: boolean;
  onCopy?: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
      <dt className="text-[11px] text-muted-foreground shrink-0 font-display">{k}</dt>
      <dd className="flex items-center gap-1.5 min-w-0 text-right">
        {ok === true && <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />}
        {ok === false && <XCircle className="h-3.5 w-3.5 text-warning shrink-0" />}
        <span
          className={cn(
            "text-sm text-foreground break-all",
            mono && "font-mono text-xs",
          )}
        >
          {v}
        </span>
        {onCopy && (
          <button
            type="button"
            onClick={onCopy}
            className="shrink-0 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/50"
            aria-label={`Copy ${k}`}
          >
            <ClipboardCopy className="h-3.5 w-3.5" />
          </button>
        )}
      </dd>
    </div>
  );
}
