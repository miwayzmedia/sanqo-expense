// Language: TypeScript
// Reads one of the caller's receipts with AI (server-side only) and stores the validated
// result. Gated by the ai_receipt_scanning feature and the plan's monthly allowance.
// The employee must still review and confirm every value before submitting.
import { z } from "zod";
import { authenticate, jsonError, jsonOk, tooMany } from "@/lib/api";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { getExtractor, ExtractionNotConfiguredError, ExtractionUnsupportedError } from "@/lib/ai/extract";
import { normaliseExtraction } from "@/lib/ai/extraction-schema";
import { todayIn } from "@/lib/dates";
import { friendlyError } from "@/lib/errors";
import { logger, errorInfo } from "@/lib/logger";
import type { DocumentRow } from "@/lib/types";

export const maxDuration = 120;
const bodySchema = z.object({ documentId: z.string().uuid() });

export async function POST(req: Request) {
  const auth = await authenticate(req, { mutation: true });
  if (auth instanceof Response) return auth;
  const { supabase, userId } = auth;
  const rl = await rateLimit(`extract:${userId}`, LIMITS.extract.limit, LIMITS.extract.window);
  if (!rl.allowed) return tooMany(rl.retryAfterSeconds, "Too many scans in a short time. Please wait a few minutes or enter the details yourself.");
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid request", 400);

  const { data: doc } = await supabase.from("documents").select("*").eq("id", parsed.data.documentId).maybeSingle<DocumentRow>();
  if (!doc || doc.uploaded_by !== userId) return jsonError("Document not found", 404);
  const { data: enabled } = await supabase.rpc("feature_is_enabled", { p_feature: "ai_receipt_scanning" });
  if (!enabled) return jsonError("Automatic receipt reading is not enabled for your company. Please enter the details yourself.", 403);

  let extractor;
  try {
    extractor = getExtractor();
  } catch (e) {
    if (e instanceof ExtractionNotConfiguredError) return jsonError("Automatic reading is not available yet. Please enter the details yourself.", 503);
    throw e;
  }
  const admin = createAdminClient();
  // Count against the plan allowance before calling the provider (feature, permission and
  // workspace state are re-checked inside the database function).
  const { error: quotaErr } = await admin.rpc("consume_ai_quota", { p_actor: userId, p_org: doc.organisation_id } as never);
  if (quotaErr) return jsonError(friendlyError(quotaErr), 402);

  const record = (status: "succeeded" | "failed" | "unsupported", model: string | null, result: unknown, message: string | null) =>
    admin.rpc("record_extraction", { p_actor: userId, p_org: doc.organisation_id, p_document_id: doc.id, p_status: status,
      p_provider: "anthropic", p_model: model, p_result: result, p_error: message } as never);

  const { data: blob, error: dlErr } = await admin.storage.from(RECEIPTS_BUCKET).download(doc.storage_path);
  if (dlErr || !blob) return jsonError("Document not found", 404);
  const [{ data: cats }, { data: org }, { data: settings }] = await Promise.all([
    supabase.from("expense_categories").select("name").eq("is_active", true).order("sort_order"),
    supabase.from("organisations").select("country_code").eq("id", doc.organisation_id).single(),
    supabase.from("organisation_settings").select("timezone").single(),
  ]);
  const categoryNames = (cats ?? []).map((c: { name: string }) => c.name);
  try {
    const out = await extractor.extract({ bytes: Buffer.from(await blob.arrayBuffer()), mimeType: doc.mime_type, categoryNames,
      country: (org as { country_code: string | null } | null)?.country_code ?? null });
    const normalised = normaliseExtraction(out.raw, categoryNames, todayIn((settings as { timezone: string } | null)?.timezone));
    const { data: extractionId, error } = await record("succeeded", out.model, normalised, null);
    if (error) return jsonError("Could not save the scan result.", 500);
    logger.info("extraction_succeeded", { documentId: doc.id, model: out.model, uncertain: normalised.uncertain_fields.length });
    return jsonOk({ extractionId, result: { ...normalised, merchant_name: normalised.supplier_name } });
  } catch (e) {
    if (e instanceof ExtractionUnsupportedError) {
      await record("unsupported", null, null, e.message);
      return jsonError(e.message, 422);
    }
    logger.error("extraction_failed", { documentId: doc.id, ...errorInfo(e) });
    await record("failed", null, null, e instanceof Error ? e.message.slice(0, 300) : "unknown");
    return jsonError("We couldn't read this document automatically. You can retry, or enter the details yourself.", 502);
  }
}
