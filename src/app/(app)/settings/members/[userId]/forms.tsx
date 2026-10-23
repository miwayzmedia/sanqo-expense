"use client";
// Language: TypeScript (React) — forms on the member detail page: details, roles and status.
// Each submits to a Server Action; the database re-checks rank, privileged-role and MFA rules.
import { useActionState, useEffect } from "react";
import { toast } from "sonner";
import { Alert, Badge } from "@/components/ui/card";
import { Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { setMemberRoles, setMemberStatus, updateMemberDetails } from "../actions";

type Opt = { id: string; name: string };

function useResult(state: ActionState) {
  useEffect(() => { if (state.ok && state.message) toast.success(state.message); }, [state]);
}

export interface DetailValues {
  job_title: string;
  department_id: string;
  manager_user_id: string;
  cost_centre_id: string;
  employee_number: string;
}

export function DetailsForm({ userId, values, departments, managers, costCentres, disabled }: {
  userId: string; values: DetailValues; departments: Opt[]; managers: Opt[]; costCentres: Opt[]; disabled: boolean;
}) {
  const [state, action] = useActionState(updateMemberDetails, { ok: false } as ActionState);
  useResult(state);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="user_id" value={userId} />
      {/* Original values let the server send only the fields that changed (update_member only touches keys present). */}
      {Object.entries(values).map(([k, v]) => <input key={k} type="hidden" name={`orig_${k}`} value={v} />)}
      <fieldset disabled={disabled} className="grid gap-4 sm:grid-cols-2">
        <legend className="sr-only">Job details</legend>
        <div className="space-y-1.5">
          <Label htmlFor="job_title">Job title</Label>
          <Input id="job_title" name="job_title" defaultValue={values.job_title} maxLength={120} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="employee_number">Employee number</Label>
          <Input id="employee_number" name="employee_number" defaultValue={values.employee_number} maxLength={40} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="department_id">Department</Label>
          <NativeSelect id="department_id" name="department_id" defaultValue={values.department_id}>
            <option value="">None</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="manager_user_id">Manager</Label>
          <NativeSelect id="manager_user_id" name="manager_user_id" defaultValue={values.manager_user_id} aria-describedby="manager-hint">
            <option value="">No manager</option>
            {managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </NativeSelect>
          <p id="manager-hint" className="text-xs text-muted-foreground">Their manager approves their expenses under the standard workflow.</p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="cost_centre_id">Default cost centre</Label>
          <NativeSelect id="cost_centre_id" name="cost_centre_id" defaultValue={values.cost_centre_id}>
            <option value="">None</option>
            {costCentres.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </NativeSelect>
        </div>
      </fieldset>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <SubmitButton disabled={disabled} variant="outline" pendingText="Saving…">Save details</SubmitButton>
    </form>
  );
}

export interface RoleChoice { code: string; name: string; description: string | null; is_privileged: boolean; grantable: boolean; held: boolean }

export function RolesForm({ userId, roles, disabled }: { userId: string; roles: RoleChoice[]; disabled: boolean }) {
  const [state, action] = useActionState(setMemberRoles, { ok: false } as ActionState);
  useResult(state);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="user_id" value={userId} />
      <fieldset disabled={disabled} className="space-y-3">
        <legend className="sr-only">Roles</legend>
        {roles.map((r) => (
          <label key={r.code} className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="role_codes" value={r.code} defaultChecked={r.held} disabled={!r.grantable}
              className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
            {/* A disabled checkbox is not submitted: keep roles this admin cannot change. */}
            {!r.grantable && r.held && <input type="hidden" name="role_codes" value={r.code} />}
            <span className={r.grantable ? "" : "text-muted-foreground"}>
              <span className="font-medium">{r.name}</span>
              {r.is_privileged && <Badge variant="warning" className="ml-2">Needs two-step verification</Badge>}
              {r.description && <span className="block text-xs text-muted-foreground">{r.description}</span>}
              {!r.grantable && <span className="block text-xs">Only a Company Admin can grant or remove this role.</span>}
            </span>
          </label>
        ))}
      </fieldset>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <SubmitButton disabled={disabled} variant="outline" pendingText="Saving…">Save roles</SubmitButton>
    </form>
  );
}

const STATUS_HELP: Record<"active" | "suspended" | "deactivated", { label: string; help: string }> = {
  active: { label: "Reactivate", help: "Restores access with their previous roles. Uses a seat on your plan." },
  suspended: { label: "Suspend", help: "Temporarily blocks access to this company. Their expenses and history are kept, and approval delegations to or from them end." },
  deactivated: { label: "Deactivate", help: "Removes them from the company and frees their seat. Their expenses and history are kept. You can reactivate them later." },
};

export function StatusForm({ userId, current, disabled }: { userId: string; current: string; disabled: boolean }) {
  const [state, action] = useActionState(setMemberStatus, { ok: false } as ActionState);
  useResult(state);
  const choices = (Object.keys(STATUS_HELP) as Array<keyof typeof STATUS_HELP>).filter((s) => s !== current);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="user_id" value={userId} />
      <fieldset disabled={disabled} className="space-y-4">
        <legend className="sr-only">Change access</legend>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium">New status</legend>
          {choices.map((s, i) => (
            <label key={s} className="flex items-start gap-2 text-sm">
              <input type="radio" name="status" value={s} defaultChecked={i === 0} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" required />
              <span><span className="font-medium">{STATUS_HELP[s].label}</span>
                <span className="block text-xs text-muted-foreground">{STATUS_HELP[s].help}</span></span>
            </label>
          ))}
        </fieldset>
        <div className="space-y-1.5">
          <Label htmlFor="status-reason">Reason (recorded in the audit trail)</Label>
          <Textarea id="status-reason" name="reason" required minLength={3} maxLength={500} placeholder="e.g. Left the company on 31/10" />
        </div>
      </fieldset>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <SubmitButton disabled={disabled} variant="destructive" pendingText="Saving…">Change status</SubmitButton>
    </form>
  );
}
