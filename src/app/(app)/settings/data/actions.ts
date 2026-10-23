"use server";
// Language: TypeScript — Server Actions for Data, privacy & email: retention periods, permanent
// deletion of expenses past retention, and retrying failed emails. Each validates input with
// zod and calls a SECURITY DEFINER function that authorises the caller itself.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { callRpc, str, UUID_RE, type ActionState } from "@/lib/actions";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import { friendlyError } from "@/lib/errors";
import { logger, errorInfo } from "@/lib/logger";

const PATH = "/settings/data";

const retentionSchema = z.object({
  record_type: z.enum(["expenses_and_documents", "audit_logs", "notifications"], { message: "Unknown record type" }),
  retain_years: z.string().regex(/^\d{1,2}$/, "Retain for 1 to 30 years").transform(Number)
    .pipe(z.number().int().min(1, "Retain for 1 to 30 years").max(30, "Retain for 1 to 30 years")),
  notes: z.string().max(500, "Notes are too long (500 characters)"),
});

export async function updateRetention(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = retentionSchema.safeParse({ record_type: str(fd, "record_type"), retain_years: str(fd, "retain_years"), notes: str(fd, "notes") });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };
  const v = parsed.data;
  return callRpc("update_retention_policy", { p_record_type: v.record_type, p_retain_years: v.retain_years, p_notes: v.notes },
    { revalidate: [PATH], success: "Retention period saved" });
}

const purgeSchema = z.object({
  expenseId: z.string().regex(UUID_RE, "Invalid expense"),
  reason: z.string().trim().min(5, "Please record a reason (at least 5 characters)").max(500, "Reason is too long (500 characters)"),
});

/**
 * Permanently delete one expense that is past its retention period. The database checks
 * eligibility and permission, deletes the records, writes an audit entry and returns the stored
 * file paths; only then are the files removed from storage with the service-role client.
 */
export async function purgeExpense(expenseId: string, reason: string): Promise<ActionState> {
  const parsed = purgeSchema.safeParse({ expenseId, reason });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form", at: Date.now() };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("purge_expense_records", { p_expense_id: parsed.data.expenseId, p_reason: parsed.data.reason });
  if (error) return { ok: false, error: friendlyError(error), at: Date.now() };
  revalidatePath(PATH);

  const paths = ((data ?? []) as string[]).filter((p) => typeof p === "string" && p.length > 0);
  if (paths.length > 0) {
    const { error: storageError } = await createAdminClient().storage.from(RECEIPTS_BUCKET).remove(paths);
    if (storageError) {
      // The records are already gone (and audited); leftover files are unreachable from the app.
      logger.error("retention_storage_remove_failed", { expenseId: parsed.data.expenseId, files: paths.length, ...errorInfo(storageError) });
      return { ok: true, message: "Expense deleted, but some stored files could not be removed. Please contact Sanqo support so they can be cleaned up.", at: Date.now() };
    }
  }
  return { ok: true, message: `Expense permanently deleted${paths.length ? ` with ${paths.length} file${paths.length === 1 ? "" : "s"}` : ""}`, at: Date.now() };
}

export async function retryDelivery(id: string): Promise<ActionState> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid email", at: Date.now() };
  return callRpc("retry_delivery", { p_id: id }, { revalidate: [PATH], success: "Email queued for another attempt" });
}
