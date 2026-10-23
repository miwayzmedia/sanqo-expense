// Language: TypeScript
// Attachment upload step 1 (spending request quotes, subscription contracts): the database
// confirms as the user that they may attach to this record, then a one-time signed upload URL
// is issued for a server-chosen path in private storage.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { authenticate, dbError, jsonError, jsonOk, tooMany } from "@/lib/api";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import { EXTENSIONS, normaliseDeclaredMime } from "@/lib/files/validate";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";

const bodySchema = z.object({
  recordType: z.enum(["spend_request", "vendor_subscription"]),
  recordId: z.string().uuid(),
  filename: z.string().min(1).max(255),
  mimeType: z.string().max(100),
  size: z.number().int().positive(),
});

export async function POST(req: Request) {
  const auth = await authenticate(req, { mutation: true });
  if (auth instanceof Response) return auth;
  const rl = await rateLimit(`upload:${auth.userId}`, LIMITS.upload.limit, LIMITS.upload.window);
  if (!rl.allowed) return tooMany(rl.retryAfterSeconds, "Too many uploads. Please wait a few minutes.");

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid upload request", 400);
  const { recordType, recordId, filename, mimeType, size } = parsed.data;
  const mime = normaliseDeclaredMime(mimeType, filename);
  if (!mime) return jsonError("Only JPEG, PNG, WebP, HEIC/HEIF photos and PDF documents can be uploaded.", 415);

  // Authoritative check as the user: ownership or permission, editable state, feature, writable workspace, limits.
  const { data: check, error } = await auth.supabase.rpc("assert_can_attach", { p_type: recordType, p_id: recordId });
  if (error) return dbError(error, 409);
  const { prefix, max_upload_mb } = check as { prefix: string; max_upload_mb: number };
  if (size > max_upload_mb * 1024 * 1024) return jsonError(`The file is too large (maximum ${max_upload_mb} MB).`, 413);

  const path = `${prefix}${randomUUID()}.${EXTENSIONS[mime]}`;
  const { data, error: urlErr } = await createAdminClient().storage.from(RECEIPTS_BUCKET).createSignedUploadUrl(path);
  if (urlErr || !data) return jsonError("Could not prepare the upload. Please try again.", 500);
  return jsonOk({ path: data.path, token: data.token, mimeType: mime });
}
