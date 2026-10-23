// Language: TypeScript (React) — Approval workflows: who approves what, in which order. Lists
// each workflow with its matching conditions and ordered steps, explains how routing works, and
// opens the step-builder editor. Without the advanced_approvals module only the default workflow
// can be edited, with a single step (the database enforces this too).
import Link from "next/link";
import { GitBranch } from "lucide-react";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney, minorToDecimalString } from "@/lib/money";
import { ROLE_LABELS } from "@/lib/permissions";
import type { ApproverType } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { WorkflowEditorDialog, type EditableWorkflow, type EditorOptions } from "./workflow-editor";

export const metadata = { title: "Approval workflows" };

interface WorkflowRow {
  id: string; name: string; description: string | null; priority: number; is_default: boolean; is_active: boolean;
  min_amount_minor: number | null; max_amount_minor: number | null; category_ids: string[]; department_ids: string[];
  expense_type: "standard" | "mileage" | null; created_at: string; applies_to: "expense" | "spend_request";
}
interface StepRow {
  workflow_id: string; step_order: number; name: string; approver_type: ApproverType; role_code: string | null;
  approver_user_id: string | null; required_approvals: number;
}

// Built-in roles whose members can approve expenses (hold expenses.approve).
const APPROVING_SYSTEM_ROLES = ["approver", "finance_admin", "company_admin"];

