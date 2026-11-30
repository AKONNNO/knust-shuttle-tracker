import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bus, KeyRound, CheckCircle2, Eye, EyeOff, AlertTriangle, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Screen = "preparing" | "ready" | "error" | "done";

export default function ResetPassword() {
  const navigate = useNavigate();
  const [screen, setScreen] = useState<Screen>("preparing");
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);

  // Establish the recovery session. Password-reset email links arrive here with
  // a one-time `?code=` (PKCE) that must be exchanged before the new-password
  // form can be shown. Older hash-based links are picked up by getSession().
  useEffect(() => {
    let cancelled = false;
    let finalized = false;

    const ready = () => {
      if (cancelled || finalized) return;
      finalized = true;
      setScreen("ready");
    };
    const fail = (message: string) => {
      if (cancelled || finalized) return;
      finalized = true;
      setError(message);
      setScreen("error");
    };

    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");

    // If a session ever arrives async (hash tokens, auto sign-in after the
    // exchange), switch to the form as soon as we're signed in.
    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (nextSession) ready();
    });

    (async () => {
      if (code) {
        const { error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
        if (cancelled) return;
        if (exchangeErr) {
          fail(exchangeErr.message);
          return;
        }
        // Code is spent — clean the query params so a refresh doesn't replay it.
        window.history.replaceState({}, document.title, "/reset-password");
        ready();
        return;
      }

      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      if (data.session) {
        ready();
      } else {
        fail("This password-reset link is invalid or has expired.");
      }
    })();

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 6) {
      toast.error("Password must be at least 6 characters.");
      return;
    }
    if (password !== confirm) {
      toast.error("Passwords do not match.");
      return;
    }
    setBusy(true);
    const { error: err } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (err) {
      toast.error(err.message);
      return;
    }
    // End the recovery session so the user signs in fresh with the new password.
    await supabase.auth.signOut();
    setScreen("done");
  };

  return (
    <div className="min-h-dvh grid place-items-center bg-background px-5">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex items-center gap-3 justify-center">
          <span className="w-11 h-11 grid place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg">
            <Bus className="h-6 w-6" />
          </span>
          <div>
            <p className="font-extrabold text-lg tracking-tight">KNUST Shuttle</p>
            <p className="text-[10px] uppercase tracking-[0.2em] font-semibold text-primary">
              Reset password
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-border/70 bg-card p-6 shadow-[0_14px_40px_-18px_rgba(20,60,40,0.35)]">
          {screen === "preparing" && (
            <div className="py-8 text-center space-y-3">
              <LoaderCircle className="mx-auto h-8 w-8 animate-spin text-primary" />
              <p className="text-sm font-semibold text-muted-foreground">
                Preparing your secure reset link…
              </p>
            </div>
          )}

          {screen === "error" && (
            <div className="py-6 text-center space-y-3">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-red-100 text-red-700">
                <AlertTriangle className="h-6 w-6" />
              </span>
              <h2 className="font-extrabold text-xl tracking-tight">Link problem</h2>
              <p className="text-sm text-muted-foreground">{error}</p>
              <Button className="w-full mt-3" onClick={() => navigate("/login")}>
                Back to sign in
              </Button>
            </div>
          )}

          {screen === "ready" && (
            <form onSubmit={submit} className="space-y-4">
              <div className="text-center">
                <span className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-amber-100 text-amber-700">
                  <KeyRound className="h-6 w-6" />
                </span>
                <h1 className="font-extrabold text-xl tracking-tight">Choose a new password</h1>
                <p className="text-sm text-muted-foreground mt-1">
                  Make it at least 6 characters and something you'll remember.
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="pw">New password</Label>
                <div className="relative">
                  <Input
                    id="pw"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="new-password"
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((s) => !s)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cpw">Confirm new password</Label>
                <div className="relative">
                  <Input
                    id="cpw"
                    type={showPassword ? "text" : "password"}
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="new-password"
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((s) => !s)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? "Updating…" : "Update password"}
              </Button>
            </form>
          )}

          {screen === "done" && (
            <div className="py-6 text-center space-y-3">
              <CheckCircle2 className="mx-auto h-10 w-10 text-primary" />
              <h2 className="font-extrabold text-xl tracking-tight">All set!</h2>
              <p className="text-sm text-muted-foreground">
                Your password has been updated. Sign in with your new password.
              </p>
              <Button className="w-full mt-3" onClick={() => navigate("/login")}>
                Go to sign in
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
