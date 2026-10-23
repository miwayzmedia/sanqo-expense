// Language: TypeScript — shared option lists and rule text for the spending request form.
import "server-only";
import type { Session, CurrentOrg } from "@/lib/auth/session";
import { featureOn } from "@/lib/auth/session";
import { loadFormOptions } from "@/lib/queries/options";
import { formatMoney } from "@/lib/money";
import type { RequestFormOptions } from "@/components/spend-requests/request-form";

export async function requestFormContext(session: Session & { org: CurrentOrg }) {
  const o = await loadFormOptions();
  const s = session.org.settings;
  const options: RequestFormOptions = {
    categories: o.categories, departments: o.departments, costCentres: o.costCentres,
    projects: o.projects, currencies: o.currencies,
  };
  return {
    options,
    baseCurrency: s.base_currency,
    multiCurrency: featureOn(session, "multi_currency"),
    projectsOn: featureOn(session, "projects"),
    rules: {
      financeFrom: s.spend_request_finance_from_minor === null ? null : formatMoney(Number(s.spend_request_finance_from_minor), s.base_currency),
      validityDays: s.spend_request_validity_days,
      tolerancePct: s.spend_request_tolerance_pct,
    },
  };
}
