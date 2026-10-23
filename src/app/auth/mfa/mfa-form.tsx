"use client";
// Language: TypeScript (React)
// Enrols (first time) or verifies a TOTP authenticator using Supabase Auth MFA.
// Once verified the session is upgraded to aal2, which PostgreSQL requires before
// any privileged-role permission takes effect.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, ShieldCheck } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, Alert } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

type Mode = { kind: "loading" } | { kind: "enrol"; factorId: string; qr: string; secret: string } | { kind: "verify"; factorId: string };

export function MfaForm({ email, next }: { email: string; next: string }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const { data, error: listErr } = await supabase.auth.mfa.listFactors();
      if (listErr) return setError("Could not load your security settings. Please sign in again.");
      const verified = data.totp.find((f: { id: string; status: string }) => f.status === "verified");
      if (verified) return setMode({ kind: "verify", factorId: verified.id });
      // Remove abandoned, unverified enrolments before starting a new one.
      for (const f of data.all.filter((x: { status: string }) => x.status !== "verified")) {
        await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const { data: enrolled, error: enrolErr } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: `Sanqo Expense ${new Date().toISOString().slice(0, 10)}`,
      });
      if (enrolErr || !enrolled) return setError("Could not start authenticator set-up.");
      setMode({ kind: "enrol", factorId: enrolled.id, qr: enrolled.totp.qr_code, secret: enrolled.totp.secret });
    })();
  }, []);

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (mode.kind === "loading") return;
    setBusy(true);
    setError(null);
    const supabase = createClient();
    const { error: vErr } = await supabase.auth.mfa.challengeAndVerify({ factorId: mode.factorId, code: code.trim() });
    setBusy(false);
    if (vErr) return setError("That code was not accepted. Check your authenticator app and try again.");
    router.replace(next);
    router.refresh();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-xl"><ShieldCheck className="h-5 w-5 text-brand" /> Two-step verification</CardTitle>
        <CardDescription>
          Your role can see company-wide financial records or administer Sanqo, so a second factor is required for {email}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {mode.kind === "loading" && !error && <Loader2 className="mx-auto animate-spin" aria-label="Loading" />}
        {mode.kind === "enrol" && (
          <div className="space-y-3 text-sm">
            <p>1. Scan this QR code with an authenticator app (Microsoft Authenticator, Google Authenticator, 1Password…).</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={mode.qr} alt="Authenticator QR code" className="mx-auto h-48 w-48 rounded border bg-white p-2" />
            <p className="break-all text-xs text-muted-foreground">Or enter this key manually: <code>{mode.secret}</code></p>
            <p>2. Enter the 6-digit code it shows.</p>
          </div>
        )}
        {mode.kind !== "loading" && (
          <form onSubmit={verify} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="code">6-digit code</Label>
              <Input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus />
            </div>
            <Button type="submit" className="w-full" size="lg" disabled={busy || code.length !== 6}>
              {busy && <Loader2 className="animate-spin" />} Verify
            </Button>
          </form>
        )}
        {error && <Alert variant="destructive">{error}</Alert>}
        <form action="/auth/signout" method="post"><Button variant="ghost" className="w-full" type="submit">Sign out</Button></form>
      </CardContent>
    </Card>
  );
}
