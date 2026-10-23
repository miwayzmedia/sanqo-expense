"use client";
// Language: TypeScript (React) — the three structure panels (departments, cost centres, projects).
// Each panel lists every record with inline editing and activate/deactivate, plus an "Add" form.
// Forms post to Server Actions; the database re-checks permissions and the writable state.
import { useActionState, useState, useTransition } from "react";
import { toast } from "sonner";
import { Building2, FolderKanban, Landmark, Loader2, Pencil, Plus } from "lucide-react";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { formatDate } from "@/lib/dates";
import { saveCostCentre, saveDepartment, saveProject, setStructureActive } from "./actions";

export interface Department { id: string; name: string; is_active: boolean }
export interface CostCentre { id: string; code: string; name: string; owner_user_id: string | null; is_active: boolean }
export interface Project {
  id: string; code: string; name: string; client_name: string | null; cost_centre_id: string | null;
  is_billable: boolean; is_active: boolean; starts_on: string | null; ends_on: string | null;
}
export interface Person { id: string; name: string; active: boolean }

type SaveAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/** Wraps a Server Action so a successful save shows a toast and closes the form. */
function useSave(save: SaveAction, onDone: () => void) {
  return useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await save(prev, fd);
    if (r.ok) {
      toast.success(r.message ?? "Saved");
      onDone();
    }
    return r;
  }, { ok: false } as ActionState);
}

/** Activate/deactivate button; the server re-reads the record and flips only its status. */
function ActiveToggle({ kind, id, label, active, disabled }: {
  kind: "department" | "cost_centre" | "project"; id: string; label: string; active: boolean; disabled: boolean;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = () => start(async () => {
    setError(null);
    const r = await setStructureActive(kind, id, !active);
    if (!r.ok) { setError(r.error ?? "Could not change the status"); return; }
    toast.success(r.message ?? "Saved");
  });
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button type="button" size="sm" variant="ghost" onClick={run} disabled={disabled || pending}
        aria-label={`${active ? "Deactivate" : "Activate"} ${label}`}>
        {pending && <Loader2 className="animate-spin" />}{active ? "Deactivate" : "Activate"}
      </Button>
      {error && <span role="alert" className="max-w-[14rem] text-right text-xs text-destructive">{error}</span>}
    </span>
  );
}

function StatusBadge({ active }: { active: boolean }) {
  return active ? null : <Badge variant="secondary">Inactive</Badge>;
}

function FormActions({ onCancel, label }: { onCancel: () => void; label: string }) {
  return (
    <div className="flex justify-end gap-2 sm:col-span-full">
      <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      <SubmitButton pendingText="Saving…">{label}</SubmitButton>
    </div>
  );
}

