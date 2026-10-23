// Language: TypeScript (React) — one person's membership: job details, manager, cost centre,
// roles and access status. Editing needs members.manage; people holding privileged roles can
// only be changed by a Company Admin (members.manage_privileged) — the database enforces both.
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ShieldAlert } from "lucide-react";
import { requirePermission, has } from "@/lib/auth/session";
import { UUID_RE } from "@/lib/actions";
import { formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { KeyValue } from "@/components/ui/misc";
import { grantableCodes, loadMember, loadMembers, loadRoles, loadStructure, STATUS_LABEL } from "../data";
import { DetailsForm, RolesForm, StatusForm } from "./forms";

export const metadata = { title: "Person" };

export default async function MemberPage({ params }: { params: Promise<{ userId: string }> }) {
  const session = await requirePermission("members.view", "members.invite", "members.manage");
  const { userId } = await params;
  if (!UUID_RE.test(userId)) notFound();
  const orgId = session.org.organisation.id;

  const [member, { members }, roles, structure] = await Promise.all([
    loadMember(orgId, userId), loadMembers(orgId), loadRoles(), loadStructure(),
  ]);
  if (!member) notFound();

  const tz = session.org.settings.timezone;
  const readOnly = session.org.access_state !== "full";
  const isSelf = member.user_id === session.userId;
  const canManagePrivileged = has(session, "members.manage_privileged");
  const targetPrivileged = member.roles.some((r) => r.is_privileged);
  // Mirrors app.target_member: changing a privileged person needs members.manage_privileged.
  const lockedByPrivilege = targetPrivileged && !canManagePrivileged;
  const canEdit = has(session, "members.manage") && !readOnly && !lockedByPrivilege;
  const canSeeRoles = has(session, "members.view");

  const grantable = grantableCodes(roles, session.org.roles.map((r) => r.code), canManagePrivileged);
  const heldCodes = new Set(member.roles.map((r) => r.code));
  const names = new Map(members.map((m) => [m.user_id, m.name]));

  // Option lists: active entries plus whatever is currently selected (even if since deactivated).
  const departments = structure.departments.filter((d) => d.is_active || d.id === member.department_id)
    .map((d) => ({ id: d.id, name: d.is_active ? d.name : `${d.name} (inactive)` }));
  const costCentres = structure.costCentres.filter((c) => c.is_active || c.id === member.cost_centre_id)
    .map((c) => ({ id: c.id, name: `${c.code} · ${c.name}${c.is_active ? "" : " (inactive)"}` }));
  const managers = members.filter((m) => m.user_id !== member.user_id && (m.status === "active" || m.user_id === member.manager_user_id))
    .map((m) => ({ id: m.user_id, name: m.status === "active" ? m.name : `${m.name} (no longer active — choose someone else)` }));

  const st = STATUS_LABEL[member.status];
  let editNote: string | null = null;
  if (!has(session, "members.manage")) editNote = "You can view this person but not change them. Ask a Company Admin if something needs updating.";
  else if (readOnly) editNote = "Your company is in read-only mode because the subscription is not active, so changes are switched off.";
  else if (lockedByPrivilege) editNote = "This person holds a privileged role (Company Admin, Finance Admin or Auditor). Only a Company Admin can change them.";

  return (
    <div className="space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link href="/settings/members"><ArrowLeft /> All people</Link></Button>
      <PageHeader title={member.name} description={member.email} />

      {editNote && <Alert variant={lockedByPrivilege ? "warning" : "info"}>{editNote}</Alert>}

      <Card>
        <CardHeader className="flex-row flex-wrap items-center gap-2">
          <CardTitle className="mr-auto">Overview</CardTitle>
          <Badge variant={st.variant}>{st.label}</Badge>
        </CardHeader>
        <CardContent>
          <KeyValue items={[
            ["Email", member.email || "—"],
            ["Roles", canSeeRoles && member.roles.length
              ? <span key="r" className="flex flex-wrap gap-1">{member.roles.map((r) => <Badge key={r.code} variant="secondary">{roles.find((x) => x.code === r.code)?.name ?? r.name}</Badge>)}</span>
              : "—"],
            ["Manager", member.manager_user_id ? names.get(member.manager_user_id) ?? "—" : "—"],
            ["Joined", formatDateTime(member.joined_at, tz)],
            ["Status last changed", formatDateTime(member.status_changed_at, tz)],
          ]} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Job details</CardTitle>
          <CardDescription>Used to route approvals and pre-fill expense coding.</CardDescription>
        </CardHeader>
        <CardContent>
          <DetailsForm userId={member.user_id} disabled={!canEdit} departments={departments} managers={managers} costCentres={costCentres}
            values={{ job_title: member.job_title ?? "", department_id: member.department_id ?? "", manager_user_id: member.manager_user_id ?? "",
                      cost_centre_id: member.cost_centre_id ?? "", employee_number: member.employee_number ?? "" }} />
        </CardContent>
      </Card>

      {canSeeRoles && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><ShieldAlert className="h-5 w-5 text-brand" aria-hidden /> Roles</CardTitle>
            <CardDescription>
              Roles decide what this person can do. Company Admin, Finance Admin and Auditor are privileged: they only take effect
              after the person signs in with two-step verification, and only a Company Admin can grant or remove them.
              The company must always keep at least one active Company Admin.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <RolesForm key={[...heldCodes].sort().join(",")} userId={member.user_id} disabled={!canEdit}
              roles={roles.map((r) => ({ code: r.code, name: r.name, description: r.description, is_privileged: r.is_privileged,
                                         grantable: grantable.has(r.code), held: heldCodes.has(r.code) }))} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Access</CardTitle>
          <CardDescription>Suspend or deactivate someone who should no longer use Sanqo Expense for this company. Their records are kept.</CardDescription>
        </CardHeader>
        <CardContent>
          {isSelf ? (
            <p className="text-sm text-muted-foreground">You cannot change your own status. To leave the company, use My account.</p>
          ) : (
            <StatusForm key={member.status} userId={member.user_id} current={member.status} disabled={!canEdit} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
