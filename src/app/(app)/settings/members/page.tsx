// Language: TypeScript (React) — People settings: member directory with filters, pending
// invitations (resend/revoke) and the invite dialog. Reads run under RLS; changes go through
// Server Actions that call SECURITY DEFINER database functions.
import Link from "next/link";
import { MailQuestion, Users } from "lucide-react";
import { requirePermission, has } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/misc";
import { grantableCodes, loadMembers, loadRoles, loadStructure, STATUS_LABEL, type Member } from "./data";
import { InvitationActions, InviteDialog } from "./invitations";

export const metadata = { title: "People" };

interface InvitationRow {
  id: string; email: string; full_name: string | null; role_codes: string[]; expires_at: string;
  accepted_at: string | null; revoked_at: string | null; created_at: string;
}

const STATUS_FILTERS: Array<[string, string]> = [
  ["", "Active and suspended"], ["active", "Active"], ["suspended", "Suspended"], ["deactivated", "Deactivated"], ["all", "Everyone"],
];

/** Kept outside the component so render stays pure. */
function isExpired(iso: string): boolean {
  return new Date(iso).getTime() <= Date.now();
}

function matchesStatus(m: Member, filter: string): boolean {
  if (filter === "all") return true;
  if (filter === "") return m.status === "active" || m.status === "suspended" || m.status === "invited";
  return m.status === filter;
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("members.view", "members.invite", "members.manage");
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const statusFilter = STATUS_FILTERS.some(([v]) => v === one("status")) ? one("status") : "";
  const q = one("q").slice(0, 100).toLowerCase();

  const canInvite = has(session, "members.invite");
  const canSeeRoles = has(session, "members.view");
  const readOnly = session.org.access_state !== "full";
  const tz = session.org.settings.timezone;
  const supabase = await createClient();

  const [{ members, error }, roles, structure, invitations] = await Promise.all([
    loadMembers(session.org.organisation.id),
    loadRoles(),
    loadStructure(),
    canInvite
      ? supabase.from("invitations").select("id, email, full_name, role_codes, expires_at, accepted_at, revoked_at, created_at")
          .order("created_at", { ascending: false }).limit(100)
      : Promise.resolve({ data: [] as InvitationRow[] }),
  ]);

  // Lookups for names shown in the table.
  const names = new Map(members.map((m) => [m.user_id, m.name]));
  const deptNames = new Map(structure.departments.map((d) => [d.id, d.name]));
  const ccNames = new Map(structure.costCentres.map((c) => [c.id, `${c.code} · ${c.name}`]));
  const roleNames = new Map(roles.map((r) => [r.code, r.name]));

  const rows = members.filter((m) => matchesStatus(m, statusFilter))
    .filter((m) => !q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q) || (m.job_title ?? "").toLowerCase().includes(q));

  const invs = (invitations.data ?? []) as InvitationRow[];
  const open = invs.filter((i) => !i.accepted_at && !i.revoked_at);
  const closed = invs.filter((i) => i.accepted_at || i.revoked_at).slice(0, 20);

  const grantable = grantableCodes(roles, session.org.roles.map((r) => r.code), has(session, "members.manage_privileged"));
  const rolePicks = roles.map((r) => ({ code: r.code, name: r.name, description: r.description, is_privileged: r.is_privileged, grantable: grantable.has(r.code) }));
  const activePeople = members.filter((m) => m.status === "active").map((m) => ({ id: m.user_id, name: m.name }));
  const activeDepts = structure.departments.filter((d) => d.is_active).map((d) => ({ id: d.id, name: d.name }));

  return (
    <div className="space-y-6">
      <PageHeader title="People" description="Everyone in your company, their managers, roles and access."
        actions={canInvite ? <InviteDialog roles={rolePicks} departments={activeDepts} people={activePeople}
          disabled={readOnly} disabledReason="Your company is read-only, so new people cannot be invited." /> : undefined} />

      {readOnly && (
        <Alert variant="warning">
          Your company is in read-only mode because the subscription is not active. You can view people, but invitations and
          changes are switched off until the subscription is renewed under Plan &amp; billing.
        </Alert>
      )}
      <Alert variant="info">
        Company Admin, Finance Admin and Auditor are privileged roles: people holding them must use two-step verification
        before their privileges work. Only a Company Admin can grant, remove or change someone with a privileged role.
      </Alert>

      {canInvite && (
        <Card>
          <CardHeader>
            <CardTitle>Pending invitations</CardTitle>
            <CardDescription>Invitations expire after 7 days. Resending creates a new link and extends the expiry.</CardDescription>
          </CardHeader>
          <CardContent>
            {open.length === 0 ? (
              <EmptyState icon={MailQuestion} title="No pending invitations">Use &ldquo;Invite people&rdquo; to add colleagues.</EmptyState>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Email</TableHead>
                    <TableHead className="hidden md:table-cell">Roles</TableHead>
                    <TableHead>Expires</TableHead>
                    <TableHead><span className="sr-only">Actions</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {open.map((i) => (
                    <TableRow key={i.id}>
                      <TableCell>
                        <p className="font-medium break-all">{i.email}</p>
                        {i.full_name && <p className="text-xs text-muted-foreground">{i.full_name}</p>}
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <span className="flex flex-wrap gap-1">{i.role_codes.map((c) => <Badge key={c} variant="secondary">{roleNames.get(c) ?? c}</Badge>)}</span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {isExpired(i.expires_at) ? <Badge variant="warning">Expired</Badge> : formatDateTime(i.expires_at, tz)}
                      </TableCell>
                      <TableCell><InvitationActions id={i.id} email={i.email} disabled={readOnly} /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {closed.length > 0 && (
              <details className="mt-4 text-sm">
                <summary className="cursor-pointer font-medium text-brand-dark">Recent accepted and revoked invitations</summary>
                <ul className="mt-2 space-y-1">
                  {closed.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center gap-2">
                      <span className="break-all">{i.email}</span>
                      {i.accepted_at
                        ? <Badge variant="success">Accepted {formatDateTime(i.accepted_at, tz)}</Badge>
                        : <Badge variant="secondary">Revoked {formatDateTime(i.revoked_at, tz)}</Badge>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </CardContent>
        </Card>
      )}

      <section aria-labelledby="directory-title" className="space-y-4">
        <h2 id="directory-title" className="text-lg font-semibold">Directory</h2>
        {/* GET form: filters live in the URL and work without JavaScript. */}
        <form role="search" aria-label="Filter people" className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-[1fr_220px_auto]">
          <div className="space-y-1">
            <Label htmlFor="f-q" className="text-xs">Search</Label>
            <Input id="f-q" name="q" type="search" defaultValue={one("q")} placeholder="Name, email or job title" className="h-9" maxLength={100} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="f-status" className="text-xs">Status</Label>
            <NativeSelect id="f-status" name="status" defaultValue={statusFilter} className="h-9">
              {STATUS_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </NativeSelect>
          </div>
          <div className="flex items-end gap-2">
            <Button type="submit" size="sm">Apply</Button>
            <Button asChild size="sm" variant="ghost"><Link href="/settings/members">Reset</Link></Button>
          </div>
        </form>

        {error && <Alert variant="destructive">We could not load the people directory. Please refresh the page.</Alert>}
        {!error && rows.length === 0 ? (
          <EmptyState icon={Users} title={members.length === 0 ? "No people yet" : "Nobody matches these filters"}>
            {members.length === 0 ? "Invite your colleagues to get started." : "Try a different search or status."}
          </EmptyState>
        ) : !error && (
          <div className="rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Person</TableHead>
                  {canSeeRoles && <TableHead>Roles</TableHead>}
                  <TableHead className="hidden lg:table-cell">Manager</TableHead>
                  <TableHead className="hidden md:table-cell">Department</TableHead>
                  <TableHead className="hidden xl:table-cell">Cost centre</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((m) => {
                  const st = STATUS_LABEL[m.status];
                  return (
                    <TableRow key={m.id}>
                      <TableCell className="min-w-[12rem]">
                        <Link href={`/settings/members/${m.user_id}`} className="font-medium text-brand-dark hover:underline">
                          {m.name}{m.user_id === session.userId && <span className="font-normal text-muted-foreground"> (you)</span>}
                        </Link>
                        <p className="break-all text-xs text-muted-foreground">{m.email}{m.job_title ? ` · ${m.job_title}` : ""}</p>
                      </TableCell>
                      {canSeeRoles && (
                        <TableCell>
                          <span className="flex flex-wrap gap-1">
                            {m.roles.length === 0 ? <span className="text-muted-foreground">—</span> : m.roles.map((r) => (
                              <Badge key={r.code} variant={r.is_privileged ? "default" : "secondary"}>{roleNames.get(r.code) ?? r.name}</Badge>
                            ))}
                          </span>
                        </TableCell>
                      )}
                      <TableCell className="hidden lg:table-cell">{m.manager_user_id ? names.get(m.manager_user_id) ?? "—" : "—"}</TableCell>
                      <TableCell className="hidden md:table-cell">{m.department_id ? deptNames.get(m.department_id) ?? "—" : "—"}</TableCell>
                      <TableCell className="hidden xl:table-cell">{m.cost_centre_id ? ccNames.get(m.cost_centre_id) ?? "—" : "—"}</TableCell>
                      <TableCell><Badge variant={st.variant}>{st.label}</Badge></TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">Showing {rows.length} of {members.length} people. Select a name to edit their details, roles or access.</p>
      </section>
    </div>
  );
}
