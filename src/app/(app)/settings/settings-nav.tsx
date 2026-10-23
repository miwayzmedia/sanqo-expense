"use client";
// Language: TypeScript (React) — settings section links (horizontal scroll on mobile)
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export function SettingsNav({ sections }: { sections: Array<{ href: string; label: string }> }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings" className="-mx-4 overflow-x-auto px-4 lg:mx-0 lg:px-0">
      <ul className="flex gap-1 lg:flex-col">
        <li><Link href="/settings" aria-current={pathname === "/settings" ? "page" : undefined}
          className={cn("block whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium", pathname === "/settings" ? "bg-mint-soft text-brand-dark" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>Overview</Link></li>
        {sections.map((s) => {
          const active = pathname === s.href || pathname.startsWith(`${s.href}/`);
          return (
            <li key={s.href}><Link href={s.href} aria-current={active ? "page" : undefined}
              className={cn("block whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium", active ? "bg-mint-soft text-brand-dark" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>{s.label}</Link></li>
          );
        })}
      </ul>
    </nav>
  );
}
