"use client";
// Language: TypeScript (React) — profile forms
import { useActionState, useEffect, useTransition } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/card";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { createDelegation, leaveOrganisation, revokeDelegation, updateName, updatePreferences } from "./actions";

function useToast(state: ActionState) {
  useEffect(() => { if (state.ok && state.message) toast.success(state.message); }, [state]);
}

export function NameForm({ fullName }: { fullName: string }) {
  const [state, action] = useActionState(updateName, { ok: false } as ActionState);
  useToast(state);
  return (
    <form action={action} className="flex flex-col gap-2 sm:flex-row sm:items-end">
      <div className="flex-1 space-y-1.5"><Label htmlFor="full_name">Your name</Label><Input id="full_name" name="full_name" defaultValue={fullName} required maxLength={160} /></div>
      <SubmitButton variant="outline">Save</SubmitButton>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
    </form>
  );
}

const TYPES: Array<[string, string]> = [["approval.requested", "Approval requests"], ["expense.comment", "Comments on expenses"], ["budget.threshold", "Budget alerts"]];

export function PreferencesForm({ emailEnabled, muted }: { emailEnabled: boolean; muted: string[] }) {
  const [state, action] = useActionState(updatePreferences, { ok: false } as ActionState);
  useToast(state);
  return (
    <form action={action} className="space-y-3 text-sm">
      <label className="flex items-center gap-2"><input type="checkbox" name="email_enabled" defaultChecked={emailEnabled} className="h-4 w-4 accent-[var(--primary)]" /> Send me emails</label>
      <fieldset className="space-y-2"><legend className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Don&apos;t email me about</legend>
        {TYPES.map(([t, l]) => <label key={t} className="flex items-center gap-2"><input type="checkbox" name={`mute:${t}`} defaultChecked={muted.includes(t)} className="h-4 w-4 accent-[var(--primary)]" /> {l}</label>)}
      </fieldset>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <SubmitButton size="sm" variant="outline">Save preferences</SubmitButton>
    </form>
  );
}

export function DelegationForm({ approvers }: { approvers: Array<{ id: string; name: string }> }) {
  const [state, action] = useActionState(createDelegation, { ok: false } as ActionState);
  useToast(state);
  if (!approvers.length) return <p className="text-sm text-muted-foreground">There is no other approver to delegate to yet.</p>;
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="delegate">Delegate to</Label>
        <NativeSelect id="delegate" name="delegate" required><option value="">Choose…</option>{approvers.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</NativeSelect></div>
      <div className="space-y-1.5"><Label htmlFor="starts_at">From</Label><Input id="starts_at" name="starts_at" type="date" required /></div>
      <div className="space-y-1.5"><Label htmlFor="ends_at">Until (inclusive)</Label><Input id="ends_at" name="ends_at" type="date" required /></div>
      <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="reason">Reason (optional)</Label><Input id="reason" name="reason" maxLength={500} placeholder="e.g. Annual leave" /></div>
      {state.error && <Alert variant="destructive" className="sm:col-span-2">{state.error}</Alert>}
      <div className="sm:col-span-2"><SubmitButton>Create delegation</SubmitButton></div>
    </form>
  );
}

export function DelegationList({ items }: { items: Array<{ id: string; from: string; to: string; label: string; reason: string | null; canRevoke: boolean }> }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  if (!items.length) return <p className="text-sm text-muted-foreground">No active delegations.</p>;
  return (
    <ul className="space-y-2">
      {items.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-cream p-3 text-sm">
          <span><strong>{d.from}</strong> → <strong>{d.to}</strong> · {d.label}{d.reason ? ` · ${d.reason}` : ""}</span>
          {d.canRevoke && <Button size="sm" variant="ghost" disabled={pending} onClick={() => start(async () => { const r = await revokeDelegation(d.id); if (!r.ok) toast.error(r.error ?? "Failed"); else { toast.success("Delegation ended"); router.refresh(); } })}>End now</Button>}
        </li>
      ))}
    </ul>
  );
}

export function LeaveButton({ orgName }: { orgName: string }) {
  const [pending, start] = useTransition();
  return (
    <Button variant="ghost" size="sm" className="text-destructive" disabled={pending}
      onClick={() => { if (confirm(`Leave ${orgName}? You will lose access. Your submitted expenses stay with the company.`)) start(async () => { const r = await leaveOrganisation(); if (r && !r.ok) toast.error(r.error ?? "Failed"); }); }}>
      Leave {orgName}
    </Button>
  );
}
