// Language: TypeScript (React) — settings overview
import Link from "next/link";
import { requireOrgSession } from "@/lib/auth/session";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/card";
import { visibleSections } from "./nav";

export const metadata = { title: "Company settings" };

export default async function SettingsHome() {
  const session = await requireOrgSession();
  const sections = visibleSections(session.permissions, session.features);
  return (
    <>
      <PageHeader title="Company settings" description={session.org.organisation.name} />
      <div className="grid gap-3 sm:grid-cols-2">
        {sections.map((s) => (
          <Link key={s.href} href={s.href} className="rounded-xl border bg-card p-4 shadow-sm transition hover:border-brand">
            <p className="flex items-center gap-2 font-semibold text-brand-dark">{s.label}
              {s.feature && !session.features[s.feature] && <Badge variant="secondary">Module off</Badge>}</p>
            <p className="mt-1 text-sm text-muted-foreground">{s.description}</p>
          </Link>
        ))}
      </div>
    </>
  );
}
