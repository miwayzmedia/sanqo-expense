"use server";
// Language: TypeScript — Server Actions for custom roles. Validated with zod, then passed to
// public.upsert_custom_role / delete_custom_role, which check roles.manage, the custom_roles
// module, the writable state, and that you only grant permissions you hold yourself.
import { z } from "zod";
import { callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { PERMISSIONS, SYSTEM_ROLES } from "@/lib/permissions";

const PATH = "/settings/roles";
const permissionSet = new Set<string>(PERMISSIONS);

const roleSchema = z.object({
  id: z.union([z.literal(""), z.string().regex(UUID_RE, "Invalid role")]),
  code: z.string().regex(/^[a-z_]{2,64}$/, "Role code: 2–64 lowercase letters or underscores, e.g. site_manager")
    .refine((c) => !(SYSTEM_ROLES as readonly string[]).includes(c), "That code belongs to a built-in role — choose another"),
  name: z.string().min(1, "Enter a role name").max(80, "Role name is too long (80 characters)"),
  description: z.string().max(500, "Description is too long (500 characters)"),
  permissions: z.array(z.string().refine((p) => permissionSet.has(p), "Unknown permission")).max(PERMISSIONS.length),
});

export async function saveCustomRole(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = roleSchema.safeParse({
    id: str(fd, "id"),
    code: str(fd, "code").toLowerCase(),
    name: str(fd, "name"),
    description: str(fd, "description"),
    permissions: [...new Set(fd.getAll("permissions").filter((v): v is string => typeof v === "string"))],
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  const v = parsed.data;
  return callRpc("upsert_custom_role", {
    p_id: v.id || null, p_code: v.code, p_name: v.name, p_description: v.description || null, p_permissions: v.permissions,
  }, { revalidate: [PATH, "/settings/members"], success: v.id ? "Role updated" : "Role created" });
}

export async function deleteCustomRole(id: string): Promise<ActionState> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid role", at: Date.now() };
  return callRpc("delete_custom_role", { p_id: id }, { revalidate: [PATH, "/settings/members"], success: "Role deleted" });
}
