"use client";
// Language: TypeScript (React) — buttons that start Stripe Checkout or open the Stripe Customer
// Portal. They call our own route handlers (/api/billing/checkout and /api/billing/portal), which
// re-check the billing permission server-side and return { url } or { error }. We only redirect
// to the URL the server returns; nothing here marks a subscription as paid — the webhook does.
import { useState } from "react";
import { toast } from "sonner";
import { ExternalLink, Loader2 } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";

type Kind = "checkout" | "portal";

const ENDPOINT: Record<Kind, string> = { checkout: "/api/billing/checkout", portal: "/api/billing/portal" };

/** Accept only absolute http(s) URLs from the server before navigating. */
function safeUrl(u: unknown): string | null {
  if (typeof u !== "string") return null;
  try {
    const parsed = new URL(u);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function BillingButton({ kind, planCode, label, disabled = false, variant = "default", describedBy, className }: {
  kind: Kind;
  planCode?: string;
  label: string;
  disabled?: boolean;
  variant?: ButtonProps["variant"];
  describedBy?: string;
  className?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(ENDPOINT[kind], {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: kind === "checkout" ? JSON.stringify({ plan_code: planCode }) : JSON.stringify({}),
      });
      const body = (await res.json().catch(() => null)) as { url?: unknown; error?: unknown } | null;
      const url = res.ok ? safeUrl(body?.url) : null;
      if (url) {
        // Keep the button busy while the browser leaves for Stripe.
        window.location.assign(url);
        return;
      }
      const msg = typeof body?.error === "string" && body.error
        ? body.error
        : kind === "checkout" ? "We could not start checkout. Please try again." : "We could not open the billing portal. Please try again.";
      setError(msg);
      toast.error(msg);
    } catch {
      const msg = "Network error — check your connection and try again.";
      setError(msg);
      toast.error(msg);
    }
    setPending(false);
  };

  const errorId = `${kind}-${planCode ?? "portal"}-error`;
  return (
    <div className={className}>
      <Button type="button" variant={variant} onClick={go} disabled={disabled || pending} aria-busy={pending}
        aria-describedby={[describedBy, error ? errorId : null].filter(Boolean).join(" ") || undefined} className="w-full sm:w-auto">
        {pending ? <Loader2 className="animate-spin" aria-hidden /> : kind === "portal" ? <ExternalLink aria-hidden /> : null}
        {pending ? (kind === "checkout" ? "Opening checkout…" : "Opening portal…") : label}
      </Button>
      {error && <p id={errorId} role="alert" className="mt-1.5 text-sm text-destructive">{error}</p>}
    </div>
  );
}
