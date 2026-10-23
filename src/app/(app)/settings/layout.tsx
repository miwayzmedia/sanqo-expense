// Language: TypeScript (React) — company settings shell with section navigation
import { requireOrgSession } from "@/lib/auth/session";
import { redirect } from "next/navigation";
import { visibleSections } from "./nav";
import { SettingsNav } from "./settings-nav";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const session = await requireOrgSession();
  const sections = visibleSections(session.permissions, session.features);
  if (sections.length === 0) redirect("/dashboard?denied=1");
  return (
    <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
      <SettingsNav sections={sections.map((s) => ({ href: s.href, label: s.label }))} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
