// Language: TypeScript (React) — Sanqo platform console shell. Separate from the company
// workspace: only active platform administrators who have completed two-step verification
// (aal2) get past requirePlatformAdmin(); PostgreSQL re-checks the same on every platform_* call.
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Eye, LogOut, UserRound } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/auth/session";
import { Logo } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { PlatformNav } from "./platform-nav";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "Platform console", template: "%s · Sanqo platform" },
  robots: { index: false, follow: false },
};

export default async function PlatformLayout({ children }: { children: React.ReactNode }) {
  const session = await requirePlatformAdmin();
  // Offer a way back to the workspace only when the admin also belongs to an active company.
  const hasCompany = session.organisations.some((o) => o.status === "active" && o.membership_status === "active");

  const footer = (
    <div className="space-y-3 text-sm text-cream">
      <p className="flex items-center gap-2">
        <UserRound className="h-4 w-4 shrink-0 text-mint" aria-hidden />
        <span className="min-w-0">
          <span className="block truncate font-medium">{session.fullName}</span>
          <span className="block truncate text-xs text-cream/70">{session.email}</span>
        </span>
      </p>
      {hasCompany && (
        <Link href="/dashboard" className="flex items-center gap-2 text-xs text-mint hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to my company workspace
        </Link>
      )}
      <form action="/auth/signout" method="post">
        <Button type="submit" variant="outline" size="sm" className="w-full border-white/20 bg-transparent text-cream hover:bg-white/10">
          <LogOut /> Sign out
        </Button>
      </form>
    </div>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[272px_1fr]">
      <aside className="hidden bg-brand-dark lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col">
        <div className="px-5 pb-3 pt-5">
          <Link href="/platform" aria-label="Sanqo platform console home"><Logo inverted /></Link>
          <p className="mt-3 inline-flex rounded-full bg-mint px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-brand-deep">
            Sanqo platform
          </p>
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-4"><PlatformNav variant="sidebar" /></div>
        <div className="border-t border-white/10 p-4">{footer}</div>
      </aside>

      <div className="flex min-w-0 flex-col">
        {/* Mobile header: brand, label and a scrolling section bar */}
        <header className="safe-top sticky top-0 z-30 bg-brand-dark lg:hidden">
          <div className="flex h-14 items-center justify-between gap-3 px-4">
            <Link href="/platform" aria-label="Sanqo platform console home"><Logo inverted compact /></Link>
            <span className="flex-1 truncate text-sm font-semibold text-cream">Sanqo platform</span>
            <form action="/auth/signout" method="post">
              <Button type="submit" variant="ghost" size="sm" className="text-cream hover:bg-white/10" aria-label="Sign out"><LogOut /></Button>
            </form>
          </div>
          <PlatformNav variant="bar" />
        </header>

        <div role="note" className="flex items-start gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950 sm:px-8">
          <Eye className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>You can see company metadata only. Every action is recorded and visible to the company.</p>
        </div>

        <main id="main" className="mx-auto w-full max-w-7xl flex-1 px-4 pb-12 pt-5 sm:px-6 lg:px-8 lg:pt-8">{children}</main>

        {/* Account links on small screens (the sidebar holds them on desktop) */}
        {hasCompany && (
          <div className="border-t bg-cream-deep px-4 py-3 text-sm lg:hidden">
            <Link href="/dashboard" className="inline-flex items-center gap-2 font-medium text-brand hover:underline">
              <ArrowLeft className="h-4 w-4" aria-hidden /> Back to my company workspace
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
