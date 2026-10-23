// Language: TypeScript
// Upload step 2: validate the stored bytes (real type, size, active PDF content), hash them
// and register the document (service role, actor and organisation re-verified in SQL).
// Invalid files are deleted immediately and never become evidence.
import { z } from "zod";
import { authenticate, dbError, jsonError, jsonOk } from "@/lib/api";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import { FileValidationError, normaliseDeclaredMime, safeFilename, validateUpload } from "@/lib/files/validate";
import { logger, errorInfo } from "@/lib/logger";

const bodySchema = z.object({
  expenseId: z.string().uuid(),
  path: z.string().max(300),
  filename: z.string().min(1).max(255),
  mimeType: z.string().max(100),
  kind: z.enum(["receipt", "invoice", "mileage_evidence", "other"]).default("receipt"),
});

const PATH_RE = /^([0-9a-f-]{36})\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.(jpg|png|webp|heic|heif|pdf)$/;

export async function POST(req: Request) {
  const auth = await authenticate(req, { mutation: true });
  if (auth instanceof Response) return auth;
  const { supabase, userId } = auth;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid request", 400);
  const { expenseId, path, filename, mimeType, kind } = parsed.data;
  const m = PATH_RE.exec(path);
  if (!m || m[2] !== expenseId) return jsonError("Invalid upload path", 400);

  const { data: check, error: checkErr } = await supabase.rpc("assert_can_attach_document", { p_expense_id: expenseId });
  if (checkErr) return dbError(checkErr, 409);
  const { organisation_id, max_upload_mb } = check as { organisation_id: string; max_upload_mb: number };
  if (m[1] !== organisation_id) return jsonError("Invalid upload path", 400);

  const admin = createAdminClient();
  const { data: existing } = await admin.from("documents").select("id").eq("storage_path", path).maybeSingle();
  if (existing) return jsonError("This file has already been registered", 409);
  const { data: blob, error: dlErr } = await admin.storage.from(RECEIPTS_BUCKET).download(path);
  if (dlErr || !blob) return jsonError("The upload did not complete. Please try again.", 400);
  const bytes = new Uint8Array(await blob.arrayBuffer());

  let validated;
  try {
    validated = await validateUpload(bytes, normaliseDeclaredMime(mimeType, filename) ?? "", max_upload_mb * 1024 * 1024);
  } catch (e) {
    await admin.storage.from(RECEIPTS_BUCKET).remove([path]);
    if (e instanceof FileValidationError) return jsonError(e.message, 422);
    logger.error("upload_validation_failed", errorInfo(e));
    return jsonError("The file could not be checked. Please try again.", 500);
  }

  const { data: documentId, error } = await admin.rpc("register_document", {
    p_actor: userId, p_org: organisation_id, p_expense_id: expenseId, p_storage_path: path, p_filename: safeFilename(filename),
    p_mime: validated.mime, p_size: validated.size, p_sha256: validated.sha256, p_page_count: validated.pageCount, p_kind: kind,
  } as never);
  if (error) {
    await admin.storage.from(RECEIPTS_BUCKET).remove([path]);
    return dbError(error);
  }
  const { data: document } = await supabase.from("documents").select("*").eq("id", documentId as string).single();
  const { data: dupes } = await supabase.rpc("check_expense_duplicates", { p_expense_id: expenseId });
  logger.info("document_registered", { expenseId, documentId, mime: validated.mime, size: validated.size });
  return jsonOk({ document, duplicates: dupes ?? [] });
}
