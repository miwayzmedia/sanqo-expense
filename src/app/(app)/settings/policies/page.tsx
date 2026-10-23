// Language: TypeScript (React) — Expense policies (optional module expense_policies): company
// rules such as spending limits, receipt and justification thresholds, submission deadlines and
// restricted categories. Each rule warns approvers or blocks submission. Also shows the always-on
// company rules from Company settings. Reads under RLS; saving goes through public.upsert_policy.
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatMoney, minorToDecimalString } from "@/lib/money";
import type { PolicyRuleType } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { EXPENSE_TYPE_LABELS, RULES } from "./rules";
import { PolicyEditorDialog, PolicyStatusButton, type EditablePolicy } from "./policy-editor";

export const metadata = { title: "Policies" };

interface PolicyRow {
  id: string; name: string; description: string | null; rule_type: PolicyRuleType; category_id: string | null;
  expense_type: "standard" | "mileage" | null; threshold_minor: number | null; threshold_days: number | null;
  severity: "warn" | "block"; is_active: boolean;
}

/** One-sentence, plain-English summary of what a policy does. */
function summarise(p: PolicyRow, categoryName: string | null, currency: string): string {
  const verb = p.severity === "block" ? "Block" : "Warn about";
  const scope = [categoryName && p.rule_type !== "category_blocked" ? `in ${categoryName}` : null,
    p.expense_type ? `(${EXPENSE_TYPE_LABELS[p.expense_type].toLowerCase()})` : null].filter(Boolean).join(" ");
  const what = scope ? `expenses ${scope}` : "expenses";
  const amount = formatMoney(p.threshold_minor, currency);
  switch (p.rule_type) {
    case "max_amount": return `${verb} ${what} over ${amount}.`;
    case "receipt_required_over": return `${verb} ${what} of ${amount} or more that have no receipt attached.`;
    case "justification_required_over": return `${verb} ${what} over ${amount} that have no written justification.`;
    case "max_age_days": return `${verb} ${what} submitted more than ${p.threshold_days} days after the expense date.`;
    case "category_blocked": return `${verb} any ${what.replace(/^expenses/, "expense")} in ${categoryName ?? "the chosen category"}.`;
  }
}

