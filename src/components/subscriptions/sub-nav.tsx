"use client";
// Language: TypeScript (React) — section tabs for Subscriptions & renewals (horizontal scroll on mobile)
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/subscriptions", label: "Overview" },
  { href: "/subscriptions/list", label: "All subscriptions" },
  { href: "/subscriptions/calendar", label: "Renewal calendar" },
  { href: "/subscriptions/upcoming", label: "Upcoming" },
  { href: "/subscriptions/suppliers", label: "Suppliers" },
  { href: "/subscriptions/insights", label: "Insights" },
];

export function SubscriptionNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Subscriptions" className="-mx-4 mb-6 overflow-x-auto border-b px-4 lg:mx-0 lg:px-0">
      <ul className="flex gap-1">
        {TABS.map((t) => {
          const active = t.href === "/subscriptions" ? pathname === t.href : pathname.startsWith(t.href);
          return (
            <li key={t.href}>
              <Link href={t.href} aria-current={active ? "page" : undefined}
                className={cn("-mb-px block whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium",
                  active ? "border-brand text-brand-dark" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
