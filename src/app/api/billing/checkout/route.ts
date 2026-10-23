// Language: TypeScript
// Start a Stripe Checkout session for a plan (Company Admin with billing permission and MFA).
// Existing subscribers are sent to the billing portal to change plan, so a company can never
// end up with two subscriptions.
import { z } from "zod";
import { authenticate, jsonError, jsonOk, tooMany } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStripe } from "@/lib/billing/stripe";
import { stripeConfigured } from "@/lib/server-env";
import { publicEnv } from "@/lib/env";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { friendlyError } from "@/lib/errors";
import { logger, errorInfo } from "@/lib/logger";

const bodySchema = z.object({ plan_code: z.string().regex(/^[a-z0-9_]{2,40}$/) });

export async function POST(req: Request) {
  const auth = await authenticate(req, { mutation: true });
  if (auth instanceof Response) return auth;
  if (!stripeConfigured()) return jsonError("Online billing is not configured yet — contact Sanqo.", 503);
  const rl = await rateLimit(`billing:${auth.userId}`, LIMITS.billing.limit, LIMITS.billing.window);
  if (!rl.allowed) return tooMany(rl.retryAfterSeconds);
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose a plan", 400);

  const { data: ctx } = await auth.supabase.rpc("my_context");
  const orgId = (ctx as { current_org_id: string | null } | null)?.current_org_id;
  if (!orgId) return jsonError("No active company", 403);
  const admin = createAdminClient();
  const { data: info, error } = await admin.rpc("billing_assert_admin", { p_actor: auth.userId, p_org: orgId, p_aal: auth.aal } as never);
  if (error) return jsonError(friendlyError(error), 403);
  const { organisation_name, stripe_customer_id, email } = info as { organisation_name: string; stripe_customer_id: string | null; email: string };

  const { data: plan } = await auth.supabase.from("plans").select("code, stripe_price_id, is_public, is_active")
    .eq("code", parsed.data.plan_code).maybeSingle<{ code: string; stripe_price_id: string | null; is_public: boolean; is_active: boolean }>();
  if (!plan || !plan.is_active || !plan.is_public || !plan.stripe_price_id) return jsonError("That plan is not available", 400);

  const { NEXT_PUBLIC_SITE_URL } = publicEnv();
  const stripe = getStripe();
  try {
    const { data: sub } = await admin.from("subscriptions").select("stripe_subscription_id, status").eq("organisation_id", orgId).single();
    const s = sub as { stripe_subscription_id: string | null; status: string } | null;
    if (s?.stripe_subscription_id && stripe_customer_id && ["active", "trialing", "past_due", "unpaid", "paused"].includes(s.status)) {
      const portal = await stripe.billingPortal.sessions.create({ customer: stripe_customer_id, return_url: `${NEXT_PUBLIC_SITE_URL}/settings/billing` });
      return jsonOk({ url: portal.url, portal: true });
    }
    let customer = stripe_customer_id;
    if (!customer) {
      const created = await stripe.customers.create({ name: organisation_name, email, metadata: { organisation_id: orgId } },
        { idempotencyKey: `customer-${orgId}` });
      customer = created.id;
      const { error: setErr } = await admin.rpc("billing_set_customer", { p_org: orgId, p_customer_id: customer } as never);
      if (setErr) return jsonError(friendlyError(setErr), 409);
    }
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: orgId,
      line_items: [{ price: plan.stripe_price_id, quantity: 1 }],
      metadata: { organisation_id: orgId, plan_code: plan.code },
      subscription_data: { metadata: { organisation_id: orgId, plan_code: plan.code } },
      allow_promotion_codes: true,
      billing_address_collection: "required",
      tax_id_collection: { enabled: true },
      customer_update: { name: "auto", address: "auto" },
      success_url: `${NEXT_PUBLIC_SITE_URL}/settings/billing?checkout=success`,
      cancel_url: `${NEXT_PUBLIC_SITE_URL}/settings/billing?checkout=cancelled`,
    });
    if (!session.url) return jsonError("Could not start checkout", 502);
    return jsonOk({ url: session.url });
  } catch (e) {
    logger.error("checkout_failed", errorInfo(e));
    return jsonError("We could not start checkout. Please try again.", 502);
  }
}
