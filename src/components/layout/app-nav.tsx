"use client";
// Language: TypeScript (React) — sidebar (desktop), bottom bar + sheet (mobile), organisation switcher
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import {
  BarChart3, Bell, Building2, CalendarClock, Check, CheckCircle2, ChevronsUpDown, Files, HandCoins, Home, LayoutDashboard, Menu,
  PiggyBank, PlusCircle, Receipt, Settings, ShieldCheck, Wallet, X, type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { NavItem } from "@/lib/permissions";
import { switchOrganisation } from "@/app/(auth)/actions";

const ICONS: Record<string, LucideIcon> = { BarChart3, CalendarClock, CheckCircle2, Files, HandCoins, Home, PiggyBank, PlusCircle, Receipt, Settings, ShieldCheck, Wallet };

function isActive(pathname: string, href: string) {
  if (href === "/dashboard" || href === "/expenses") return pathname === href || (href === "/expenses" && /^\/expenses\/[0-9a-f-]{36}/.test(pathname));
  return pathname === href || pathname.startsWith(`${href}/`);
}

const SECTION_LABEL: Record<NavItem["section"], string | null> = { main: null, finance: "Finance & oversight", admin: "Administration" };

function NavLinks({ items, counts, onNavigate }: { items: NavItem[]; counts: Record<string, number>; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav className="space-y-6" aria-label="Main">
      {(["main", "finance", "admin"] as const).map((section) => {
        const list = items.filter((i) => i.section === section);
        if (!list.length) return null;
        return (
          <div key={section} className="space-y-1">
            {SECTION_LABEL[section] && <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-mint/80">{SECTION_LABEL[section]}</p>}
            {list.map((i) => {
              const Icon = ICONS[i.icon] ?? LayoutDashboard;
              const active = isActive(pathname, i.href);
              const count = counts[i.href];
              return (
                <Link key={i.href} href={i.href} onClick={onNavigate} aria-current={active ? "page" : undefined}
                  className={cn("flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
                    active ? "bg-mint text-brand-deep" : "text-cream/90 hover:bg-white/10 hover:text-white")}>
                  <Icon className="h-4 w-4" aria-hidden />
                  <span className="flex-1">{i.label}</span>
                  {count ? <span className={cn("rounded-full px-2 text-xs font-semibold", active ? "bg-brand-deep text-mint" : "bg-mint text-brand-deep")}
                    aria-label={`${count} waiting`}>{count}</span> : null}
                </Link>
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}

export function OrgSwitcher({ current, organisations }: { current: { id: string; name: string }; organisations: Array<{ id: string; name: string; status: string; membership_status: string }> }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const others = organisations.filter((o) => o.id !== current.id && o.status === "active" && o.membership_status === "active");
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="listbox"
        className="flex w-full items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-left text-sm text-cream hover:bg-white/10">
        <Building2 className="h-4 w-4 shrink-0 text-mint" aria-hidden />
        <span className="flex-1 truncate font-medium">{current.name}</span>
        <ChevronsUpDown className="h-4 w-4 opacity-70" aria-hidden />
        <span className="sr-only">Switch company</span>
      </button>
      {open && (
        <div className="absolute inset-x-0 z-50 mt-1 rounded-lg border bg-card p-1 text-sm text-foreground shadow-lg" role="listbox" aria-label="Companies">
          <div className="flex items-center gap-2 rounded-md px-2 py-2 font-medium"><Check className="h-4 w-4 text-brand" aria-hidden />{current.name}</div>
          <form ref={formRef} action={switchOrganisation}>
            <input type="hidden" name="next" value={pathname} />
            {others.map((o) => (
              <button key={o.id} type="submit" name="organisation_id" value={o.id} role="option" aria-selected={false}
                className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted">
                <span className="h-4 w-4" />{o.name}
              </button>
            ))}
          </form>
          <Link href="/onboarding" className="mt-1 block rounded-md border-t px-2 py-2 text-brand hover:bg-muted">+ Create another company</Link>
        </div>
      )}
    </div>
  );
}

export function Sidebar({ items, counts }: { items: NavItem[]; counts: Record<string, number> }) {
  return <NavLinks items={items} counts={counts} />;
}

export function NotificationBell({ unread, dark = false }: { unread: number; dark?: boolean }) {
  return (
    <Link href="/notifications" className={cn("relative inline-flex h-10 w-10 items-center justify-center rounded-full",
      dark ? "text-cream hover:bg-white/10" : "hover:bg-muted")}
      aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}>
      <Bell className="h-5 w-5" aria-hidden />
      {unread > 0 && <span className="absolute -right-0.5 -top-0.5 min-w-5 rounded-full bg-mint px-1 text-center text-[11px] font-bold leading-5 text-brand-deep">{unread > 99 ? "99+" : unread}</span>}
    </Link>
  );
}

export function MobileNav({ items, counts, header }: { items: NavItem[]; counts: Record<string, number>; header: React.ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const bar = items.filter((i) => i.mobile).slice(0, 4);
  return (
    <>
      <nav aria-label="Quick" className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t bg-card lg:hidden">
        <ul className="grid" style={{ gridTemplateColumns: `repeat(${bar.length + 1}, minmax(0, 1fr))` }}>
          {bar.map((i) => {
            const Icon = ICONS[i.icon] ?? LayoutDashboard;
            const active = isActive(pathname, i.href);
            const isNew = i.href === "/expenses/new";
            return (
              <li key={i.href}>
                <Link href={i.href} aria-current={active ? "page" : undefined}
                  className={cn("relative flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium", active ? "text-brand" : "text-muted-foreground")}>
                  <span className={cn("flex items-center justify-center", isNew && "h-9 w-9 rounded-full bg-brand text-white")}><Icon className="h-5 w-5" aria-hidden /></span>
                  <span>{i.short ?? i.label}</span>
                  {counts[i.href] ? <span className="absolute right-3 top-2 rounded-full bg-mint px-1.5 text-[10px] font-bold text-brand-deep">{counts[i.href]}</span> : null}
                </Link>
              </li>
            );
          })}
          <li>
            <button type="button" onClick={() => setOpen(true)} className="flex h-16 w-full flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground" aria-haspopup="dialog">
              <Menu className="h-5 w-5" aria-hidden /> More
            </button>
          </li>
        </ul>
      </nav>
      {open && (
        <div className="fixed inset-0 z-50 bg-brand-deep/50 lg:hidden" onClick={() => setOpen(false)}>
          <div className="safe-bottom absolute inset-x-0 bottom-0 max-h-[88dvh] overflow-y-auto rounded-t-2xl bg-brand-dark p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex-1">{header}</div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close menu" className="rounded p-2 text-cream"><X className="h-5 w-5" /></button>
            </div>
            <NavLinks items={items} counts={counts} onNavigate={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}
