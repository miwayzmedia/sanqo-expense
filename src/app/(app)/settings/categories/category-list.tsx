"use client";
// Language: TypeScript (React) — category list with inline editing, activate/deactivate and an
// "Add category" form. The "Other" category is the fallback for anything unlisted, so its
// status control is disabled (the database refuses it too).
import { useActionState, useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2, Pencil, Plus, Tags } from "lucide-react";
import { Alert, Badge, Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { SubmitButton } from "@/components/submit-button";
import type { ActionState } from "@/lib/actions";
import { saveCategory, setCategoryActive } from "./actions";

export interface Category {
  id: string; name: string; description: string | null; gl_code: string | null; sort_order: number; is_active: boolean; is_other: boolean;
}

function CategoryForm({ cat, nextSort, onDone }: { cat: Category | null; nextSort: number; onDone: () => void }) {
  const [state, action] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await saveCategory(prev, fd);
    if (r.ok) {
      toast.success(r.message ?? "Saved");
      onDone();
    }
    return r;
  }, { ok: false } as ActionState);
  const p = cat ? `cat-${cat.id}` : "cat-new";
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_10rem_7rem]">
      <input type="hidden" name="id" value={cat?.id ?? ""} />
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-name`}>Name</Label>
        <Input id={`${p}-name`} name="name" defaultValue={cat?.name ?? ""} required maxLength={80} autoFocus />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-gl`}>GL code (optional)</Label>
        <Input id={`${p}-gl`} name="gl_code" defaultValue={cat?.gl_code ?? ""} maxLength={40} aria-describedby={`${p}-gl-hint`} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${p}-sort`}>Sort order</Label>
        <Input id={`${p}-sort`} name="sort_order" type="number" inputMode="numeric" min={0} max={999999} step={1}
          defaultValue={cat?.sort_order ?? nextSort} required />
      </div>
      <div className="space-y-1.5 sm:col-span-full">
        <Label htmlFor={`${p}-desc`}>Description (optional)</Label>
        <Textarea id={`${p}-desc`} name="description" defaultValue={cat?.description ?? ""} maxLength={500} className="min-h-[60px]"
          placeholder="Shown to employees to help them choose, e.g. “Hotels and other overnight stays”" />
      </div>
      <p id={`${p}-gl-hint`} className="text-xs text-muted-foreground sm:col-span-full">
        The general ledger (nominal) account code from your accounting system, included in exports.
      </p>
      {cat && (
        <label className="flex items-start gap-2 text-sm sm:col-span-full">
          {/* "Other" must stay active: the box is shown ticked and locked, and a hidden input sends the value. */}
          {cat.is_other && <input type="hidden" name="is_active" value="on" />}
          <input type="checkbox" name={cat.is_other ? undefined : "is_active"} defaultChecked={cat.is_other || cat.is_active}
            disabled={cat.is_other} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" aria-describedby={cat.is_other ? `${p}-other-hint` : undefined} />
          <span>
            Active (offered on new expenses)
            {cat.is_other && <span id={`${p}-other-hint`} className="block text-xs text-muted-foreground">
              &ldquo;Other&rdquo; is the fallback for anything that does not fit another category, so it is always active.
            </span>}
          </span>
        </label>
      )}
      {state.error && <Alert variant="destructive" className="sm:col-span-full">{state.error}</Alert>}
      <div className="flex justify-end gap-2 sm:col-span-full">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <SubmitButton pendingText="Saving…">{cat ? "Save category" : "Add category"}</SubmitButton>
      </div>
    </form>
  );
}

function StatusButton({ cat, disabled }: { cat: Category; disabled: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = () => start(async () => {
    setError(null);
    const r = await setCategoryActive(cat.id, !cat.is_active);
    if (!r.ok) { setError(r.error ?? "Could not change the status"); return; }
    toast.success(r.message ?? "Saved");
  });
  // The "Other" category cannot be deactivated: the control is disabled with a visible reason.
  const locked = cat.is_other && cat.is_active;
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button type="button" size="sm" variant="ghost" onClick={run} disabled={disabled || locked || pending}
        aria-label={`${cat.is_active ? "Deactivate" : "Activate"} ${cat.name}`}
        aria-describedby={locked ? `cat-${cat.id}-locked` : undefined}>
        {pending && <Loader2 className="animate-spin" />}{cat.is_active ? "Deactivate" : "Activate"}
      </Button>
      {locked && <span id={`cat-${cat.id}-locked`} className="text-right text-xs text-muted-foreground">Always active</span>}
      {error && <span role="alert" className="max-w-[14rem] text-right text-xs text-destructive">{error}</span>}
    </span>
  );
}

export function CategoryList({ categories, readOnly }: { categories: Category[]; readOnly: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  // Suggest a sort order after the current last one, in steps of 10 so items can be slotted between.
  const nextSort = categories.reduce((m, c) => Math.max(m, c.sort_order), 0) + 10;
  return (
    <div className="space-y-3">
      {!readOnly && editing !== "new" && (
        <div className="flex justify-end"><Button onClick={() => setEditing("new")}><Plus /> Add category</Button></div>
      )}
      {editing === "new" && (
        <Card><CardContent className="pt-4 sm:pt-5"><CategoryForm cat={null} nextSort={nextSort} onDone={() => setEditing(null)} /></CardContent></Card>
      )}
      {categories.length === 0 ? (
        editing !== "new" && <EmptyState icon={Tags} title="No categories yet">Add the categories your people should choose from.</EmptyState>
      ) : (
        <Card>
          <ul className="divide-y" aria-label="Expense categories">
            {categories.map((c) => (
              <li key={c.id} className="p-3 sm:p-4">
                {editing === c.id ? <CategoryForm cat={c} nextSort={nextSort} onDone={() => setEditing(null)} /> : (
                  <div className="flex flex-wrap items-start gap-2">
                    <span className="mt-0.5 w-10 shrink-0 text-right font-mono text-xs text-muted-foreground" title="Sort order">{c.sort_order}</span>
                    <div className="mr-auto min-w-0 flex-1">
                      <p className={`flex flex-wrap items-center gap-2 font-medium ${c.is_active ? "" : "text-muted-foreground"}`}>
                        {c.name}
                        {c.gl_code && <span className="font-mono text-xs font-normal text-muted-foreground">GL {c.gl_code}</span>}
                        {c.is_other && <Badge variant="outline">Fallback</Badge>}
                        {!c.is_active && <Badge variant="secondary">Inactive</Badge>}
                      </p>
                      {c.description && <p className="text-sm text-muted-foreground">{c.description}</p>}
                    </div>
                    {!readOnly && (
                      <div className="flex items-start gap-1">
                        <Button size="sm" variant="outline" onClick={() => setEditing(c.id)} aria-label={`Edit ${c.name}`}><Pencil /> Edit</Button>
                        <StatusButton cat={c} disabled={readOnly} />
                      </div>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
