import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import { Badge } from "@/components/ui/badge";
import {
  ShieldCheck,
  Database,
  KeyRound,
  ArrowUpRight,
  Settings2,
  Bell,
  TrendingUp,
  Palette,
  Save,
  RotateCcw,
  AlertTriangle,
  Mail,
  Globe,
  Activity,
} from "lucide-react";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/admin/settings")({
  component: AdminSettings,
  head: () => ({ meta: [{ title: "Admin · System Settings" }] }),
});

const BRAND = "Polymarket Liquidity Suite";
const STORAGE_KEY = "pls.admin.settings.v1";

type Settings = {
  // General
  platformName: string;
  supportEmail: string;
  timezone: string;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  // Trading
  defaultSlippageBps: number;
  maxPositionUsd: number;
  requireTradeConfirmation: boolean;
  autoCancelStaleOrdersMin: number;
  // Risk
  globalKillSwitch: boolean;
  maxDailyDrawdownPct: number;
  // Notifications
  emailAlerts: boolean;
  pushAlerts: boolean;
  alertOnLargeFills: boolean;
  largeFillThresholdUsd: number;
  // Security
  enforceTwoFactor: boolean;
  sessionTimeoutMin: number;
  ipAllowlist: string;
  // Appearance
  uiDensity: "comfortable" | "compact";
  defaultTheme: "system" | "dark" | "light";
};

const DEFAULTS: Settings = {
  platformName: BRAND,
  supportEmail: "support@snapinsolutions.com",
  timezone: "UTC",
  maintenanceMode: false,
  maintenanceMessage: "We're performing scheduled maintenance. Please check back soon.",
  defaultSlippageBps: 25,
  maxPositionUsd: 50000,
  requireTradeConfirmation: true,
  autoCancelStaleOrdersMin: 30,
  globalKillSwitch: false,
  maxDailyDrawdownPct: 5,
  emailAlerts: true,
  pushAlerts: false,
  alertOnLargeFills: true,
  largeFillThresholdUsd: 10000,
  enforceTwoFactor: false,
  sessionTimeoutMin: 60,
  ipAllowlist: "",
  uiDensity: "comfortable",
  defaultTheme: "system",
};

function loadSettings(): Settings {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    return DEFAULTS;
  }
}

