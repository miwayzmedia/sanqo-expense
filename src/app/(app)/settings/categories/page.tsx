// Language: TypeScript (React) — Expense categories: the list people choose from on every
// expense, in display order, with GL codes for accounting exports. Reads under RLS; saving goes
// through public.upsert_category via Server Actions.
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/card";
import { CategoryList, type Category } from "./category-list";

export const metadata = { title: "Categories" };

export default async function CategoriesPage() {
  const session = await requirePermission("catalog.manage");
  const supabase = await createClient();
  const { data, error } = await supabase.from("expense_categories")
    .select("id, name, description, gl_code, sort_order, is_active, is_other")
    .order("sort_order").order("name");
  const readOnly = session.org.access_state !== "full";

  return (
    <div className="space-y-6">
      <PageHeader title="Categories" description="What people choose when they record an expense. GL codes appear in accounting exports." />
      {readOnly && (
        <Alert variant="warning">
          Your company is in read-only mode because the subscription is not active, so categories cannot be changed.
          Renew under Plan &amp; billing to make changes again.
        </Alert>
      )}
      {error && <Alert variant="destructive">We could not load your categories. Please refresh the page.</Alert>}
      <Alert variant="info">
        Categories are listed to employees in sort order (lowest first). They cannot be deleted because past expenses refer to them —
        deactivate a category to stop it being offered on new expenses. Policies and approval workflows can target specific categories.
      </Alert>
      <CategoryList categories={(data ?? []) as Category[]} readOnly={readOnly} />
    </div>
  );
}
