// Language: TypeScript
// Outbox worker: claims due email deliveries (FOR UPDATE SKIP LOCKED, so several workers can
// run safely), sends them and records the outcome (retry with backoff, dead after max attempts).
import { cronAuthorised } from "@/lib/cron";
import { createAdminClient } from "@/lib/supabase/admin";
import { emailConfigured, sendEmail } from "@/lib/email/send";
import { logger, errorInfo } from "@/lib/logger";

export const maxDuration = 60;

interface Delivery { id: string; to_email: string; subject: string; body_text: string }

export async function GET(req: Request) {
  if (!cronAuthorised(req)) return new Response("Unauthorised", { status: 401 });
  if (!emailConfigured()) return Response.json({ skipped: "EMAIL_PROVIDER not configured" });
  const admin = createAdminClient();
  const deadline = Date.now() + 45_000;
  let sent = 0, failed = 0;
  while (Date.now() < deadline) {
    const { data, error } = await admin.rpc("claim_notification_deliveries", { p_limit: 25 } as never);
    if (error) { logger.error("outbox_claim_failed", errorInfo(error)); break; }
    const batch = (data ?? []) as Delivery[];
    if (!batch.length) break;
    for (const d of batch) {
      let result;
      try { result = await sendEmail({ to: d.to_email, subject: d.subject, text: d.body_text }); }
      catch (e) { result = { ok: false, error: e instanceof Error ? e.message : "send failed" }; }
      await admin.rpc("complete_notification_delivery", { p_id: d.id, p_success: result.ok, p_provider_id: result.providerId ?? null,
        p_error: result.ok ? null : (result.error ?? "unknown") } as never);
      if (result.ok) sent++; else failed++;
    }
  }
  logger.info("outbox_run", { sent, failed });
  return Response.json({ sent, failed });
}