function AdminSettings() {
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [initial, setInitial] = useState<Settings>(DEFAULTS);

  useEffect(() => {
    const s = loadSettings();
    setSettings(s);
    setInitial(s);
  }, []);

  const dirty = useMemo(() => JSON.stringify(settings) !== JSON.stringify(initial), [settings, initial]);

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setSettings((prev) => ({ ...prev, [key]: value }));

  const save = () => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
      setInitial(settings);
      toast.success("Settings saved");
    } catch {
      toast.error("Failed to save settings");
    }
  };

  const reset = () => {
    setSettings(DEFAULTS);
    toast.message("Reverted to defaults — click Save to apply");
  };

  return (
    <div className="max-w-5xl mx-auto space-y-5 sm:space-y-6 pb-24">
      <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">System Settings</h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Configure platform behavior, trading limits, security, and notifications for {BRAND}.
          </p>
        </div>
        {dirty && (
          <Badge variant="outline" className="border-amber-500/40 text-amber-500 self-start">
            Unsaved changes
          </Badge>
        )}
      </header>

      {/* General */}
      <Card>
        <CardHeader className="flex flex-row items-center gap-2 space-y-0">
          <Settings2 className="h-4 w-4 text-primary shrink-0" />
          <div>
            <CardTitle className="text-base">General</CardTitle>
            <CardDescription className="text-xs">Platform identity and operational state</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="platformName">Platform name</Label>
            <Input
              id="platformName"
              value={settings.platformName}
              onChange={(e) => update("platformName", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="supportEmail">Support email</Label>
            <Input
              id="supportEmail"
              type="email"
              value={settings.supportEmail}
              onChange={(e) => update("supportEmail", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="timezone">Default timezone</Label>
            <Select value={settings.timezone} onValueChange={(v) => update("timezone", v)}>
              <SelectTrigger id="timezone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["UTC", "America/New_York", "America/Chicago", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Singapore", "Asia/Tokyo"].map((tz) => (
                  <SelectItem key={tz} value={tz}>{tz}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2 md:col-span-2">
            <div className="flex items-center justify-between rounded-md border p-3">
              <div className="space-y-0.5">
                <Label className="flex items-center gap-2">
                  <Globe className="h-3.5 w-3.5" /> Maintenance mode
                </Label>
                <p className="text-xs text-muted-foreground">
                  Block non-admin access and show a banner across the app.
                </p>
              </div>
              <Switch
                checked={settings.maintenanceMode}
                onCheckedChange={(v) => update("maintenanceMode", v)}
              />
            </div>
            {settings.maintenanceMode && (
              <Textarea
                rows={2}
                value={settings.maintenanceMessage}
                onChange={(e) => update("maintenanceMessage", e.target.value)}
                placeholder="Message displayed to users during maintenance"
              />
            )}
          </div>
        </CardContent>
      </Card>

      {/* Trading */}
      <Card>
        <CardHeader className="flex flex-row items-center gap-2 space-y-0">
          <TrendingUp className="h-4 w-4 text-chart-2 shrink-0" />
          <div>
            <CardTitle className="text-base">Trading & Execution</CardTitle>
            <CardDescription className="text-xs">Defaults applied to all market-making strategies</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Default slippage tolerance: <span className="text-foreground font-medium">{settings.defaultSlippageBps} bps</span></Label>
            <Slider
              value={[settings.defaultSlippageBps]}
              min={1}
              max={500}
              step={1}
              onValueChange={([v]) => update("defaultSlippageBps", v)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="maxPos">Max position size (USD)</Label>
            <Input
              id="maxPos"
              type="number"
              min={0}
              value={settings.maxPositionUsd}
              onChange={(e) => update("maxPositionUsd", Number(e.target.value))}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="staleMin">Auto-cancel stale orders after (minutes)</Label>
            <Input
              id="staleMin"
              type="number"
              min={1}
              value={settings.autoCancelStaleOrdersMin}
              onChange={(e) => update("autoCancelStaleOrdersMin", Number(e.target.value))}
            />
          </div>
          <div className="flex items-center justify-between rounded-md border p-3 md:mt-7">
            <div className="space-y-0.5">
              <Label>Require trade confirmation</Label>
              <p className="text-xs text-muted-foreground">Prompt before submitting manual orders</p>
            </div>
            <Switch
              checked={settings.requireTradeConfirmation}
              onCheckedChange={(v) => update("requireTradeConfirmation", v)}
            />
          </div>
        </CardContent>
      </Card>

      {/* Risk */}
      <Card className="border-destructive/30">
        <CardHeader className="flex flex-row items-center gap-2 space-y-0">
          <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
          <div>
            <CardTitle className="text-base">Risk Controls</CardTitle>
            <CardDescription className="text-xs">Platform-wide circuit breakers</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="flex items-center justify-between rounded-md border border-destructive/40 bg-destructive/5 p-3 md:col-span-2">
            <div className="space-y-0.5">
              <Label className="text-destructive">Global kill switch</Label>
              <p className="text-xs text-muted-foreground">
                Halt all automated trading, cancel open orders, and freeze new submissions.
              </p>
            </div>
            <Switch
              checked={settings.globalKillSwitch}
              onCheckedChange={(v) => update("globalKillSwitch", v)}
            />
          </div>
          <div className="space-y-2">
            <Label>Max daily drawdown: <span className="text-foreground font-medium">{settings.maxDailyDrawdownPct}%</span></Label>
            <Slider
              value={[settings.maxDailyDrawdownPct]}
              min={1}
              max={50}
              step={1}
              onValueChange={([v]) => update("maxDailyDrawdownPct", v)}
            />
            <p className="text-xs text-muted-foreground">Pauses strategies when breached</p>
          </div>
        </CardContent>
      </Card>

      {/* Notifications */}
      <Card>
        <CardHeader className="flex flex-row items-center gap-2 space-y-0">
          <Bell className="h-4 w-4 text-chart-3 shrink-0" />
          <div>
            <CardTitle className="text-base">Notifications</CardTitle>
            <CardDescription className="text-xs">Where and when alerts are delivered</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between rounded-md border p-3">
            <Label className="flex items-center gap-2"><Mail className="h-3.5 w-3.5" /> Email alerts</Label>
            <Switch checked={settings.emailAlerts} onCheckedChange={(v) => update("emailAlerts", v)} />
          </div>
          <div className="flex items-center justify-between rounded-md border p-3">
            <Label>Push notifications</Label>
            <Switch checked={settings.pushAlerts} onCheckedChange={(v) => update("pushAlerts", v)} />
          </div>
          <Separator />
          <div className="flex items-center justify-between rounded-md border p-3">
            <div className="space-y-0.5">
              <Label>Alert on large fills</Label>
              <p className="text-xs text-muted-foreground">Notify admins when a fill exceeds the threshold</p>
            </div>
            <Switch
              checked={settings.alertOnLargeFills}
              onCheckedChange={(v) => update("alertOnLargeFills", v)}
            />
          </div>
          {settings.alertOnLargeFills && (
            <div className="space-y-2">
              <Label htmlFor="lft">Large fill threshold (USD)</Label>
              <Input
                id="lft"
                type="number"
                min={0}
                value={settings.largeFillThresholdUsd}
                onChange={(e) => update("largeFillThresholdUsd", Number(e.target.value))}
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Security */}
      <Card>
        <CardHeader className="flex flex-row items-center gap-2 space-y-0">
          <ShieldCheck className="h-4 w-4 text-destructive shrink-0" />
          <div>
            <CardTitle className="text-base">Security & Access</CardTitle>
            <CardDescription className="text-xs">Authentication, sessions, and network restrictions</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="flex items-center justify-between rounded-md border p-3 md:col-span-2">
            <div className="space-y-0.5">
              <Label>Enforce two-factor authentication</Label>
              <p className="text-xs text-muted-foreground">Require 2FA for all admin accounts on next sign-in</p>
            </div>
            <Switch
              checked={settings.enforceTwoFactor}
              onCheckedChange={(v) => update("enforceTwoFactor", v)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="sto">Session timeout (minutes)</Label>
            <Input
              id="sto"
              type="number"
              min={5}
              max={1440}
              value={settings.sessionTimeoutMin}
              onChange={(e) => update("sessionTimeoutMin", Number(e.target.value))}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ipa">Admin IP allowlist</Label>
            <Input
              id="ipa"
              placeholder="10.0.0.0/24, 203.0.113.5"
              value={settings.ipAllowlist}
              onChange={(e) => update("ipAllowlist", e.target.value)}
            />
            <p className="text-xs text-muted-foreground">Comma-separated CIDRs. Leave empty to allow all.</p>
          </div>
          <div className="md:col-span-2 rounded-md border bg-muted/30 p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="font-medium">Roles & permissions</p>
                <p className="text-xs text-muted-foreground">
                  Grant or revoke admin access from the Users page.
                </p>
              </div>
              <Link
                to="/admin/users"
                className="inline-flex items-center gap-1 text-xs text-primary hover:underline shrink-0"
              >
                Manage users <ArrowUpRight className="h-3 w-3" />
              </Link>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Appearance */}
      <Card>
        <CardHeader className="flex flex-row items-center gap-2 space-y-0">
          <Palette className="h-4 w-4 text-chart-4 shrink-0" />
          <div>
            <CardTitle className="text-base">Appearance</CardTitle>
            <CardDescription className="text-xs">Visual defaults for the admin console</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="theme">Default theme</Label>
            <Select value={settings.defaultTheme} onValueChange={(v) => update("defaultTheme", v as Settings["defaultTheme"])}>
              <SelectTrigger id="theme"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="system">Match system</SelectItem>
                <SelectItem value="dark">Dark</SelectItem>
                <SelectItem value="light">Light</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="density">UI density</Label>
            <Select value={settings.uiDensity} onValueChange={(v) => update("uiDensity", v as Settings["uiDensity"])}>
              <SelectTrigger id="density"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="comfortable">Comfortable</SelectItem>
                <SelectItem value="compact">Compact</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Data & Secrets */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center gap-2 space-y-0">
            <Database className="h-4 w-4 text-chart-2 shrink-0" />
            <CardTitle className="text-base">Data Retention</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground space-y-2">
            <p>
              Activity logs are retained indefinitely. Configure scheduled jobs to age out old{" "}
              <code className="font-mono text-xs">wallet_activity</code> and{" "}
              <code className="font-mono text-xs">system_logs</code> rows.
            </p>
            <Link to="/admin/activity" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
              View activity log <Activity className="h-3 w-3" />
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center gap-2 space-y-0">
            <KeyRound className="h-4 w-4 text-primary shrink-0" />
            <CardTitle className="text-base">API Keys & Secrets</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            <p>
              Service and worker secrets are managed in the secure secret store. Rotate from backend
              settings — never commit credentials to source control.
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Sticky save bar */}
      <div className="fixed bottom-0 left-0 right-0 z-30 border-t bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-3 px-4 py-3">
          <p className="text-xs text-muted-foreground hidden sm:block">
            {dirty ? "You have unsaved changes" : "All changes saved"}
          </p>
          <div className="flex items-center gap-2 ml-auto">
            <Button variant="outline" size="sm" onClick={reset} disabled={!dirty}>
              <RotateCcw className="h-3.5 w-3.5 mr-1.5" /> Reset
            </Button>
            <Button size="sm" onClick={save} disabled={!dirty}>
              <Save className="h-3.5 w-3.5 mr-1.5" /> Save changes
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