export default async function WorkflowsPage() {
  const session = await requirePermission("workflows.manage");
  const supabase = await createClient();
  const currency = session.org.settings.base_currency;

  const [wfRes, stepRes, catRes, deptRes, roleRes, memberRes] = await Promise.all([
    supabase.from("approval_workflows")
      .select("id, name, description, priority, is_default, is_active, min_amount_minor, max_amount_minor, category_ids, department_ids, expense_type, created_at, applies_to"),
    supabase.from("approval_workflow_steps")
      .select("workflow_id, step_order, name, approver_type, role_code, approver_user_id, required_approvals").order("step_order"),
    supabase.from("expense_categories").select("id, name, is_active").order("sort_order").order("name"),
    supabase.from("departments").select("id, name, is_active").order("name"),
    // RLS: built-in roles plus this company's custom roles.
    supabase.from("roles").select("id, code, name, is_system, organisation_id"),
    supabase.from("memberships").select("user_id, status, profiles!memberships_user_id_fkey(full_name, email)"),
  ]);

  // Same order the database uses when routing: non-default first, then priority, then oldest.
  const allWorkflows = ((wfRes.data ?? []) as WorkflowRow[]).sort((a, b) =>
    Number(a.is_default) - Number(b.is_default) || a.priority - b.priority || a.created_at.localeCompare(b.created_at));
  const workflows = allWorkflows.filter((w) => w.applies_to !== "spend_request");
  const requestWorkflows = allWorkflows.filter((w) => w.applies_to === "spend_request");
  const requestsOn = featureOn(session, "spend_requests");
  const stepsByWf = new Map<string, StepRow[]>();
  for (const s of (stepRes.data ?? []) as StepRow[]) stepsByWf.set(s.workflow_id, [...(stepsByWf.get(s.workflow_id) ?? []), s]);

  const categories = (catRes.data ?? []) as EditorOptions["categories"];
  const departments = (deptRes.data ?? []) as EditorOptions["departments"];
  const roles = (roleRes.data ?? []) as Array<{ id: string; code: string; name: string; is_system: boolean; organisation_id: string | null }>;

  // Which custom roles can approve (their members need expenses.approve to be eligible).
  const customRoles = roles.filter((r) => !r.is_system && r.organisation_id);
  const { data: rp } = customRoles.length
    ? await supabase.from("role_permissions").select("role_id").eq("permission_code", "expenses.approve").in("role_id", customRoles.map((r) => r.id))
    : { data: [] };
  const approvingCustom = new Set(((rp ?? []) as Array<{ role_id: string }>).map((x) => x.role_id));
  const roleOptions: EditorOptions["roles"] = [
    ...APPROVING_SYSTEM_ROLES.filter((c) => roles.some((r) => r.is_system && r.code === c))
      .map((c) => ({ code: c, name: ROLE_LABELS[c] ?? c, canApprove: true, custom: false })),
    ...customRoles.sort((a, b) => a.name.localeCompare(b.name))
      .map((r) => ({ code: r.code, name: r.name, canApprove: approvingCustom.has(r.id), custom: true })),
  ];
  const roleName = (code: string | null) => roleOptions.find((r) => r.code === code)?.name ?? ROLE_LABELS[code ?? ""] ?? code ?? "Unknown role";

  type M = { user_id: string; status: string; profiles: { full_name: string; email: string } | Array<{ full_name: string; email: string }> | null };
  const people: EditorOptions["people"] = ((memberRes.data ?? []) as unknown as M[]).map((m) => {
    const p = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles;
    return { id: m.user_id, name: p?.full_name || p?.email || "Unknown", active: m.status === "active" };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const personName = (id: string | null) => people.find((p) => p.id === id)?.name ?? "Unknown person";

  const describeStep = (s: StepRow) => {
    switch (s.approver_type) {
      case "manager": return "The submitter’s line manager";
      case "cost_centre_owner": return "The owner of the expense’s cost centre";
      case "user": return personName(s.approver_user_id);
      case "role": return `Anyone with the ${roleName(s.role_code)} role${s.required_approvals > 1 ? ` (${s.required_approvals} approvals needed)` : ""}`;
    }
  };
  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const deptName = new Map(departments.map((d) => [d.id, d.name]));
  const conditions = (w: WorkflowRow): string[] => {
    if (w.is_default) return ["Everything not matched by another workflow"];
    const out: string[] = [];
    if (w.min_amount_minor !== null && w.max_amount_minor !== null) out.push(`${formatMoney(Number(w.min_amount_minor), currency)} up to (not including) ${formatMoney(Number(w.max_amount_minor), currency)}`);
    else if (w.min_amount_minor !== null) out.push(`${formatMoney(Number(w.min_amount_minor), currency)} or more`);
    else if (w.max_amount_minor !== null) out.push(`Under ${formatMoney(Number(w.max_amount_minor), currency)}`);
    if (w.category_ids.length) out.push(`Categories: ${w.category_ids.map((id) => catName.get(id) ?? "unknown").join(", ")}`);
    if (w.department_ids.length) out.push(`Departments: ${w.department_ids.map((id) => deptName.get(id) ?? "unknown").join(", ")}`);
    if (w.expense_type) out.push(w.expense_type === "mileage" ? "Mileage claims only" : "Standard expenses only");
    return out.length ? out : ["Any expense (no conditions)"];
  };

  const advanced = featureOn(session, "advanced_approvals");
  const readOnly = session.org.access_state !== "full";
  const options: EditorOptions = { categories, departments, roles: roleOptions, people };
  const toEditable = (w: WorkflowRow): EditableWorkflow => ({
    id: w.id, name: w.name, description: w.description ?? "", priority: w.priority, is_default: w.is_default, is_active: w.is_active,
    min_amount: w.min_amount_minor === null ? "" : minorToDecimalString(Number(w.min_amount_minor), currency),
    max_amount: w.max_amount_minor === null ? "" : minorToDecimalString(Number(w.max_amount_minor), currency),
    category_ids: w.category_ids, department_ids: w.department_ids, expense_type: w.expense_type ?? "",
    steps: (stepsByWf.get(w.id) ?? []).map((s) => ({
      name: s.name, approver_type: s.approver_type, role_code: s.role_code ?? "", approver_user_id: s.approver_user_id ?? "",
      required_approvals: s.required_approvals,
    })),
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Approval workflows" description="Who approves which expenses, and in what order."
        actions={advanced && !readOnly ? <WorkflowEditorDialog workflow={null} options={options} currency={currency} advanced /> : undefined} />

      {readOnly && (
        <Alert variant="warning">
          Your company is in read-only mode because the subscription is not active, so workflows cannot be changed.
          Renew under Plan &amp; billing to make changes again.
        </Alert>
      )}
      {!advanced && (
        <Alert variant="info">
          The Multi-step approvals module is switched off or not included in your plan, so every expense uses the default workflow
          with a single approval step. You can change who approves that step. Other workflows are kept but not used until the module
          is switched back on; expenses already part-way through a multi-step route finish that route.
          {has(session, "org.manage_features")
            ? <> Switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>
            : <> A Company Admin can switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>}
        </Alert>
      )}
      {wfRes.error && <Alert variant="destructive">We could not load your workflows. Please refresh the page.</Alert>}

      <Card>
        <CardHeader><CardTitle>How routing works</CardTitle></CardHeader>
        <CardContent>
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>When an expense is submitted, the active workflow with the <strong>highest priority</strong> (lowest number) whose conditions all
              match is used. Amount conditions use the {currency} (base currency) amount.</li>
            <li>If no other workflow matches, the <strong>default</strong> workflow is used. There is always exactly one active default.</li>
            <li>Steps run in order; each must be approved before the next opens. Any rejection ends the round, and &ldquo;changes requested&rdquo;
              returns the expense to the employee.</li>
            <li>The person who submitted an expense <strong>never approves it</strong>, even if they match a step.</li>
            <li>If nobody is eligible for a step (for example no line manager is set), it <strong>escalates to Finance Admins and Company Admins</strong>.</li>
            <li>When a budget is set to require extra approval and an expense would exceed it, a <strong>Finance approval step</strong> is added at the end.</li>
            <li>Changes apply to new submissions only — expenses already awaiting approval keep their route.</li>
          </ul>
        </CardContent>
      </Card>

      {workflows.length === 0 ? (
        <EmptyState icon={GitBranch} title="No workflows found">
          Every company starts with a default workflow. Without one, expenses go to the submitter&rsquo;s line manager.
          {advanced && !readOnly && " Create a default workflow to set who approves."}
        </EmptyState>
      ) : (
        <ol className="space-y-3" aria-label="Workflows in the order they are checked">
          {workflows.map((w) => {
            const steps = stepsByWf.get(w.id) ?? [];
            const unused = !advanced && !w.is_default;
            // Without the module only the default workflow can be edited (single step).
            const editable = !readOnly && (advanced || w.is_default);
            return (
              <li key={w.id}>
                <Card className={!w.is_active || unused ? "opacity-80" : undefined}>
                  <CardHeader className="flex-row flex-wrap items-start gap-2">
                    <div className="mr-auto min-w-0">
                      <CardTitle className="flex flex-wrap items-center gap-2">
                        {w.name}
                        {w.is_default && <Badge variant="default">Default</Badge>}
                        {!w.is_default && <Badge variant="outline">Priority {w.priority}</Badge>}
                        {!w.is_active && <Badge variant="secondary">Inactive</Badge>}
                        {unused && w.is_active && <Badge variant="warning">Not used while Multi-step approvals is off</Badge>}
                      </CardTitle>
                      {w.description && <CardDescription className="mt-1">{w.description}</CardDescription>}
                    </div>
                    {editable && <WorkflowEditorDialog workflow={toEditable(w)} options={options} currency={currency} advanced={advanced} />}
                  </CardHeader>
                  <CardContent className="grid gap-4 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Applies to</p>
                      <ul className="mt-1 space-y-0.5">{conditions(w).map((c) => <li key={c}>{c}</li>)}</ul>
                    </div>
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Steps</p>
                      {steps.length === 0 ? <p className="mt-1 text-muted-foreground">No steps.</p> : (
                        <ol className="mt-1 space-y-1">
                          {steps.map((s, i) => (
                            <li key={s.step_order} className={`flex gap-2 ${!advanced && i > 0 ? "text-muted-foreground line-through" : ""}`}>
                              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-mint-soft text-xs font-semibold text-brand-dark">{i + 1}</span>
                              <span><span className="font-medium">{s.name}</span> — {describeStep(s)}</span>
                            </li>
                          ))}
                        </ol>
                      )}
                      {!advanced && w.is_default && steps.length > 1 && (
                        <p className="mt-1 text-xs text-muted-foreground">Only the first step is used while Multi-step approvals is off.</p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ol>
      )}

      {(requestsOn || requestWorkflows.length > 0) && (
        <section aria-labelledby="req-wf-h" className="space-y-3 border-t pt-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="req-wf-h" className="text-lg font-semibold">Spending request workflows</h2>
              <p className="text-sm text-muted-foreground">
                Requests use the first matching workflow below. If none matches, the line manager approves
                {session.org.settings.spend_request_finance_from_minor !== null
                  ? `, plus Finance from ${formatMoney(Number(session.org.settings.spend_request_finance_from_minor), currency)}` : ""}
                {" "}(set under <Link href="/settings/spending" className="underline">Spending requests &amp; renewals</Link>).
              </p>
            </div>
            {advanced && requestsOn && !readOnly && <WorkflowEditorDialog workflow={null} options={options} currency={currency} advanced appliesTo="spend_request" />}
          </div>
          {!advanced && <p className="text-sm text-muted-foreground">Conditional request workflows need the Multi-step approvals module.</p>}
          {requestWorkflows.length === 0 ? (
            <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">No request workflows yet: every request uses the built-in route.</p>
          ) : (
            <ol className="space-y-3" aria-label="Spending request workflows in the order they are checked">
              {requestWorkflows.map((w) => {
                const steps = stepsByWf.get(w.id) ?? [];
                return (
                  <li key={w.id}>
                    <Card className={!w.is_active || !advanced ? "opacity-80" : undefined}>
                      <CardHeader className="flex-row flex-wrap items-start gap-2">
                        <div className="mr-auto min-w-0">
                          <CardTitle className="flex flex-wrap items-center gap-2">{w.name}
                            <Badge variant="outline">Priority {w.priority}</Badge>
                            {!w.is_active && <Badge variant="secondary">Inactive</Badge>}</CardTitle>
                          {w.description && <CardDescription className="mt-1">{w.description}</CardDescription>}
                        </div>
                        {advanced && requestsOn && !readOnly && <WorkflowEditorDialog workflow={toEditable(w)} options={options} currency={currency} advanced appliesTo="spend_request" />}
                      </CardHeader>
                      <CardContent className="grid gap-4 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                        <div>
                          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Applies to</p>
                          <ul className="mt-1 space-y-0.5">{conditions(w).map((c) => <li key={c}>{c.replace("Any expense", "Any request")}</li>)}</ul>
                        </div>
                        <div>
                          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Steps</p>
                          <ol className="mt-1 space-y-1">
                            {steps.map((st, i) => (
                              <li key={st.step_order} className="flex gap-2">
                                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-mint-soft text-xs font-semibold text-brand-dark">{i + 1}</span>
                                <span><span className="font-medium">{st.name}</span> — {describeStep(st)}</span>
                              </li>
                            ))}
                          </ol>
                        </div>
                      </CardContent>
                    </Card>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}
