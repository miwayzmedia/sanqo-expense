// Language: TypeScript (React) — add a subscription, contract, membership or renewal
import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { todayIn } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { SubscriptionForm } from "@/components/subscriptions/subscription-form";
import { canManageSubscriptions } from "../shell";
import { initialFromRow, subscriptionFormOptions } from "../form-data";

export const metadata = { title: "Add subscription" };

export default async function NewSubscriptionPage() {
  const session = await requirePermission("subscriptions.manage");
  if (!canManageSubscriptions(session)) redirect("/subscriptions");
  const options = await subscriptionFormOptions();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Add subscription" description="Software, supplier contracts, memberships, insurance or any other repeat cost." />
      <SubscriptionForm id={null} priceEditable options={options}
        initial={initialFromRow(null, session.org.settings.base_currency, todayIn(session.org.settings.timezone))} />
    </div>
  );
}
