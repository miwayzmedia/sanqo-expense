// Language: TypeScript
// Upload step 1: after the database confirms (as the user) that the expense is theirs and
// editable, issue a one-time signed upload URL for a server-chosen path in private storage.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { authenticate, dbError, jsonError, jsonOk, tooMany } from "@/lib/api";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import { EXTENSIONS, normaliseDeclaredMime } from "@/lib/files/validate";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";

const bodySchema = z.object({
  expenseId: z.string().uuid(),
  filename: z.string().min(1).max(255),
  mimeType: z.string().max(100),
  size: z.number().int().positive(),
});

export async function POST(req: Request) {
  const auth = await authenticate(req, { mutation: true });
  if (auth instanceof Response) return auth;
  const { supabase, userId } = auth;
  const rl = await rateLimit(`upload:${userId}`, LIMITS.upload.limit, LIMITS.upload.window);
  if (!rl.allowed) return tooMany(rl.retryAfterSeconds, "Too many uploads. Please wait a few minutes.");

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid upload request", 400);
  const { expenseId, filename, mimeType, size } = parsed.data;
  const mime = normaliseDeclaredMime(mimeType, filename);
  if (!mime) return jsonError("Only JPEG, PNG, WebP, HEIC/HEIF photos and PDF documents can be uploaded.", 415);

  // Authoritative check in the database, as the user (ownership, editable state, workspace writable, limits).
  const { data: check, error } = await supabase.rpc("assert_can_attach_document", { p_expense_id: expenseId });
  if (error) return dbError(error, 409);
  const { organisation_id, max_upload_mb } = check as { organisation_id: string; max_upload_mb: number };
  if (size > max_upload_mb * 1024 * 1024) return jsonError(`The file is too large (maximum ${max_upload_mb} MB).`, 413);

  const path = `${organisation_id}/${expenseId}/${randomUUID()}.${EXTENSIONS[mime]}`;
  const { data, error: urlErr } = await createAdminClient().storage.from(RECEIPTS_BUCKET).createSignedUploadUrl(path);
  if (urlErr || !data) return jsonError("Could not prepare the upload. Please try again.", 500);
  return jsonOk({ path: data.path, token: data.token, mimeType: mime });
}
