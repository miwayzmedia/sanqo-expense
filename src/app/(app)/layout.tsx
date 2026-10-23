// Language: TypeScript (React) — authenticated workspace shell
import Link from "next/link";
import { LogOut, ShieldCheck, UserRound } from "lucide-react";
import { requireOrgSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { NAV_ITEMS, canSeeNav, ROLE_LABELS } from "@/lib/permissions";
import { Logo } from "@/components/brand";
import { MobileNav, NotificationBell, OrgSwitcher, Sidebar } from "@/components/layout/app-nav";
import { Button } from "@/components/ui/button";
import { formatDate, todayIn, relativeDays } from "@/lib/dates";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireOrgSession();
  const org = session.org;
  const items = NAV_ITEMS.filter((i) => canSeeNav(i, session.permissions, session.features));
  const counts: Record<string, number> = {};
  if (session.permissions.has("expenses.approve")) {
    const supabase = await createClient();
    const [{ count }, { count: requestCount }] = await Promise.all([
      supabase.from("my_approval_queue").select("id", { count: "exact", head: true }),
      session.features.spend_requests
        ? supabase.from("my_spend_request_queue").select("id", { count: "exact", head: true }) : Promise.resolve({ count: 0 }),
    ]);
    if ((count ?? 0) + (requestCount ?? 0)) counts["/approvals"] = (count ?? 0) + (requestCount ?? 0);
  }
  const roleText = org.roles.map((r) => ROLE_LABELS[r.code] ?? r.name).join(", ");
  const sub = org.subscription;
  const today = todayIn(org.settings.timezone);
  const trialDaysLeft = sub?.status === "trialing" && sub.trial_ends_at ? relativeDays(sub.trial_ends_at.slice(0, 10), today) : null;
  const canBill = session.permissions.has("org.manage_billing");

  const switcher = <OrgSwitcher current={org.organisation} organisations={session.organisations} />;

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[272px_1fr]">
      <div className="hidden bg-brand-dark lg:block">
      <aside className="sticky top-0 flex h-dvh flex-col">
        <div className="flex h-16 items-center justify-between px-5">
          <Link href="/dashboard" aria-label="Sanqo Expense home"><Logo inverted /></Link>
          <NotificationBell unread={org.unread_notifications} dark />
        </div>
        <div className="px-4 pb-4">{switcher}</div>
        <div className="flex-1 overflow-y-auto px-3 pb-4"><Sidebar items={items} counts={counts} /></div>
        <div className="border-t border-white/10 p-4 text-sm text-cream">
          <Link href="/profile" className="flex items-center gap-2 rounded-md hover:text-white">
            <UserRound className="h-4 w-4 text-mint" aria-hidden />
            <span className="min-w-0"><span className="block truncate font-medium">{session.fullName}</span>
              <span className="block truncate text-xs text-cream/70">{roleText}</span></span>
          </Link>
          {session.isPlatformAdminMember && (
            <Link href="/platform" className="mt-3 flex items-center gap-2 text-xs text-mint hover:underline"><ShieldCheck className="h-3.5 w-3.5" /> Sanqo platform console</Link>
          )}
          <form action="/auth/signout" method="post" className="mt-3">
            <Button type="submit" variant="outline" size="sm" className="w-full border-white/20 bg-transparent text-cream hover:bg-white/10"><LogOut /> Sign out</Button>
          </form>
        </div>
      </aside>
      </div>

      <div className="flex min-w-0 flex-col">
        <header className="safe-top sticky top-0 z-30 flex h-14 items-center justify-between gap-3 bg-brand-dark px-4 lg:hidden">
          <Link href="/dashboard" aria-label="Sanqo Expense home"><Logo inverted compact /></Link>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-cream">{org.organisation.name}</span>
          <NotificationBell unread={org.unread_notifications} dark />
        </header>
        {org.access_state === "read_only" && (
          <div role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950 sm:px-8">
            <strong>Read-only workspace.</strong> The trial or subscription has ended, so new expenses are paused. Your records stay available.{" "}
            {canBill ? <Link href="/settings/billing" className="font-semibold underline">Choose a plan</Link> : "Ask a Company Admin to reactivate billing."}
          </div>
        )}
        {org.access_state === "full" && trialDaysLeft !== null && trialDaysLeft <= 7 && canBill && (
          <div role="status" className="border-b border-mint bg-mint-soft px-4 py-2 text-sm text-brand-deep sm:px-8">
            Your free trial ends {trialDaysLeft <= 0 ? "today" : `on ${formatDate(sub!.trial_ends_at!.slice(0, 10))}`}.{" "}
            <Link href="/settings/billing" className="font-semibold underline">Choose a plan</Link> to keep full access.
          </div>
        )}
        <main id="main" className="mx-auto w-full max-w-7xl flex-1 px-4 pb-28 pt-5 sm:px-6 lg:px-8 lg:pb-12 lg:pt-8">{children}</main>
      </div>
      <MobileNav items={items} counts={counts} header={switcher} />
    </div>
  );
}
