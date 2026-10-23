"use client";
// Language: TypeScript (React) — invitation UI: the invite dialog, the one-time link display
// with a copy button, and per-invitation Resend / Revoke controls.
import { useActionState, useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Check, Copy, Loader2, MailPlus, RefreshCw, UserPlus, XCircle } from "lucide-react";
import { Alert, Badge } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { inviteMember, resendInvitation, revokeInvitation, type InviteResult } from "./actions";

export interface RolePick { code: string; name: string; description: string | null; is_privileged: boolean; grantable: boolean }
type Opt = { id: string; name: string };

/** Shows an invitation link once, with a copy button. The link is a secret: it is not stored. */
export function InviteLink({ result }: { result: InviteResult }) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(result.link);
      setCopied(true);
      toast.success("Link copied");
    } catch {
      // Clipboard can be blocked (e.g. insecure context): select the text so the user can copy it.
      (document.getElementById(id) as HTMLInputElement | null)?.select();
      toast.error("Copy failed — the link is selected, press Ctrl+C / ⌘C to copy it.");
    }
  }
  return (
    <div className="space-y-3">
      <Alert variant={result.emailQueued ? "success" : "warning"}>
        {result.emailQueued
          ? <>An invitation email to <strong>{result.email}</strong> has been queued. You can also share this link directly.</>
          : <>The invitation for <strong>{result.email}</strong> was created, but the email could not be queued. Copy the link and send it yourself.</>}
      </Alert>
      <div className="space-y-1.5">
        <Label htmlFor={id}>Invitation link (valid for 7 days, single use)</Label>
        <div className="flex gap-2">
          <Input id={id} readOnly value={result.link} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
          <Button type="button" variant="outline" onClick={copy} aria-label="Copy invitation link">
            {copied ? <Check /> : <Copy />} <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">For security this link is shown only once. If you lose it, use Resend to create a new one (the old link then stops working).</p>
      </div>
    </div>
  );
}

function InviteForm({ roles, departments, people, onDone, onAgain }: {
  roles: RolePick[]; departments: Opt[]; people: Opt[]; onDone: () => void; onAgain: () => void;
}) {
  const [state, action] = useActionState(inviteMember, { ok: false } as ActionState<InviteResult>);
  useEffect(() => { if (state.ok && state.message) toast.success(state.message); }, [state]);

  // After success, swap the form for the one-time link.
  if (state.ok && state.data) {
    return (
      <div className="space-y-4">
        <InviteLink result={state.data} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onAgain}><UserPlus /> Invite someone else</Button>
          <Button type="button" onClick={onDone}>Done</Button>
        </div>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="inv-email">Work email</Label>
        <Input id="inv-email" name="email" type="email" required maxLength={254} autoComplete="off" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="inv-name">Name (optional)</Label>
        <Input id="inv-name" name="full_name" maxLength={160} autoComplete="off" />
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">Roles</legend>
        {roles.map((r) => (
          <label key={r.code} className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="role_codes" value={r.code} defaultChecked={r.code === "employee"} disabled={!r.grantable}
              className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
            <span className={r.grantable ? "" : "text-muted-foreground"}>
              <span className="font-medium">{r.name}</span>
              {r.is_privileged && <Badge variant="warning" className="ml-2">Needs two-step verification</Badge>}
              {r.description && <span className="block text-xs text-muted-foreground">{r.description}</span>}
              {!r.grantable && <span className="block text-xs">Only a Company Admin can grant this role.</span>}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="inv-dept">Department (optional)</Label>
          <NativeSelect id="inv-dept" name="department_id" defaultValue="">
            <option value="">None</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="inv-manager">Manager (optional)</Label>
          <NativeSelect id="inv-manager" name="manager_user_id" defaultValue="">
            <option value="">None</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </NativeSelect>
        </div>
      </div>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <div className="flex justify-end gap-2">
        <DialogClose asChild><Button type="button" variant="ghost">Cancel</Button></DialogClose>
        <SubmitButton pendingText="Sending…"><MailPlus /> Send invitation</SubmitButton>
      </div>
    </form>
  );
}

export function InviteDialog({ roles, departments, people, disabled, disabledReason }: {
  roles: RolePick[]; departments: Opt[]; people: Opt[]; disabled: boolean; disabledReason?: string;
}) {
  const [open, setOpen] = useState(false);
  // Changing the key remounts the form, clearing the previous result (the link is shown once).
  const [formKey, setFormKey] = useState(0);
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setFormKey((k) => k + 1); }}>
      <DialogTrigger asChild>
        <Button disabled={disabled} title={disabled ? disabledReason : undefined}><UserPlus /> Invite people</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite someone</DialogTitle>
          <DialogDescription>They receive an email with a link to join. Invitations expire after 7 days.</DialogDescription>
        </DialogHeader>
        <InviteForm key={formKey} roles={roles} departments={departments} people={people}
          onDone={() => { setOpen(false); setFormKey((k) => k + 1); }} onAgain={() => setFormKey((k) => k + 1)} />
      </DialogContent>
    </Dialog>
  );
}

export function InvitationActions({ id, email, disabled }: { id: string; email: string; disabled: boolean }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<InviteResult | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resend = () => start(async () => {
    setError(null);
    const r = await resendInvitation(id);
    if (!r.ok || !r.data) { setError(r.error ?? "Could not resend the invitation"); toast.error(r.error ?? "Could not resend the invitation"); return; }
    setResult(r.data);
  });
  const revoke = () => start(async () => {
    setError(null);
    const r = await revokeInvitation(id);
    if (!r.ok) { setError(r.error ?? "Could not revoke the invitation"); return; }
    toast.success(r.message ?? "Invitation revoked");
    setConfirmRevoke(false);
  });

  return (
    <div className="flex flex-wrap justify-end gap-1">
      <Button size="sm" variant="outline" disabled={disabled || pending} onClick={resend} aria-label={`Resend invitation to ${email}`}>
        {pending && !confirmRevoke ? <Loader2 className="animate-spin" /> : <RefreshCw />} Resend
      </Button>
      <Button size="sm" variant="ghost" className="text-destructive" disabled={disabled || pending}
        onClick={() => { setError(null); setConfirmRevoke(true); }} aria-label={`Revoke invitation to ${email}`}>
        <XCircle /> Revoke
      </Button>

      {/* One-time link after resending */}
      <Dialog open={result !== null} onOpenChange={(o) => { if (!o) setResult(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New invitation link</DialogTitle>
            <DialogDescription>The previous link for {email} no longer works.</DialogDescription>
          </DialogHeader>
          {result && <InviteLink result={result} />}
          <div className="flex justify-end"><DialogClose asChild><Button>Done</Button></DialogClose></div>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmRevoke} onOpenChange={setConfirmRevoke}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke invitation?</DialogTitle>
            <DialogDescription>The link sent to {email} will stop working. You can invite them again later.</DialogDescription>
          </DialogHeader>
          {error && <Alert variant="destructive">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button variant="ghost">Keep it</Button></DialogClose>
            <Button variant="destructive" onClick={revoke} disabled={pending}>{pending && <Loader2 className="animate-spin" />} Revoke invitation</Button>
          </div>
        </DialogContent>
      </Dialog>
      {error && !confirmRevoke && <p role="alert" className="w-full text-right text-xs text-destructive">{error}</p>}
    </div>
  );
}