// =============================================================================================
// Departments
// =============================================================================================
function DepartmentForm({ dept, onDone }: { dept: Department | null; onDone: () => void }) {
  const [state, action] = useSave(saveDepartment, onDone);
  const p = dept ? `dept-${dept.id}` : "dept-new";
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
      <input type="hidden" name="id" value={dept?.id ?? ""} />
      {dept?.is_active && <input type="hidden" name="is_active" value="on" />}
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-name`}>Department name</Label>
        <Input id={`${p}-name`} name="name" defaultValue={dept?.name ?? ""} required maxLength={120} autoFocus />
      </div>
      <FormActions onCancel={onDone} label={dept ? "Save" : "Add department"} />
      {state.error && <Alert variant="destructive" className="sm:col-span-full">{state.error}</Alert>}
    </form>
  );
}

export function DepartmentsPanel({ departments, readOnly }: { departments: Department[]; readOnly: boolean }) {
  const [editing, setEditing] = useState<string | null>(null); // record id, "new" or null
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start gap-3">
        <div className="mr-auto min-w-0">
          <CardTitle>Departments</CardTitle>
          <CardDescription>Teams people belong to (set under People). Used for reports, budgets and approval routing.</CardDescription>
        </div>
        {!readOnly && editing !== "new" && <Button size="sm" onClick={() => setEditing("new")}><Plus /> Add department</Button>}
      </CardHeader>
      <CardContent className="space-y-3">
        {editing === "new" && <div className="rounded-lg border bg-cream p-3"><DepartmentForm dept={null} onDone={() => setEditing(null)} /></div>}
        {departments.length === 0 ? (
          editing !== "new" && (
            <EmptyState icon={Building2} title="No departments yet">
              {readOnly ? "Departments will appear here once they are added." : "Add departments such as Sales or Operations to code spending by team."}
            </EmptyState>
          )
        ) : (
          <ul className="divide-y rounded-lg border">
            {departments.map((d) => (
              <li key={d.id} className="p-3">
                {editing === d.id ? <DepartmentForm dept={d} onDone={() => setEditing(null)} /> : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={d.is_active ? "mr-auto font-medium" : "mr-auto font-medium text-muted-foreground"}>{d.name}</span>
                    <StatusBadge active={d.is_active} />
                    {!readOnly && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => setEditing(d.id)} aria-label={`Edit ${d.name}`}><Pencil /> Edit</Button>
                        <ActiveToggle kind="department" id={d.id} label={d.name} active={d.is_active} disabled={readOnly} />
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// =============================================================================================
// Cost centres
// =============================================================================================
function CostCentreForm({ cc, people, onDone }: { cc: CostCentre | null; people: Person[]; onDone: () => void }) {
  const [state, action] = useSave(saveCostCentre, onDone);
  const p = cc ? `cc-${cc.id}` : "cc-new";
  // Only active members can become owners; keep the current owner listed even if they have left.
  const options = people.filter((x) => x.active || x.id === cc?.owner_user_id);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[8rem_1fr_1fr]">
      <input type="hidden" name="id" value={cc?.id ?? ""} />
      {cc?.is_active && <input type="hidden" name="is_active" value="on" />}
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-code`}>Code</Label>
        <Input id={`${p}-code`} name="code" defaultValue={cc?.code ?? ""} required maxLength={30} pattern="[A-Za-z0-9._\-]{1,30}"
          aria-describedby={`${p}-code-hint`} autoFocus />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-name`}>Name</Label>
        <Input id={`${p}-name`} name="name" defaultValue={cc?.name ?? ""} required maxLength={120} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-owner`}>Owner (optional)</Label>
        <NativeSelect id={`${p}-owner`} name="owner_user_id" defaultValue={cc?.owner_user_id ?? ""} aria-describedby={`${p}-owner-hint`}>
          <option value="">No owner</option>
          {options.map((x) => <option key={x.id} value={x.id}>{x.name}{x.active ? "" : " (no longer active)"}</option>)}
        </NativeSelect>
      </div>
      <p id={`${p}-code-hint`} className="text-xs text-muted-foreground sm:col-span-full">
        Code: letters, numbers, dots, hyphens or underscores (e.g. CC-100), usually matching your accounting system.
      </p>
      <p id={`${p}-owner-hint`} className="text-xs text-muted-foreground sm:col-span-full">
        The owner receives budget alerts for this cost centre and approves expenses at any &ldquo;Cost centre owner&rdquo; step in an
        approval workflow.
      </p>
      <FormActions onCancel={onDone} label={cc ? "Save" : "Add cost centre"} />
      {state.error && <Alert variant="destructive" className="sm:col-span-full">{state.error}</Alert>}
    </form>
  );
}

