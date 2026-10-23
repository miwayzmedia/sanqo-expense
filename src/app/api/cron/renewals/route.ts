// Language: TypeScript
// Daily (one Vercel Cron entry, so it fits the Hobby plan's once-a-day limit): spending request
// expiry reminders and expiry, then subscription schedules, lifecycle and renewal reminders.
// Both database jobs are idempotent and use the company's own time zone, so re-running is safe.
import { cronAuthorised } from "@/lib/cron";
import { createAdminClient } from "@/lib/supabase/admin";
import { errorInfo, logger } from "@/lib/logger";

export const maxDuration = 120;

export async function GET(req: Request) {
  if (!cronAuthorised(req)) return new Response("Unauthorised", { status: 401 });
  const admin = createAdminClient();
  const [requests, subscriptions] = await Promise.all([
    admin.rpc("process_spend_requests"),
    admin.rpc("process_vendor_subscriptions"),
  ]);
  if (requests.error || subscriptions.error) {
    logger.error("renewals_cron_failed", errorInfo(requests.error ?? subscriptions.error));
    return Response.json({ error: "failed" }, { status: 500 });
  }
  logger.info("renewals_cron", { requests: requests.data, subscriptions: subscriptions.data });
  return Response.json({ spend_requests: requests.data, subscriptions: subscriptions.data });
}
