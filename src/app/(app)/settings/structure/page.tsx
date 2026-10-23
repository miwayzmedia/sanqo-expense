// Language: TypeScript (React) — Departments, cost centres & projects: how spending is coded.
// Reads every record (active and inactive) under RLS; changes go through Server Actions that call
// upsert_department / upsert_cost_centre / upsert_project. Projects are an optional module: when
// it is off, existing projects stay listed read-only.
import Link from "next/link";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/card";
import { CostCentresPanel, DepartmentsPanel, ProjectsPanel, type CostCentre, type Department, type Person, type Project } from "./panels";

export const metadata = { title: "Departments, cost centres & projects" };

export default async function StructurePage() {
  const session = await requirePermission("structure.manage");
  const supabase = await createClient();

  const [depts, ccs, projs, members] = await Promise.all([
    supabase.from("departments").select("id, name, is_active").order("is_active", { ascending: false }).order("name"),
    supabase.from("cost_centres").select("id, code, name, owner_user_id, is_active").order("is_active", { ascending: false }).order("code"),
    supabase.from("projects").select("id, code, name, client_name, cost_centre_id, is_billable, is_active, starts_on, ends_on")
      .order("is_active", { ascending: false }).order("code"),
    // All members (any status) so a cost centre owner who has since left still shows a name;
    // only active members are offered as new owners.
    supabase.from("memberships").select("user_id, status, profiles!memberships_user_id_fkey(full_name, email)"),
  ]);

  type M = { user_id: string; status: string; profiles: { full_name: string; email: string } | Array<{ full_name: string; email: string }> | null };
  const people: Person[] = ((members.data ?? []) as unknown as M[]).map((m) => {
    const p = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles;
    return { id: m.user_id, name: p?.full_name || p?.email || "Unknown", active: m.status === "active" };
  }).sort((a, b) => a.name.localeCompare(b.name));

  const readOnly = session.org.access_state !== "full";
  const projectsOn = featureOn(session, "projects");
  const loadError = depts.error || ccs.error || projs.error;
  const costCentres = (ccs.data ?? []) as CostCentre[];

  return (
    <div className="space-y-6">
      <PageHeader title="Departments, cost centres & projects"
        description="How spending is coded. People pick these on expenses, and reports, budgets and approval routing use them." />
      {readOnly && (
        <Alert variant="warning">
          Your company is in read-only mode because the subscription is not active, so the company structure cannot be changed.
          Renew under Plan &amp; billing to make changes again.
        </Alert>
      )}
      {loadError && <Alert variant="destructive">Some of the company structure could not be loaded. Please refresh the page.</Alert>}
      <Alert variant="info">
        Nothing here can be deleted, because past expenses refer to it. Deactivate a record to stop it being offered on new
        expenses — it stays on historical expenses and reports, and you can reactivate it later.
      </Alert>

      <DepartmentsPanel departments={(depts.data ?? []) as Department[]} readOnly={readOnly} />
      <CostCentresPanel costCentres={costCentres} people={people} readOnly={readOnly} />
      <ProjectsPanel projects={(projs.data ?? []) as Project[]} costCentres={costCentres} readOnly={readOnly}
        moduleOff={!projectsOn ? (
          <Alert variant="info">
            The Projects module is switched off or not included in your plan. Existing projects are shown read-only and stay on
            historical expenses, but projects cannot be added, changed or picked on new expenses.
            {has(session, "org.manage_features")
              ? <> Switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>
              : <> A Company Admin can switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>}
          </Alert>
        ) : null} />
    </div>
  );
}