export function CostCentresPanel({ costCentres, people, readOnly }: { costCentres: CostCentre[]; people: Person[]; readOnly: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const names = new Map(people.map((p) => [p.id, p]));
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start gap-3">
        <div className="mr-auto min-w-0">
          <CardTitle>Cost centres</CardTitle>
          <CardDescription>Accounting codes that spending is charged to. Each can have an owner who receives budget alerts and can approve.</CardDescription>
        </div>
        {!readOnly && editing !== "new" && <Button size="sm" onClick={() => setEditing("new")}><Plus /> Add cost centre</Button>}
      </CardHeader>
      <CardContent className="space-y-3">
        {editing === "new" && <div className="rounded-lg border bg-cream p-3"><CostCentreForm cc={null} people={people} onDone={() => setEditing(null)} /></div>}
        {costCentres.length === 0 ? (
          editing !== "new" && (
            <EmptyState icon={Landmark} title="No cost centres yet">
              {readOnly ? "Cost centres will appear here once they are added." : "Add cost centres to charge spending to the right budget line."}
            </EmptyState>
          )
        ) : (
          <ul className="divide-y rounded-lg border">
            {costCentres.map((c) => {
              const owner = c.owner_user_id ? names.get(c.owner_user_id) : undefined;
              return (
                <li key={c.id} className="p-3">
                  {editing === c.id ? <CostCentreForm cc={c} people={people} onDone={() => setEditing(null)} /> : (
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="mr-auto min-w-0">
                        <p className={c.is_active ? "font-medium" : "font-medium text-muted-foreground"}>
                          <span className="font-mono text-sm">{c.code}</span> · {c.name}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Owner: {owner ? `${owner.name}${owner.active ? "" : " (no longer active — choose a new owner)"}` : "none"}
                        </p>
                      </div>
                      <StatusBadge active={c.is_active} />
                      {!readOnly && (
                        <>
                          <Button size="sm" variant="outline" onClick={() => setEditing(c.id)} aria-label={`Edit ${c.code}`}><Pencil /> Edit</Button>
                          <ActiveToggle kind="cost_centre" id={c.id} label={`${c.code} ${c.name}`} active={c.is_active} disabled={readOnly} />
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// =============================================================================================
// Projects
// =============================================================================================
function ProjectForm({ project, costCentres, onDone }: { project: Project | null; costCentres: CostCentre[]; onDone: () => void }) {
  const [state, action] = useSave(saveProject, onDone);
  const p = project ? `prj-${project.id}` : "prj-new";
  const ccOptions = costCentres.filter((c) => c.is_active || c.id === project?.cost_centre_id);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <input type="hidden" name="id" value={project?.id ?? ""} />
      {project?.is_active && <input type="hidden" name="is_active" value="on" />}
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-code`}>Code</Label>
        <Input id={`${p}-code`} name="code" defaultValue={project?.code ?? ""} required maxLength={30} pattern="[A-Za-z0-9._\-]{1,30}" autoFocus />
      </div>
      <div className="space-y-1.5 lg:col-span-2">
        <Label htmlFor={`${p}-name`}>Project name</Label>
        <Input id={`${p}-name`} name="name" defaultValue={project?.name ?? ""} required maxLength={160} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-client`}>Client (optional)</Label>
        <Input id={`${p}-client`} name="client_name" defaultValue={project?.client_name ?? ""} maxLength={160} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-cc`}>Cost centre (optional)</Label>
        <NativeSelect id={`${p}-cc`} name="cost_centre_id" defaultValue={project?.cost_centre_id ?? ""}>
          <option value="">None</option>
          {ccOptions.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}{c.is_active ? "" : " (inactive)"}</option>)}
        </NativeSelect>
      </div>
      <label className="flex items-center gap-2 self-end pb-2 text-sm">
        <input type="checkbox" name="is_billable" defaultChecked={project?.is_billable ?? false} className="h-4 w-4 accent-[var(--primary)]" />
        Billable to the client by default
      </label>
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-start`}>Starts on (optional)</Label>
        <Input id={`${p}-start`} name="starts_on" type="date" defaultValue={project?.starts_on ?? ""} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-end`}>Ends on (optional)</Label>
        <Input id={`${p}-end`} name="ends_on" type="date" defaultValue={project?.ends_on ?? ""} />
      </div>
      <FormActions onCancel={onDone} label={project ? "Save" : "Add project"} />
      {state.error && <Alert variant="destructive" className="sm:col-span-full">{state.error}</Alert>}
    </form>
  );
}

export function ProjectsPanel({ projects, costCentres, readOnly, moduleOff }: {
  projects: Project[]; costCentres: CostCentre[]; readOnly: boolean;
  /** Explanation shown when the projects module is off (null when on) */
  moduleOff: React.ReactNode;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const canEdit = !readOnly && !moduleOff;
  const ccNames = new Map(costCentres.map((c) => [c.id, `${c.code} · ${c.name}`]));
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start gap-3">
        <div className="mr-auto min-w-0">
          <CardTitle>Projects</CardTitle>
          <CardDescription>Tag expenses to client or internal projects, including spending you recharge to a client.</CardDescription>
        </div>
        {canEdit && editing !== "new" && <Button size="sm" onClick={() => setEditing("new")}><Plus /> Add project</Button>}
      </CardHeader>
      <CardContent className="space-y-3">
        {moduleOff}
        {canEdit && editing === "new" && (
          <div className="rounded-lg border bg-cream p-3"><ProjectForm project={null} costCentres={costCentres} onDone={() => setEditing(null)} /></div>
        )}
        {projects.length === 0 ? (
          editing !== "new" && (
            <EmptyState icon={FolderKanban} title="No projects yet">
              {canEdit ? "Add a project so people can tag expenses to it." : "No projects have been set up."}
            </EmptyState>
          )
        ) : (
          <ul className="divide-y rounded-lg border">
            {projects.map((pr) => (
              <li key={pr.id} className="p-3">
                {canEdit && editing === pr.id ? <ProjectForm project={pr} costCentres={costCentres} onDone={() => setEditing(null)} /> : (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="mr-auto min-w-0">
                      <p className={pr.is_active ? "font-medium" : "font-medium text-muted-foreground"}>
                        <span className="font-mono text-sm">{pr.code}</span> · {pr.name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {[pr.client_name ? `Client: ${pr.client_name}` : null,
                          pr.cost_centre_id ? `Cost centre: ${ccNames.get(pr.cost_centre_id) ?? "unknown"}` : null,
                          pr.starts_on || pr.ends_on ? `${formatDate(pr.starts_on)} – ${formatDate(pr.ends_on)}` : null,
                        ].filter(Boolean).join(" · ") || "No client, cost centre or dates"}
                      </p>
                    </div>
                    {pr.is_billable && <Badge variant="default">Billable</Badge>}
                    <StatusBadge active={pr.is_active} />
                    {canEdit && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => setEditing(pr.id)} aria-label={`Edit ${pr.code}`}><Pencil /> Edit</Button>
                        <ActiveToggle kind="project" id={pr.id} label={`${pr.code} ${pr.name}`} active={pr.is_active} disabled={!canEdit} />
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
