// Language: TypeScript (React) — Roles & permissions: a matrix of what each built-in role can do,
// plus the company's custom roles (create/edit/delete when the custom_roles module is on and the
// user holds roles.manage). With the module off, custom roles stay listed read-only and keep working.
import Link from "next/link";
import { Check, KeyRound, Minus } from "lucide-react";
import { featureOn, has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { ROLE_LABELS, SYSTEM_ROLES } from "@/lib/permissions";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DeleteRoleButton, RoleEditorDialog, type PermissionGroup } from "./role-editor";

export const metadata = { title: "Roles & permissions" };

interface RoleRow {
  id: string; organisation_id: string | null; code: string; name: string; description: string | null;
  is_privileged: boolean; is_system: boolean; rank: number;
}
interface PermissionRow { code: string; description: string; feature_code: string | null }

// Permission codes are "<area>.<action>"; group them by area for display.
const AREA_LABELS: Record<string, string> = {
  org: "Company", members: "People", roles: "Roles", structure: "Structure", catalog: "Categories", expenses: "Expenses",
  duplicates: "Duplicates", policies: "Policies", workflows: "Workflows", mileage: "Mileage", fx: "Exchange rates",
  reimbursements: "Reimbursements", budgets: "Budgets", reports: "Reports",
};

function groupPermissions<T extends { code: string }>(perms: T[]): Array<{ area: string; label: string; items: T[] }> {
  const groups = new Map<string, T[]>();
  for (const p of perms) {
    const area = p.code.split(".")[0];
    groups.set(area, [...(groups.get(area) ?? []), p]);
  }
  return [...groups.entries()].map(([area, items]) => ({ area, label: AREA_LABELS[area] ?? area, items }));
}

