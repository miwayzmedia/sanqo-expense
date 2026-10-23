// Language: TypeScript (React) — notification centre
import Link from "next/link";
import { Bell } from "lucide-react";
import { requireOrgSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/ui/misc";
import { MarkAllRead } from "./mark-read";

export const metadata = { title: "Notifications" };

export default async function NotificationsPage() {
  const session = await requireOrgSession();
  const supabase = await createClient();
  const { data } = await supabase.from("notifications").select("id, type, title, body, link, read_at, created_at").order("created_at", { ascending: false }).limit(100);
  const rows = (data ?? []) as Array<{ id: string; type: string; title: string; body: string | null; link: string | null; read_at: string | null; created_at: string }>;
  const unread = rows.filter((r) => !r.read_at).length;
  return (
    <>
      <PageHeader title="Notifications" description={unread ? `${unread} unread` : "You're up to date"} actions={unread > 0 ? <MarkAllRead /> : undefined} />
      {rows.length === 0 ? <EmptyState icon={Bell} title="No notifications yet">Approvals, decisions and payments will appear here.</EmptyState> : (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card">
          {rows.map((n) => (
            <li key={n.id} className={n.read_at ? "p-4" : "bg-mint-soft/50 p-4"}>
              <div className="flex items-start gap-3">
                {!n.read_at && <><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand" aria-hidden /><span className="sr-only">Unread:</span></>}
                <div className="min-w-0 flex-1">
                  {n.link ? <Link href={n.link} className="font-medium hover:underline">{n.title}</Link> : <p className="font-medium">{n.title}</p>}
                  {n.body && <p className="mt-0.5 whitespace-pre-wrap text-sm text-muted-foreground">{n.body}</p>}
                  <p className="mt-1 text-xs text-muted-foreground">{formatDateTime(n.created_at, session.org.settings.timezone)}</p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
