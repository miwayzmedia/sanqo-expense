// Language: TypeScript
// Open the Stripe customer portal (payment details, invoices, plan changes, cancellation).
import { authenticate, jsonError, jsonOk, tooMany } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStripe } from "@/lib/billing/stripe";
import { stripeConfigured } from "@/lib/server-env";
import { publicEnv } from "@/lib/env";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { friendlyError } from "@/lib/errors";
import { logger, errorInfo } from "@/lib/logger";

export async function POST(req: Request) {
  const auth = await authenticate(req, { mutation: true });
  if (auth instanceof Response) return auth;
  if (!stripeConfigured()) return jsonError("Online billing is not configured yet — contact Sanqo.", 503);
  const rl = await rateLimit(`billing:${auth.userId}`, LIMITS.billing.limit, LIMITS.billing.window);
  if (!rl.allowed) return tooMany(rl.retryAfterSeconds);
  const { data: ctx } = await auth.supabase.rpc("my_context");
  const orgId = (ctx as { current_org_id: string | null } | null)?.current_org_id;
  if (!orgId) return jsonError("No active company", 403);
  const { data: info, error } = await createAdminClient().rpc("billing_assert_admin", { p_actor: auth.userId, p_org: orgId, p_aal: auth.aal } as never);
  if (error) return jsonError(friendlyError(error), 403);
  const customer = (info as { stripe_customer_id: string | null }).stripe_customer_id;
  if (!customer) return jsonError("Choose a plan first", 400);
  try {
    const portal = await getStripe().billingPortal.sessions.create({ customer, return_url: `${publicEnv().NEXT_PUBLIC_SITE_URL}/settings/billing` });
    return jsonOk({ url: portal.url });
  } catch (e) {
    logger.error("portal_failed", errorInfo(e));
    return jsonError("We could not open the billing portal. Please try again.", 502);
  }
}