export default async function RolesPage() {
  const session = await requirePermission("members.manage", "roles.manage");
  const supabase = await createClient();
  const canSeeHolders = has(session, "members.view");

  const [{ data: rolesData }, { data: permsData }, { data: featuresData }, holdersRes] = await Promise.all([
    // RLS: system roles (organisation_id null) and this company's custom roles only.
    supabase.from("roles").select("id, organisation_id, code, name, description, is_privileged, is_system, rank").order("rank", { ascending: false }),
    supabase.from("permissions").select("code, description, feature_code").order("code"),
    supabase.from("features").select("code, name"),
    canSeeHolders ? supabase.from("member_roles").select("role_id") : Promise.resolve({ data: null }),
  ]);
  const roles = (rolesData ?? []) as RoleRow[];
  const permissions = (permsData ?? []) as PermissionRow[];
  const featureNames = new Map(((featuresData ?? []) as Array<{ code: string; name: string }>).map((f) => [f.code, f.name]));

  const roleIds = roles.map((r) => r.id);
  const { data: rpData } = roleIds.length
    ? await supabase.from("role_permissions").select("role_id, permission_code").in("role_id", roleIds)
    : { data: [] };
  const permsByRole = new Map<string, Set<string>>();
  for (const rp of (rpData ?? []) as Array<{ role_id: string; permission_code: string }>) {
    if (!permsByRole.has(rp.role_id)) permsByRole.set(rp.role_id, new Set());
    permsByRole.get(rp.role_id)!.add(rp.permission_code);
  }
  // Number of people per role (only shown when the viewer can see role assignments).
  const holders = new Map<string, number>();
  for (const mr of (holdersRes.data ?? []) as Array<{ role_id: string }>) holders.set(mr.role_id, (holders.get(mr.role_id) ?? 0) + 1);

  const systemRoles = SYSTEM_ROLES.slice().reverse().map((code) => roles.find((r) => r.is_system && r.code === code)).filter((r): r is RoleRow => Boolean(r));
  const customRoles = roles.filter((r) => !r.is_system && r.organisation_id).sort((a, b) => a.name.localeCompare(b.name));

  const moduleOn = featureOn(session, "custom_roles");
  const readOnly = session.org.access_state !== "full";
  const canManage = moduleOn && has(session, "roles.manage") && !readOnly;

  const groups: PermissionGroup[] = groupPermissions(permissions).map((g) => ({
    label: g.label,
    items: g.items.map((p) => ({ code: p.code, description: p.description, held: (session.permissions as ReadonlySet<string>).has(p.code),
      module: p.feature_code ? featureNames.get(p.feature_code) ?? p.feature_code : null })),
  }));

  return (
    <div className="space-y-6">
      <PageHeader title="Roles & permissions" description="What each role can do. Assign roles to people under People."
        actions={canManage ? <RoleEditorDialog role={null} groups={groups} /> : undefined} />

      {readOnly && (
        <Alert variant="warning">Your company is in read-only mode because the subscription is not active, so roles cannot be changed.</Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Built-in roles</CardTitle>
          <CardDescription>
            These roles are the same in every company and cannot be edited. Company Admin, Finance Admin and Auditor are privileged:
            they require two-step verification, and only a Company Admin can grant or remove them.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ul className="grid gap-3 sm:grid-cols-2">
            {systemRoles.map((r) => (
              <li key={r.id} className="rounded-lg border bg-cream p-3 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-semibold text-brand-dark">
                  {ROLE_LABELS[r.code] ?? r.name}
                  {r.is_privileged && <Badge variant="warning">Privileged</Badge>}
                  {canSeeHolders && <Badge variant="secondary">{holders.get(r.id) ?? 0} {holders.get(r.id) === 1 ? "person" : "people"}</Badge>}
                </p>
                {r.description && <p className="mt-1 text-muted-foreground">{r.description}</p>}
              </li>
            ))}
          </ul>
          <Table>
            <caption className="sr-only">Permissions held by each built-in role</caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Permission</TableHead>
                {systemRoles.map((r) => <TableHead key={r.id} scope="col" className="text-center">{ROLE_LABELS[r.code] ?? r.name}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {groupPermissions(permissions).map((g) => [
                <TableRow key={`g-${g.area}`} className="bg-muted/30 hover:bg-muted/30">
                  <TableCell colSpan={systemRoles.length + 1} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</TableCell>
                </TableRow>,
                ...g.items.map((p) => (
                  <TableRow key={p.code}>
                    <TableCell className="min-w-[14rem]">
                      {p.description}
                      {p.feature_code && <Badge variant="secondary" className="ml-2">{featureNames.get(p.feature_code) ?? p.feature_code}</Badge>}
                    </TableCell>
                    {systemRoles.map((r) => {
                      const yes = permsByRole.get(r.id)?.has(p.code) ?? false;
                      return (
                        <TableCell key={r.id} className="text-center">
                          {yes ? <Check className="mx-auto h-4 w-4 text-brand" aria-label="Yes" /> : <Minus className="mx-auto h-4 w-4 text-muted-foreground/50" aria-label="No" />}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                )),
              ])}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <section aria-labelledby="custom-roles-title" className="space-y-3">
        <h2 id="custom-roles-title" className="text-lg font-semibold">Custom roles</h2>
        {!moduleOn && (
          <Alert variant="info">
            The Custom roles module is switched off or not included in your plan. Existing custom roles keep working — nobody loses
            access — but they cannot be created or edited.
            {has(session, "org.manage_features") && <> Switch the module on under <Link href="/settings/features" className="font-medium underline">Features</Link>.</>}
          </Alert>
        )}
        {moduleOn && !has(session, "roles.manage") && (
          <Alert variant="info">You can view custom roles, but only people with permission to manage roles can change them.</Alert>
        )}
        {customRoles.length === 0 ? (
          <EmptyState icon={KeyRound} title="No custom roles yet">
            {canManage ? "Create a role from fine-grained permissions when the built-in roles do not fit." : "Your company only uses the built-in roles."}
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {customRoles.map((r) => {
              const perms = [...(permsByRole.get(r.id) ?? [])].sort();
              const count = canSeeHolders ? holders.get(r.id) ?? 0 : null;
              return (
                <li key={r.id}>
                  <Card>
                    <CardHeader className="flex-row flex-wrap items-start gap-2">
                      <div className="mr-auto min-w-0">
                        <CardTitle className="flex flex-wrap items-center gap-2">
                          {r.name}
                          <span className="font-mono text-xs font-normal text-muted-foreground">{r.code}</span>
                          {r.is_privileged && <Badge variant="warning">Privileged</Badge>}
                          {count !== null && <Badge variant="secondary">{count} {count === 1 ? "person" : "people"}</Badge>}
                        </CardTitle>
                        {r.description && <CardDescription className="mt-1">{r.description}</CardDescription>}
                      </div>
                      {canManage && (
                        <div className="flex gap-1">
                          <RoleEditorDialog role={{ id: r.id, code: r.code, name: r.name, description: r.description, permissions: perms }} groups={groups} />
                          <DeleteRoleButton id={r.id} name={r.name} holders={count} />
                        </div>
                      )}
                    </CardHeader>
                    <CardContent>
                      {perms.length === 0 ? <p className="text-sm text-muted-foreground">No permissions.</p> : (
                        <ul className="flex flex-wrap gap-1" aria-label={`Permissions of ${r.name}`}>
                          {perms.map((p) => (
                            <li key={p}><Badge variant="outline" title={p}>{permissions.find((x) => x.code === p)?.description ?? p}</Badge></li>
                          ))}
                        </ul>
                      )}
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
