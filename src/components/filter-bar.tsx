// Language: TypeScript (React) — GET filter form (works without JavaScript)
import Link from "next/link";
import type { FormOptions } from "@/lib/queries/options";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function FilterBar({ options, values, action, extra }: { options: FormOptions; values: Record<string, string>; action?: string; extra?: React.ReactNode }) {
  const sel = (name: string, label: string, items: Array<{ id: string; name: string; code?: string | null }>) => (
    <div className="space-y-1">
      <Label htmlFor={`f-${name}`} className="text-xs">{label}</Label>
      <NativeSelect id={`f-${name}`} name={name} defaultValue={values[name] ?? ""} className="h-9">
        <option value="">All</option>
        {items.map((i) => <option key={i.id} value={i.id}>{i.code ? `${i.code} · ${i.name}` : i.name}</option>)}
      </NativeSelect>
    </div>
  );
  return (
    <form action={action} className="mb-5 grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4" role="search" aria-label="Filters">
      <div className="space-y-1">
        <Label htmlFor="f-status" className="text-xs">Status</Label>
        <NativeSelect id="f-status" name="status" defaultValue={values.status ?? ""} className="h-9">
          <option value="">All submitted</option><option value="submitted">Awaiting approval</option><option value="changes_requested">Changes requested</option>
          <option value="approved">Approved</option><option value="awaiting_reimbursement">Awaiting reimbursement</option><option value="rejected">Rejected</option>
        </NativeSelect>
      </div>
      {sel("employee_id", "Employee", options.people)}
      {sel("category_id", "Category", options.categories)}
      {sel("cost_centre_id", "Cost centre", options.costCentres)}
      {options.projects.length > 0 && sel("project_id", "Project", options.projects)}
      <div className="space-y-1"><Label htmlFor="f-from" className="text-xs">From</Label><Input id="f-from" type="date" name="from" defaultValue={values.from} className="h-9" /></div>
      <div className="space-y-1"><Label htmlFor="f-to" className="text-xs">To</Label><Input id="f-to" type="date" name="to" defaultValue={values.to} className="h-9" /></div>
      <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" name="flagged" value="1" defaultChecked={values.flagged === "1"} className="h-4 w-4 accent-[var(--primary)]" /> Has checks</label>
      {extra}
      <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4">
        <Button type="submit" size="sm">Apply filters</Button>
        <Button asChild type="button" size="sm" variant="ghost"><Link href={action ?? "?"}>Reset</Link></Button>
      </div>
    </form>
  );
}
