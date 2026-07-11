import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  Camera,
  Check,
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  Shield,
  Trash2,
  User,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ensureMyProfile } from "@/lib/profile.functions";
import { CustomWalletIcon } from "@/components/icons/wallet-icon";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/profile")({
  component: ProfilePage,
  head: () => ({
    meta: [{ title: "Profile — Polymarket Liquidity Suite" }],
  }),
});

const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB

const card =
  "rounded-2xl border border-border/55 bg-card/90 shadow-sm overflow-hidden";
const cardPad = "p-4 sm:p-5";
const field =
  "h-11 rounded-xl border-border/50 bg-background/40 font-display text-sm";
const labelCls =
  "text-[10px] font-semibold uppercase tracking-wider text-muted-foreground font-display";

function ProfilePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const ensureProfile = useServerFn(ensureMyProfile);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [avatarPath, setAvatarPath] = useState<string | null>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);

  async function refreshAvatarUrl(path: string | null) {
    if (!path) {
      setAvatarUrl(null);
      return;
    }
    if (/^https?:\/\//i.test(path)) {
      setAvatarUrl(path);
      return;
    }
    const { data, error } = await supabase.storage.from("avatars").createSignedUrl(path, 3600);
    if (error) {
      setAvatarUrl(null);
      return;
    }
    setAvatarUrl(data.signedUrl);
  }

  useEffect(() => {
    (async () => {
      try {
        const { data: userData } = await supabase.auth.getUser();
        const user = userData.user;
        if (!user) return;
        setEmail(user.email ?? null);
        setUserId(user.id);

        try {
          await ensureProfile({});
        } catch {
          /* continue */
        }

        let { data: profile } = await supabase
          .from("profiles")
          .select("display_name, avatar_url, email")
          .eq("id", user.id)
          .maybeSingle();

        if (!profile) {
          await supabase.from("profiles").upsert({
            id: user.id,
            email: user.email ?? null,
            display_name: user.email?.split("@")[0] ?? "Trader",
          });
          const again = await supabase
            .from("profiles")
            .select("display_name, avatar_url, email")
            .eq("id", user.id)
            .maybeSingle();
          profile = again.data;
        }

        setDisplayName(profile?.display_name ?? user.email?.split("@")[0] ?? "");
        setAvatarPath(profile?.avatar_url ?? null);
        if (profile?.email) setEmail(profile.email);
        await refreshAvatarUrl(profile?.avatar_url ?? null);
      } finally {
        setLoadingProfile(false);
      }
    })();
  }, [ensureProfile]);

  async function saveProfile() {
    if (!userId) return;
    setSavingProfile(true);
    const { error } = await supabase.from("profiles").upsert(
      {
        id: userId,
        display_name: displayName.trim() || null,
        email: email,
      },
      { onConflict: "id" },
    );
    setSavingProfile(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Profile updated");
      void queryClient.invalidateQueries({ queryKey: ["header-profile"] });
    }
  }

  async function onPickAvatar(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !userId) return;
    if (!file.type.startsWith("image/")) return toast.error("Please choose an image file");
    if (file.size > MAX_AVATAR_BYTES) return toast.error("Image must be 2 MB or smaller");

    setUploadingAvatar(true);
    try {
      const ext =
        (file.name.split(".").pop() || "png").toLowerCase().replace(/[^a-z0-9]/g, "") || "png";
      const path = `${userId}/avatar-${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from("avatars")
        .upload(path, file, { upsert: true, contentType: file.type });
      if (upErr) throw upErr;

      if (avatarPath && avatarPath !== path) {
        await supabase.storage.from("avatars").remove([avatarPath]);
      }

      const { error: dbErr } = await supabase
        .from("profiles")
        .update({ avatar_url: path })
        .eq("id", userId);
      if (dbErr) throw dbErr;

      setAvatarPath(path);
      await refreshAvatarUrl(path);
      void queryClient.invalidateQueries({ queryKey: ["header-profile"] });
      toast.success("Profile picture updated");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Upload failed";
      if (/bucket not found/i.test(msg)) {
        toast.error(
          "Storage bucket “avatars” is missing. Run scripts/1/ensure-avatars-bucket.sql in Supabase SQL Editor.",
        );
      } else {
        toast.error(msg);
      }
    } finally {
      setUploadingAvatar(false);
    }
  }

  async function removeAvatar() {
    if (!userId || !avatarPath) return;
    setUploadingAvatar(true);
    try {
      await supabase.storage.from("avatars").remove([avatarPath]);
      const { error } = await supabase.from("profiles").update({ avatar_url: null }).eq("id", userId);
      if (error) throw error;
      setAvatarPath(null);
      setAvatarUrl(null);
      void queryClient.invalidateQueries({ queryKey: ["header-profile"] });
      toast.success("Profile picture removed");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Remove failed");
    } finally {
      setUploadingAvatar(false);
    }
  }

  async function changePassword() {
    if (newPassword.length < 8) return toast.error("Password must be at least 8 characters");
    if (newPassword !== confirmPassword) return toast.error("Passwords don't match");
    setChangingPassword(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    setChangingPassword(false);
    if (error) return toast.error(error.message);
    setNewPassword("");
    setConfirmPassword("");
    toast.success("Password changed");
  }

  async function signOut() {
    await queryClient.cancelQueries();
    queryClient.clear();
    try {
      const { clearAuthSessionCache } = await import("@/routes/_authenticated/route");
      clearAuthSessionCache();
    } catch {
      /* ignore */
    }
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  const initials = (displayName || email || "TR")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 2)
    .toUpperCase() || "TR";

  const shortId = userId ? `${userId.slice(0, 8)}…${userId.slice(-4)}` : "—";

  return (
    <div className="space-y-3 sm:space-y-4 min-w-0 pb-6 max-w-4xl mx-auto overflow-x-hidden">
      {/* Hero */}
      <section
        className={cn(
          card,
          "relative p-4 sm:p-6",
          "border-primary/25 shadow-primary/5 ring-1 ring-primary/10",
        )}
      >
        <div className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent" />

        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4 min-w-0">
            {/* Avatar */}
            <div className="relative shrink-0">
              <div
                className={cn(
                  "grid h-20 w-20 sm:h-24 sm:w-24 place-items-center overflow-hidden rounded-2xl",
                  "bg-gradient-to-br from-primary/50 via-primary/30 to-chart-2/40",
                  "text-xl sm:text-2xl font-bold text-primary-foreground font-display",
                  "ring-2 ring-primary/35 shadow-lg shadow-primary/10",
                )}
              >
                {loadingProfile ? (
                  <Loader2 className="h-7 w-7 animate-spin opacity-80" />
                ) : avatarUrl ? (
                  <img src={avatarUrl} alt="Profile" className="h-full w-full object-cover" />
                ) : (
                  initials
                )}
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingAvatar || loadingProfile}
                className={cn(
                  "absolute -bottom-1.5 -right-1.5 grid h-9 w-9 place-items-center rounded-xl",
                  "bg-background border border-border/60 text-foreground shadow-md",
                  "hover:bg-primary/15 hover:border-primary/40 hover:text-primary",
                  "disabled:opacity-50 transition-colors",
                )}
                aria-label="Change profile picture"
              >
                {uploadingAvatar ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Camera className="h-4 w-4" />
                )}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={onPickAvatar}
              />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight font-display truncate">
                  {loadingProfile ? "Loading…" : displayName || "Trader"}
                </h1>
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 text-primary ring-1 ring-primary/25 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                  <User className="h-3 w-3" />
                  Profile
                </span>
              </div>
              <p className="mt-1 text-sm text-muted-foreground flex items-center gap-1.5 min-w-0">
                <Mail className="h-3.5 w-3.5 shrink-0 opacity-70" />
                <span className="truncate">{email ?? "—"}</span>
              </p>
              <p className="mt-1 text-[11px] font-mono text-muted-foreground/70 truncate">
                ID {shortId}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 sm:justify-end">
            <Button variant="outline" size="sm" className="rounded-xl h-10 gap-2" asChild>
              <Link to="/wallets">
                <CustomWalletIcon className="h-4 w-4" />
                Wallets
              </Link>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="rounded-xl h-10 gap-2"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingAvatar || loadingProfile}
            >
              {uploadingAvatar ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
              {avatarPath ? "Change photo" : "Add photo"}
            </Button>
          </div>
        </div>
      </section>

      {/* Main grid */}
      <div className="grid gap-3 sm:gap-4 lg:grid-cols-5">
        {/* Account — wider */}
        <section className={cn(card, "lg:col-span-3")}>
          <div className="flex items-center justify-between gap-2 border-b border-border/40 px-4 sm:px-5 py-3.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary ring-1 ring-primary/25">
                <User className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold font-display">Account details</h2>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Public name and email for this desk
                </p>
              </div>
            </div>
          </div>

          <div className={cn(cardPad, "space-y-4")}>
            {/* Photo row */}
            <div className="rounded-xl border border-border/45 bg-background/35 p-3.5 space-y-3">
              <Label className={labelCls}>Profile picture</Label>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  variant="secondary"
                  className="rounded-xl h-10"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingAvatar || loadingProfile}
                >
                  {uploadingAvatar ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Camera className="mr-2 h-4 w-4" />
                  )}
                  {avatarPath ? "Replace" : "Upload"}
                </Button>
                {avatarPath && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="rounded-xl h-10 text-destructive hover:text-destructive hover:bg-destructive/10"
                    onClick={removeAvatar}
                    disabled={uploadingAvatar}
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Remove
                  </Button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">PNG, JPG, WebP · max 2 MB</p>
            </div>

            <div className="space-y-1.5">
              <Label className={labelCls}>Email</Label>
              <div
                className={cn(
                  field,
                  "flex items-center gap-2.5 px-3 text-muted-foreground cursor-default",
                )}
              >
                <Mail className="h-4 w-4 shrink-0 opacity-60" />
                <span className="truncate text-foreground/90">{email ?? "—"}</span>
              </div>
              <p className="text-[11px] text-muted-foreground">Managed by sign-in · not editable here</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="display-name" className={labelCls}>
                Display name
              </Label>
              <Input
                id="display-name"
                className={field}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={loadingProfile}
                placeholder="Trader desk name"
              />
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                onClick={saveProfile}
                disabled={savingProfile || loadingProfile}
                className="rounded-xl h-11 min-w-[8.5rem] font-semibold gap-2"
              >
                {savingProfile ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                Save changes
              </Button>
            </div>
          </div>
        </section>

        {/* Side column */}
        <div className="lg:col-span-2 space-y-3 sm:space-y-4">
          {/* Security */}
          <section className={card}>
            <div className="flex items-center gap-2.5 border-b border-border/40 px-4 sm:px-5 py-3.5">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-warning/12 text-warning ring-1 ring-warning/30">
                <Shield className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold font-display">Security</h2>
                <p className="text-[11px] text-muted-foreground mt-0.5">Password · min 8 characters</p>
              </div>
            </div>
            <div className={cn(cardPad, "space-y-3.5")}>
              <div className="space-y-1.5">
                <Label htmlFor="new-password" className={labelCls}>
                  New password
                </Label>
                <div className="relative">
                  <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground/60 pointer-events-none" />
                  <Input
                    id="new-password"
                    type="password"
                    className={cn(field, "pl-10")}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                    placeholder="••••••••"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="confirm-password" className={labelCls}>
                  Confirm password
                </Label>
                <Input
                  id="confirm-password"
                  type="password"
                  className={field}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="••••••••"
                />
              </div>
              <Button
                onClick={changePassword}
                disabled={changingPassword || !newPassword}
                variant="secondary"
                className="w-full rounded-xl h-11 font-semibold gap-2"
              >
                {changingPassword ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Shield className="h-4 w-4" />
                )}
                Update password
              </Button>
            </div>
          </section>

          {/* Session */}
          <section className={cn(card, "border-destructive/20")}>
            <div className="flex items-center gap-2.5 border-b border-border/40 px-4 sm:px-5 py-3.5">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-destructive/12 text-destructive ring-1 ring-destructive/25">
                <LogOut className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold font-display">Session</h2>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Sign out of this browser
                </p>
              </div>
            </div>
            <div className={cardPad}>
              <p className="text-xs text-muted-foreground leading-relaxed mb-3">
                Clears local session and returns to the sign-in screen. Open orders and bots are not
                cancelled — use Dashboard kill switch if needed.
              </p>
              <Button
                variant="destructive"
                onClick={signOut}
                className="w-full rounded-xl h-11 font-semibold gap-2"
              >
                <LogOut className="h-4 w-4" />
                Sign out
              </Button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
