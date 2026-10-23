// Language: TypeScript (React) — edit a subscription (price changes are recorded in the history)
import { notFound, redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { todayIn } from "@/lib/dates";
import type { VendorSubscriptionRow } from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { SubscriptionForm } from "@/components/subscriptions/subscription-form";
import { canManageSubscriptions } from "../../shell";
import { initialFromRow, subscriptionFormOptions } from "../../form-data";

export const metadata = { title: "Edit subscription" };

export default async function EditSubscriptionPage({ params }: PageProps<"/subscriptions/[id]/edit">) {
  const session = await requirePermission("subscriptions.manage");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  if (!canManageSubscriptions(session)) redirect(`/subscriptions/${id}`);
  const supabase = await createClient();
  const [{ data }, options] = await Promise.all([
    supabase.from("vendor_subscription_register").select("*").eq("id", id).maybeSingle(),
    subscriptionFormOptions(),
  ]);
  if (!data) notFound();
  const r = data as VendorSubscriptionRow;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={`Edit ${r.name}`} description={r.supplier_name} />
      <SubscriptionForm id={id} priceEditable options={options}
        initial={initialFromRow(r, session.org.settings.base_currency, todayIn(session.org.settings.timezone))} />
    </div>
  );
}
