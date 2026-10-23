// Language: TypeScript
// Attachment upload step 2: validate the stored bytes (real type, size, no active PDF content),
// hash them and register the file through a service-role function that re-checks the actor,
// their MFA level, the record and the path. Invalid files are deleted immediately.
import { z } from "zod";
import { authenticate, dbError, jsonError, jsonOk } from "@/lib/api";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import { FileValidationError, normaliseDeclaredMime, safeFilename, validateUpload } from "@/lib/files/validate";
import { errorInfo, logger } from "@/lib/logger";

const bodySchema = z.object({
  recordType: z.enum(["spend_request", "vendor_subscription"]),
  recordId: z.string().uuid(),
  path: z.string().max(300),
  filename: z.string().min(1).max(255),
  mimeType: z.string().max(100),
  kind: z.enum(["quote", "supporting", "contract", "invoice", "other"]).optional(),
});

const PATH_RE = /^([0-9a-f-]{36})\/(sr|vs)\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.(jpg|png|webp|heic|heif|pdf)$/;

export async function POST(req: Request) {
  const auth = await authenticate(req, { mutation: true });
  if (auth instanceof Response) return auth;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid request", 400);
  const { recordType, recordId, path, filename, mimeType, kind } = parsed.data;
  const m = PATH_RE.exec(path);
  if (!m || m[3] !== recordId || m[2] !== (recordType === "spend_request" ? "sr" : "vs")) return jsonError("Invalid upload path", 400);

  const { data: check, error: checkErr } = await auth.supabase.rpc("assert_can_attach", { p_type: recordType, p_id: recordId });
  if (checkErr) return dbError(checkErr, 409);
  const { organisation_id, max_upload_mb } = check as { organisation_id: string; max_upload_mb: number };
  if (m[1] !== organisation_id) return jsonError("Invalid upload path", 400);

  const admin = createAdminClient();
  const { data: existing } = await admin.from("record_attachments").select("id").eq("storage_path", path).maybeSingle();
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

  const { data: attachmentId, error } = await admin.rpc("register_attachment", {
    p_actor: auth.userId, p_aal: auth.aal, p_org: organisation_id, p_type: recordType, p_id: recordId, p_storage_path: path,
    p_filename: safeFilename(filename), p_mime: validated.mime, p_size: validated.size, p_sha256: validated.sha256,
    p_page_count: validated.pageCount, p_kind: kind ?? null,
  } as never);
  if (error) {
    // A duplicate finalise (double click) must not delete the file the first call registered.
    if ((error as { code?: string }).code !== "23505") await admin.storage.from(RECEIPTS_BUCKET).remove([path]);
    return dbError(error);
  }
  const { data: attachment } = await auth.supabase.from("record_attachments").select("*").eq("id", attachmentId as string).single();
  logger.info("attachment_registered", { recordType, recordId, attachmentId, mime: validated.mime, size: validated.size });
  return jsonOk({ attachment });
}
