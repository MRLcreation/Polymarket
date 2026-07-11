import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Gauge, LogIn, UserPlus } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { ensureMyProfile } from "@/lib/profile.functions";
import { registerDirect, confirmEmailDirect } from "@/lib/auth.functions";

import { toast } from "sonner";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — Polymarket Liquidity Suite" },
      { name: "description", content: "Sign in to your market-making terminal." },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const ensureProfile = useServerFn(ensureMyProfile);
  const doRegister = useServerFn(registerDirect);
  const doConfirmEmail = useServerFn(confirmEmailDirect);
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) navigate({ to: "/" });
    });
  }, [navigate]);

  async function finishLogin() {
    try {
      const res = (await ensureProfile()) as { ok?: boolean; warning?: string } | undefined;
      if (res && res.ok === false && res.warning) {
        toast.warning(res.warning);
      }
    } catch (profileErr: any) {
      console.warn("[auth] ensureProfile:", profileErr);
      toast.warning(
        profileErr?.message ||
          "Signed in, but profile setup incomplete. Run scripts/POLYBOOT_ONE_SCRIPT.sql if tables are missing.",
      );
    }
    navigate({ to: "/" });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      if (mode === "signup") {
        // Server creates user with email_confirm: true → no Gmail link
        await doRegister({
          data: {
            email: email.trim(),
            password,
            displayName: displayName || email.split("@")[0],
          },
        });

        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error) throw error;

        toast.success("Account created. Welcome!");
        await finishLogin();
        return;
      }

      // Sign in
      let { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      // Auto-approve unconfirmed accounts (no ask to open Gmail)
      if (error && /email not confirmed/i.test(error.message || "")) {
        await doConfirmEmail({
          data: { email: email.trim(), password },
        });
        const retry = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        error = retry.error;
      }

      if (error) {
        const msg = error.message || "Sign in failed";
        if (/invalid login|invalid credentials/i.test(msg)) {
          throw new Error("Wrong email or password. Use Sign up if you are new on this project.");
        }
        throw error;
      }

      await finishLogin();
    } catch (err: any) {
      const msg = err?.message || "Authentication failed";
      if (/rate limit|too many|429/i.test(msg)) {
        toast.error("Too many attempts. Wait a minute and try again.");
      } else if (/already exists/i.test(msg)) {
        toast.error(msg);
        setMode("signin");
      } else {
        toast.error(msg);
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="dark min-h-screen w-full text-foreground grid place-items-center px-4">
      <div className="w-full max-w-md glass rounded-2xl p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="grid h-11 w-11 place-items-center rounded-lg bg-primary/20 ring-1 ring-primary/40">
            <Gauge className="h-5 w-5 text-primary" />
          </div>
          <div>
            <div className="text-sm font-semibold">Polymarket Liquidity Suite</div>
            <div className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
              Institutional Terminal
            </div>
          </div>
        </div>

        <h1 className="text-2xl font-semibold tracking-tight">
          {mode === "signin" ? "Sign in to your desk" : "Create an account"}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {mode === "signin"
            ? "Access live order books, rewards, and risk controls."
            : "New accounts go straight into the app — no email confirmation."}
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-3">
          {mode === "signup" && (
            <Field label="Display name">
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Trader desk 01"
                className="w-full bg-transparent outline-none text-sm"
              />
            </Field>
          )}
          <Field label="Email">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@firm.com"
              className="w-full bg-transparent outline-none text-sm"
            />
          </Field>
          <Field label="Password">
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full bg-transparent outline-none text-sm"
            />
          </Field>

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 rounded-lg bg-primary text-primary-foreground py-2.5 text-sm font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {mode === "signin" ? <LogIn className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
            {loading ? "Working…" : mode === "signin" ? "Sign in" : "Create account"}
          </button>
        </form>

        <button
          onClick={() => setMode(mode === "signin" ? "signup" : "signin")}
          className="mt-4 w-full text-center text-xs text-muted-foreground hover:text-foreground"
        >
          {mode === "signin"
            ? "Need an account? Create one →"
            : "Already have an account? Sign in →"}
        </button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block rounded-lg border border-border/60 bg-background/40 px-3 py-2 focus-within:ring-1 focus-within:ring-primary/50">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      {children}
    </label>
  );
}