export default async function PoliciesPage() {
  const session = await requirePermission("policies.manage");
  const supabase = await createClient();
  const currency = session.org.settings.base_currency;
  const settings = session.org.settings;

  const [{ data, error }, { data: cats }] = await Promise.all([
    supabase.from("expense_policies")
      .select("id, name, description, rule_type, category_id, expense_type, threshold_minor, threshold_days, severity, is_active")
      .order("is_active", { ascending: false }).order("name"),
    supabase.from("expense_categories").select("id, name, is_active").order("sort_order").order("name"),
  ]);
  const policies = (data ?? []) as PolicyRow[];
  const categories = (cats ?? []) as Array<{ id: string; name: string; is_active: boolean }>;
  const catNames = new Map(categories.map((c) => [c.id, c.name]));

  const moduleOn = featureOn(session, "expense_policies");
  const readOnly = session.org.access_state !== "full";
  const canEdit = moduleOn && !readOnly;
  const canEditCompany = has(session, "org.manage_settings");

  const toEditable = (p: PolicyRow): EditablePolicy => ({
    id: p.id, name: p.name, description: p.description ?? "", rule_type: p.rule_type, category_id: p.category_id ?? "",
    expense_type: p.expense_type ?? "", severity: p.severity, is_active: p.is_active,
    amount: p.threshold_minor === null ? "" : minorToDecimalString(Number(p.threshold_minor), currency),
    days: p.threshold_days === null ? "" : String(p.threshold_days),
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Policies" description="Spending limits, receipt and justification rules, deadlines and restricted categories."
        actions={canEdit ? <PolicyEditorDialog policy={null} categories={categories} currency={currency} /> : undefined} />

      {readOnly && (
        <Alert variant="warning">
          Your company is in read-only mode because the subscription is not active, so policies cannot be changed.
          Renew under Plan &amp; billing to make changes again.
        </Alert>
      )}
      {!moduleOn && (
        <Alert variant="info">
          The Expense policies module is switched off or not included in your plan. The rules below are not checked on new or edited
          expenses, but flags already recorded on expenses stay visible to approvers. Policies cannot be created or changed while the
          module is off.
          {has(session, "org.manage_features")
            ? <> Switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>
            : <> A Company Admin can switch it on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>}
        </Alert>
      )}
      {error && <Alert variant="destructive">We could not load your policies. Please refresh the page.</Alert>}

      <Card>
        <CardHeader>
          <CardTitle>Company rules (always on)</CardTitle>
          <CardDescription>These apply to every company whether or not the Policies module is on, and always block submission.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ul className="space-y-2">
            <li className="flex gap-2">
              <Badge variant="danger" className="h-fit">Block</Badge>
              <span>
                {Number(settings.receipt_required_over_minor) === 0
                  ? "Every standard expense needs a receipt or invoice attached."
                  : `Standard expenses of ${formatMoney(Number(settings.receipt_required_over_minor), currency)} or more need a receipt or invoice attached.`}
                {" "}Mileage claims are exempt.
              </span>
            </li>
            <li className="flex gap-2">
              <Badge variant={settings.submission_window_days ? "danger" : "secondary"} className="h-fit">{settings.submission_window_days ? "Block" : "Off"}</Badge>
              <span>
                {settings.submission_window_days
                  ? `Expenses must be submitted within ${settings.submission_window_days} days of the expense date.`
                  : "No company-wide submission deadline is set."}
              </span>
            </li>
            <li className="flex gap-2">
              <Badge variant="danger" className="h-fit">Block</Badge>
              <span>Expenses cannot be dated in the future.</span>
            </li>
          </ul>
          <p className="text-muted-foreground">
            {canEditCompany
              ? <>Change these under <Link href="/settings/general" className="font-medium text-foreground underline">Company settings</Link>.</>
              : "A Company Admin can change these under Company settings."}
          </p>
        </CardContent>
      </Card>

      <section aria-labelledby="policies-title" className="space-y-3">
        <h2 id="policies-title" className="text-lg font-semibold">Your policies</h2>
        <p className="text-sm text-muted-foreground">
          Rules are checked whenever an expense is saved or submitted, in {currency} (your base currency) — foreign-currency expenses
          are converted first. <strong>Warn</strong> lets the employee submit and shows the reason to approvers; <strong>Block</strong> stops
          submission until the expense complies.
        </p>
        {policies.length === 0 ? (
          <EmptyState icon={ShieldCheck} title="No policies yet">
            {canEdit
              ? "Add rules such as a meal limit, a receipt threshold or a restricted category."
              : "No company policies have been set up."}
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {policies.map((p) => {
              const catName = p.category_id ? catNames.get(p.category_id) ?? "Unknown category" : null;
              return (
                <li key={p.id}>
                  <Card className={p.is_active ? undefined : "opacity-80"}>
                    <CardHeader className="flex-row flex-wrap items-start gap-2">
                      <div className="mr-auto min-w-0">
                        <CardTitle className="flex flex-wrap items-center gap-2">
                          {p.name}
                          <Badge variant={p.severity === "block" ? "danger" : "warning"}>{p.severity === "block" ? "Block" : "Warn"}</Badge>
                          {!p.is_active && <Badge variant="secondary">Off</Badge>}
                        </CardTitle>
                        <CardDescription className="mt-1">{summarise(p, catName, currency)}</CardDescription>
                        <p className="mt-1 text-xs text-muted-foreground">{RULES[p.rule_type].label}</p>
                        {p.description && <p className="mt-1 text-sm">{p.description}</p>}
                      </div>
                      {canEdit && (
                        <div className="flex items-start gap-1">
                          <PolicyEditorDialog policy={toEditable(p)} categories={categories} currency={currency} />
                          <PolicyStatusButton id={p.id} name={p.name} active={p.is_active} />
                        </div>
                      )}
                    </CardHeader>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
