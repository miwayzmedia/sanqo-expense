"use server";
// Language: TypeScript — Server Actions for company structure (departments, cost centres, projects).
// Each form is validated with zod, then passed to the matching SECURITY DEFINER function
// (upsert_department / upsert_cost_centre / upsert_project), which re-checks structure.manage,
// the writable state and (for projects) the projects module. There are no hard deletes:
// records are activated or deactivated so historical expenses keep their coding.
import { z } from "zod";
import { bool, callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

const PATH = "/settings/structure";
// Other screens show these lists (People, budgets, expense forms), so refresh them too.
const REVALIDATE = [PATH, "/settings/members", "/budgets"];

const fail = (error: string): ActionState => ({ ok: false, error, at: Date.now() });
const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Please check the form";

const idField = z.union([z.literal(""), z.string().regex(UUID_RE, "Invalid record")]);
const codeField = z.string().regex(/^[A-Za-z0-9._-]{1,30}$/, "Code: 1–30 letters, numbers, dots, hyphens or underscores");
const dateField = z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date")]);

// ---------------------------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------------------------
const departmentSchema = z.object({
  id: idField,
  name: z.string().min(1, "Enter a department name").max(120, "Department name is too long (120 characters)"),
});

export async function saveDepartment(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requirePermission("structure.manage");
  const parsed = departmentSchema.safeParse({ id: str(fd, "id"), name: str(fd, "name") });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  return callRpc("upsert_department", { p_id: v.id || null, p_name: v.name, p_is_active: v.id ? bool(fd, "is_active") : true },
    { revalidate: REVALIDATE, success: v.id ? "Department updated" : "Department added" });
}

// ---------------------------------------------------------------------------------------------
// Cost centres
// ---------------------------------------------------------------------------------------------
const costCentreSchema = z.object({
  id: idField,
  code: codeField,
  name: z.string().min(1, "Enter a cost centre name").max(120, "Cost centre name is too long (120 characters)"),
  owner: z.union([z.literal(""), z.string().regex(UUID_RE, "Choose an owner from the list")]),
});

export async function saveCostCentre(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requirePermission("structure.manage");
  const parsed = costCentreSchema.safeParse({ id: str(fd, "id"), code: str(fd, "code"), name: str(fd, "name"), owner: str(fd, "owner_user_id") });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  return callRpc("upsert_cost_centre", {
    p_id: v.id || null, p_code: v.code, p_name: v.name, p_owner_user_id: v.owner || null,
    p_is_active: v.id ? bool(fd, "is_active") : true,
  }, { revalidate: REVALIDATE, success: v.id ? "Cost centre updated" : "Cost centre added" });
}

// ---------------------------------------------------------------------------------------------
// Projects (optional module: projects — the database refuses saves while it is off)
// ---------------------------------------------------------------------------------------------
const projectSchema = z.object({
  id: idField,
  code: codeField,
  name: z.string().min(1, "Enter a project name").max(160, "Project name is too long (160 characters)"),
  client_name: z.string().max(160, "Client name is too long (160 characters)"),
  cost_centre_id: z.union([z.literal(""), z.string().regex(UUID_RE, "Choose a cost centre from the list")]),
  starts_on: dateField,
  ends_on: dateField,
}).refine((v) => !v.starts_on || !v.ends_on || v.ends_on >= v.starts_on, "The end date must be on or after the start date");

export async function saveProject(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requirePermission("structure.manage");
  const parsed = projectSchema.safeParse({
    id: str(fd, "id"), code: str(fd, "code"), name: str(fd, "name"), client_name: str(fd, "client_name"),
    cost_centre_id: str(fd, "cost_centre_id"), starts_on: str(fd, "starts_on"), ends_on: str(fd, "ends_on"),
  });
  if (!parsed.success) return fail(firstIssue(parsed.error));
  const v = parsed.data;
  return callRpc("upsert_project", {
    p_id: v.id || null,
    p: {
      code: v.code, name: v.name, client_name: v.client_name, cost_centre_id: v.cost_centre_id,
      is_billable: bool(fd, "is_billable"), is_active: v.id ? bool(fd, "is_active") : true,
      starts_on: v.starts_on, ends_on: v.ends_on,
    },
  }, { revalidate: REVALIDATE, success: v.id ? "Project updated" : "Project added" });
}

// ---------------------------------------------------------------------------------------------
// Activate / deactivate. The upsert functions overwrite every field, so the current values are
// re-read on the server (under RLS) rather than trusted from the browser.
// ---------------------------------------------------------------------------------------------
const toggleSchema = z.object({ kind: z.enum(["department", "cost_centre", "project"]), id: z.string().regex(UUID_RE), active: z.boolean() });

export async function setStructureActive(kind: string, id: string, active: boolean): Promise<ActionState> {
  await requirePermission("structure.manage");
  const parsed = toggleSchema.safeParse({ kind, id, active });
  if (!parsed.success) return fail("Invalid request");
  const v = parsed.data;
  const supabase = await createClient();
  const verb = v.active ? "activated" : "deactivated";

  if (v.kind === "department") {
    const { data } = await supabase.from("departments").select("name").eq("id", v.id).maybeSingle();
    if (!data) return fail("Department not found");
    return callRpc("upsert_department", { p_id: v.id, p_name: data.name, p_is_active: v.active },
      { revalidate: REVALIDATE, success: `Department ${verb}` });
  }
  if (v.kind === "cost_centre") {
    const { data } = await supabase.from("cost_centres").select("code, name, owner_user_id").eq("id", v.id).maybeSingle();
    if (!data) return fail("Cost centre not found");
    return callRpc("upsert_cost_centre", {
      p_id: v.id, p_code: data.code, p_name: data.name, p_owner_user_id: data.owner_user_id, p_is_active: v.active,
    }, { revalidate: REVALIDATE, success: `Cost centre ${verb}` });
  }
  const { data } = await supabase.from("projects")
    .select("code, name, client_name, cost_centre_id, is_billable, starts_on, ends_on").eq("id", v.id).maybeSingle();
  if (!data) return fail("Project not found");
  return callRpc("upsert_project", {
    p_id: v.id,
    p: {
      code: data.code, name: data.name, client_name: data.client_name ?? "", cost_centre_id: data.cost_centre_id ?? "",
      is_billable: data.is_billable, is_active: v.active, starts_on: data.starts_on ?? "", ends_on: data.ends_on ?? "",
    },
  }, { revalidate: REVALIDATE, success: `Project ${verb}` });
}
