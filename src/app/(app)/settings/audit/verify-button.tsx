"use client";
// Language: TypeScript (React) — "Verify integrity" button for the audit trail. Shows whether the
// tamper-evident hash chain is intact and how many entries were checked.
import { useState, useTransition } from "react";
import { Loader2, ShieldCheck, ShieldX } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/lib/actions";
import { verifyAuditChain, type ChainResult } from "./actions";

export function VerifyIntegrityButton() {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ActionState<ChainResult> | null>(null);
  return (
    <div className="space-y-3">
      <Button variant="outline" disabled={pending} onClick={() => start(async () => setResult(await verifyAuditChain()))}>
        {pending ? <Loader2 className="animate-spin" /> : <ShieldCheck />} Verify integrity
      </Button>
      {/* aria-live announces the result to screen-reader users when it arrives */}
      <div aria-live="polite">
        {result && !result.ok && <Alert variant="destructive">{result.error}</Alert>}
        {result?.ok && result.data && (result.data.intact ? (
          <Alert variant="success" className="flex items-start gap-2">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>The audit trail is intact. All {result.data.entries.toLocaleString("en-GB")} entries match their recorded hashes.</span>
          </Alert>
        ) : (
          <Alert variant="destructive" className="flex items-start gap-2">
            <ShieldX className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>
              The audit trail is <strong>broken</strong> at entry #{result.data.first_broken_id} (of {result.data.entries.toLocaleString("en-GB")}).
              An entry has been altered or removed outside the application. Contact Sanqo support straight away.
            </span>
          </Alert>
        ))}
      </div>
    </div>
  );
}
