// Language: TypeScript (React) — common header, notices and tabs for the Subscription & Renewal
// Manager pages. This module tracks the company's own supplier subscriptions; it has nothing to
// do with the company's Sanqo plan (Plan & billing).
import Link from "next/link";
import { PlusCircle } from "lucide-react";
import { featureOn, has, type CurrentOrg, type Session } from "@/lib/auth/session";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { SubscriptionNav } from "@/components/subscriptions/sub-nav";

export function canManageSubscriptions(session: Session & { org: CurrentOrg }) {
  return has(session, "subscriptions.manage") && featureOn(session, "subscriptions") && session.org.access_state === "full";
}

export function SubscriptionsShell({ session, title, description, children }: {
  session: Session & { org: CurrentOrg }; title: string; description: string; children: React.ReactNode;
}) {
  return (
    <>
      <PageHeader title={title} description={description}
        actions={canManageSubscriptions(session) ? <Button asChild><Link href="/subscriptions/new"><PlusCircle /> Add subscription</Link></Button> : undefined} />
      {!featureOn(session, "subscriptions") && (
        <Alert variant="info" className="mb-4">Subscriptions &amp; renewals is switched off: no reminders are sent and records are read-only. Nothing has been deleted.</Alert>
      )}
      <SubscriptionNav />
      {children}
    </>
  );
}
