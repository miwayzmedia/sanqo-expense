"use server";
// Language: TypeScript — Server Actions for expense categories. Validated with zod, then passed
// to public.upsert_category, which re-checks catalog.manage and the writable state. Categories
// are never deleted (past expenses refer to them); they are deactivated instead.
import { z } from "zod";
import { bool, callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

const PATH = "/settings/categories";
const fail = (error: string): ActionState => ({ ok: false, error, at: Date.now() });

const schema = z.object({
  id: z.union([z.literal(""), z.string().regex(UUID_RE, "Invalid category")]),
  name: z.string().min(1, "Enter a category name").max(80, "Category name is too long (80 characters)"),
  description: z.string().max(500, "Description is too long (500 characters)"),
  gl_code: z.string().max(40, "GL code is too long (40 characters)"),
  sort_order: z.string().regex(/^\d{1,6}$/, "Sort order must be a whole number from 0 to 999999").transform(Number),
});

export async function saveCategory(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requirePermission("catalog.manage");
  const parsed = schema.safeParse({
    id: str(fd, "id"), name: str(fd, "name"), description: str(fd, "description"), gl_code: str(fd, "gl_code"),
    sort_order: str(fd, "sort_order") || "100",
  });
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Please check the form");
  const v = parsed.data;
  return callRpc("upsert_category", {
    p_id: v.id || null, p_name: v.name, p_description: v.description, p_gl_code: v.gl_code, p_sort_order: v.sort_order,
    // New categories start active; when editing, the checkbox decides (the "Other" category is always sent as active).
    p_is_active: v.id ? bool(fd, "is_active") : true,
  }, { revalidate: [PATH], success: v.id ? "Category updated" : "Category added" });
}

/** Flip a category's status. Current values are re-read under RLS because the function overwrites every field. */
export async function setCategoryActive(id: string, active: boolean): Promise<ActionState> {
  await requirePermission("catalog.manage");
  if (!UUID_RE.test(id)) return fail("Invalid category");
  const supabase = await createClient();
  const { data } = await supabase.from("expense_categories").select("name, description, gl_code, sort_order, is_other").eq("id", id).maybeSingle();
  if (!data) return fail("Category not found");
  if (data.is_other && !active) return fail("The “Other” category is always available and cannot be deactivated.");
  return callRpc("upsert_category", {
    p_id: id, p_name: data.name, p_description: data.description ?? "", p_gl_code: data.gl_code ?? "",
    p_sort_order: data.sort_order, p_is_active: active,
  }, { revalidate: [PATH], success: active ? "Category activated" : "Category deactivated" });
}
