"use client";
// Language: TypeScript (React) — forms on the platform Admins & settings page: grant platform
// access by email, and edit platform-wide settings. Both require a reason (audited).
import { useActionState } from "react";
import { toast } from "sonner";
import { Alert } from "@/components/ui/card";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { setPlatformAdmin, updatePlatformSettings } from "../actions";

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/** useActionState wrapper that toasts on success. React resets uncontrolled form fields after a successful action. */
function useToastAction(action: ServerAction) {
  return useActionState<ActionState, FormData>(async (prev, fd) => {
    const r = await action(prev, fd);
    if (r.ok) toast.success(r.message ?? "Saved");
    return r;
  }, { ok: false });
}

export function GrantAdminForm() {
  const [state, formAction] = useToastAction(setPlatformAdmin);
  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="active" value="true" />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="admin-email">Email address</Label>
          <Input id="admin-email" name="email" type="email" required autoComplete="off" maxLength={254} aria-describedby="admin-email-hint" />
          <p id="admin-email-hint" className="text-xs text-muted-foreground">They must already have a Sanqo account. They will need two-step verification to use the console.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="admin-reason">Reason <span aria-hidden className="text-destructive">*</span></Label>
          <Textarea id="admin-reason" name="reason" required minLength={5} maxLength={500} className="min-h-[72px]" placeholder="e.g. Joined the support team" />
        </div>
      </div>
      {!state.ok && state.error && <Alert variant="destructive">{state.error}</Alert>}
      <SubmitButton pendingText="Granting…">Grant platform access</SubmitButton>
    </form>
  );
}

export interface PlatformSettingsValues {
  trial_days: number;
  trial_plan_code: string;
  past_due_grace_days: number;
  signups_enabled: boolean;
}

export function PlatformSettingsForm({ values, plans }: { values: PlatformSettingsValues; plans: Array<{ code: string; name: string; is_active: boolean }> }) {
  const [state, formAction] = useToastAction(updatePlatformSettings);
  // Keep the current trial plan selectable even if it no longer exists, so the form shows the truth.
  const hasCurrent = plans.some((p) => p.code === values.trial_plan_code);
  return (
    // key: remount with fresh defaults after a save so the reset shows the saved values.
    <form action={formAction} className="space-y-4" key={JSON.stringify(values)}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="trial_days">Trial length (days)</Label>
          <Input id="trial_days" name="trial_days" type="number" min={0} max={90} step={1} required defaultValue={values.trial_days} aria-describedby="trial-days-hint" />
          <p id="trial-days-hint" className="text-xs text-muted-foreground">For new companies only (0–90). Existing trials are not changed.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="trial_plan_code">Plan during the trial</Label>
          <NativeSelect id="trial_plan_code" name="trial_plan_code" defaultValue={values.trial_plan_code} required>
            {!hasCurrent && <option value={values.trial_plan_code}>{values.trial_plan_code} (missing)</option>}
            {plans.map((p) => <option key={p.code} value={p.code}>{p.name} ({p.code}){p.is_active ? "" : " — inactive"}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="past_due_grace_days">Grace period after a failed payment (days)</Label>
          <Input id="past_due_grace_days" name="past_due_grace_days" type="number" min={0} max={60} step={1} required defaultValue={values.past_due_grace_days}
            aria-describedby="grace-hint" />
          <p id="grace-hint" className="text-xs text-muted-foreground">0–60. After this, a past-due company becomes read-only. Applies to every company immediately.</p>
        </div>
        <div className="space-y-3">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="signups_enabled" defaultChecked={values.signups_enabled} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
            <span><span className="font-medium">Allow new companies to sign up</span>
              <span className="block text-xs text-muted-foreground">Invitations to existing companies keep working when this is off.</span></span>
          </label>
          <p className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked disabled readOnly aria-describedby="mfa-hint" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" aria-label="Two-step verification required for platform administrators" />
            <span><span className="font-medium">Two-step verification for platform administrators</span>
              <span id="mfa-hint" className="block text-xs text-muted-foreground">Permanently on — it cannot be switched off.</span></span>
          </p>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="settings-reason">Reason <span aria-hidden className="text-destructive">*</span></Label>
        <Textarea id="settings-reason" name="reason" required minLength={5} maxLength={500} className="min-h-[64px]" placeholder="e.g. Trial length agreed with Sales" />
      </div>
      {!state.ok && state.error && <Alert variant="destructive">{state.error}</Alert>}
      <SubmitButton pendingText="Saving…">Save settings</SubmitButton>
    </form>
  );
}
