// Language: TypeScript — option lists and initial values for the subscription form
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { loadFormOptions } from "@/lib/queries/options";
import { minorToDecimalString } from "@/lib/money";
import type { VendorSubscriptionRow } from "@/lib/types";
import type { SubscriptionFormOptions } from "@/components/subscriptions/subscription-form";
import type { SubscriptionInput } from "./actions";

export async function subscriptionFormOptions(): Promise<SubscriptionFormOptions> {
  const supabase = await createClient();
  const [o, { data: budgets }] = await Promise.all([
    loadFormOptions({ people: true }),
    supabase.from("budgets").select("id, name, is_active").eq("is_active", true).order("name"),
  ]);
  return {
    categories: o.categories, departments: o.departments, costCentres: o.costCentres, currencies: o.currencies, people: o.people,
    budgets: ((budgets ?? []) as Array<{ id: string; name: string }>).map((b) => ({ id: b.id, name: b.name })),
  };
}

export function initialFromRow(r: VendorSubscriptionRow | null, base: string, today: string): SubscriptionInput {
  if (!r) {
    return {
      name: "", supplier_name: "", description: "", category_id: "", currency: base, amount: "", billing_frequency: "monthly",
      interval_unit: "month", interval_count: 1, start_date: today, next_payment_date: today, renewal_date: "", renewal_term_months: "",
      contract_end_date: "", notice_period_days: 0, auto_renew: true, owner_user_id: "", department_id: "", cost_centre_id: "", budget_id: "",
      payment_method_note: "", notes: "", status: "active", trial_ends_on: "", reminder_days: "", price_change_reason: "",
    };
  }
  return {
    name: r.name, supplier_name: r.supplier_name, description: r.description ?? "", category_id: r.category_id ?? "", currency: r.currency,
    amount: minorToDecimalString(r.amount_minor, r.currency), billing_frequency: r.billing_frequency, interval_unit: r.interval_unit,
    interval_count: r.interval_count, start_date: r.start_date, next_payment_date: r.next_payment_date ?? r.billing_anchor_date,
    renewal_date: r.renewal_date ?? "", renewal_term_months: r.renewal_term_months ?? "", contract_end_date: r.contract_end_date ?? "",
    notice_period_days: r.notice_period_days, auto_renew: r.auto_renew, owner_user_id: r.owner_user_id ?? "", department_id: r.department_id ?? "",
    cost_centre_id: r.cost_centre_id ?? "", budget_id: r.budget_id ?? "", payment_method_note: r.payment_method_note ?? "", notes: r.notes ?? "",
    status: r.status === "trial" ? "trial" : "active", trial_ends_on: r.trial_ends_on ?? "", reminder_days: (r.reminder_days ?? []).join(", "),
    price_change_reason: "",
  };
}
