"use client";
// Language: TypeScript (React) — create/edit dialog for a custom role (permission checkboxes
// grouped by area) and the delete confirmation. Permissions the admin does not hold are shown
// but cannot be ticked, matching the database rule that prevents privilege escalation.
import { useActionState, useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Alert, Badge } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { deleteCustomRole, saveCustomRole } from "./actions";

export interface PermissionGroup {
  label: string;
  items: Array<{ code: string; description: string; module: string | null; held: boolean }>;
}

export interface EditableRole { id: string; code: string; name: string; description: string | null; permissions: string[] }

function RoleForm({ role, groups, onSaved }: { role: EditableRole | null; groups: PermissionGroup[]; onSaved: () => void }) {
  // Wrap the Server Action so a successful save closes the dialog straight from the action.
  const [state, action] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await saveCustomRole(prev, fd);
    if (r.ok) {
      toast.success(r.message ?? "Role saved");
      onSaved();
    }
    return r;
  }, { ok: false } as ActionState);
  const has = new Set(role?.permissions ?? []);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="id" value={role?.id ?? ""} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="role-name">Role name</Label>
          <Input id="role-name" name="name" defaultValue={role?.name ?? ""} required maxLength={80} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="role-code">Code</Label>
          {/* The code is fixed after creation; it is still sent because the database validates it. */}
          <Input id="role-code" name="code" defaultValue={role?.code ?? ""} required pattern="[a-z_]{2,64}" maxLength={64}
            readOnly={Boolean(role)} aria-describedby="role-code-hint" className={role ? "bg-muted" : undefined} />
          <p id="role-code-hint" className="text-xs text-muted-foreground">
            {role ? "The code cannot be changed." : "Lowercase letters and underscores, e.g. site_manager. Cannot be changed later."}
          </p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="role-desc">Description (optional)</Label>
          <Textarea id="role-desc" name="description" defaultValue={role?.description ?? ""} maxLength={500} className="min-h-[60px]" />
        </div>
      </div>
      <div className="space-y-4">
        <p className="text-sm font-medium">Permissions</p>
        <p className="text-xs text-muted-foreground">
          You can only grant permissions you hold yourself. A role with administrative permissions becomes privileged and
          needs two-step verification.
        </p>
        {groups.map((g) => (
          <fieldset key={g.label} className="space-y-2 rounded-lg border p-3">
            <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</legend>
            {g.items.map((p) => (
              <label key={p.code} className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="permissions" value={p.code} defaultChecked={has.has(p.code) && p.held} disabled={!p.held}
                  className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
                <span className={p.held ? "" : "text-muted-foreground"}>
                  {p.description}
                  <span className="ml-1 font-mono text-xs text-muted-foreground">{p.code}</span>
                  {p.module && <Badge variant="secondary" className="ml-2">{p.module}</Badge>}
                  {!p.held && <span className="block text-xs">You do not hold this permission{has.has(p.code) ? " — it will be removed when you save" : ""}.</span>}
                </span>
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      <div className="flex justify-end gap-2">
        <DialogClose asChild><Button type="button" variant="ghost">Cancel</Button></DialogClose>
        <SubmitButton pendingText="Saving…">{role ? "Save role" : "Create role"}</SubmitButton>
      </div>
    </form>
  );
}

export function RoleEditorDialog({ role, groups }: { role: EditableRole | null; groups: PermissionGroup[] }) {
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setFormKey((k) => k + 1); }}>
      <DialogTrigger asChild>
        {role
          ? <Button size="sm" variant="outline" aria-label={`Edit ${role.name}`}><Pencil /> Edit</Button>
          : <Button><Plus /> New custom role</Button>}
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{role ? `Edit ${role.name}` : "New custom role"}</DialogTitle>
          <DialogDescription>Changes apply immediately to everyone who holds this role.</DialogDescription>
        </DialogHeader>
        <RoleForm key={formKey} role={role} groups={groups} onSaved={() => { setOpen(false); setFormKey((k) => k + 1); }} />
      </DialogContent>
    </Dialog>
  );
}

export function DeleteRoleButton({ id, name, holders }: { id: string; name: string; holders: number | null }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const remove = () => start(async () => {
    setError(null);
    const r = await deleteCustomRole(id);
    if (!r.ok) { setError(r.error ?? "Could not delete the role"); return; }
    toast.success(r.message ?? "Role deleted");
    setOpen(false);
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); setError(null); }}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost" className="text-destructive" aria-label={`Delete ${name}`}><Trash2 /> Delete</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {name}?</DialogTitle>
          <DialogDescription>
            {holders
              ? `${holders} ${holders === 1 ? "person holds" : "people hold"} this role. Remove it from them under People before deleting it.`
              : "The role must not be assigned to anyone. This cannot be undone."}
          </DialogDescription>
        </DialogHeader>
        {error && <Alert variant="destructive">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button variant="destructive" onClick={remove} disabled={pending}>{pending && <Loader2 className="animate-spin" />} Delete role</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
