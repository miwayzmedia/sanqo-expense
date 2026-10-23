"use client";
// Language: TypeScript (React) — navigation for the Sanqo platform console: a vertical list in
// the desktop sidebar and a horizontally scrolling bar on small screens.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Building2, LayoutDashboard, ScrollText, ShieldCheck, ToggleRight, Tags, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const ITEMS: Array<{ href: string; label: string; icon: LucideIcon }> = [
  { href: "/platform", label: "Overview", icon: LayoutDashboard },
  { href: "/platform/organisations", label: "Organisations", icon: Building2 },
  { href: "/platform/plans", label: "Plans", icon: Tags },
  { href: "/platform/features", label: "Features", icon: ToggleRight },
  { href: "/platform/admins", label: "Admins & settings", icon: ShieldCheck },
  { href: "/platform/audit", label: "Audit", icon: ScrollText },
];

// Overview is active only on its own path; other sections include their sub-pages.
function isActive(pathname: string, href: string) {
  return href === "/platform" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

export function PlatformNav({ variant }: { variant: "sidebar" | "bar" }) {
  const pathname = usePathname();
  if (variant === "bar") {
    return (
      <nav aria-label="Platform" className="overflow-x-auto px-3 pb-2">
        <ul className="flex gap-1">
          {ITEMS.map((i) => {
            const active = isActive(pathname, i.href);
            return (
              <li key={i.href}>
                <Link href={i.href} aria-current={active ? "page" : undefined}
                  className={cn("block whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium",
                    active ? "bg-mint text-brand-deep" : "text-cream/90 hover:bg-white/10")}>{i.label}</Link>
              </li>
            );
          })}
        </ul>
      </nav>
    );
  }
  return (
    <nav aria-label="Platform" className="space-y-1">
      {ITEMS.map((i) => {
        const active = isActive(pathname, i.href);
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined}
            className={cn("flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
              active ? "bg-mint text-brand-deep" : "text-cream/90 hover:bg-white/10 hover:text-white")}>
            <i.icon className="h-4 w-4" aria-hidden />
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
