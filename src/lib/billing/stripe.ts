// Language: TypeScript
// Stripe integration (server only). Stripe is the source of truth for paid state; Sanqo only
// applies verified, idempotent webhook events through service-role database functions.
import "server-only";
import Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/server-env";
import { logger, errorInfo } from "@/lib/logger";

let stripe: Stripe | null = null;

export function getStripe(): Stripe {
  if (stripe) return stripe;
  const env = serverEnv();
  if (!env.STRIPE_SECRET_KEY) throw new Error("Stripe is not configured");
  const base = env.STRIPE_API_BASE ? new URL(env.STRIPE_API_BASE) : null;
  stripe = new Stripe(env.STRIPE_SECRET_KEY, {
    maxNetworkRetries: 2,
    timeout: 20000,
    appInfo: { name: "Sanqo Expense" },
    // Only the local test stack overrides the API host (Stripe test double).
    ...(base ? { host: base.hostname, port: Number(base.port || (base.protocol === "https:" ? 443 : 80)), protocol: base.protocol.replace(":", "") as "http" | "https" } : {}),
  });
  return stripe;
}

/** Fields we read from a Stripe subscription, tolerant of API-version differences. */
export function subscriptionSnapshot(sub: Stripe.Subscription) {
  const item = sub.items?.data?.[0];
  const periodEnd = (item as unknown as { current_period_end?: number })?.current_period_end
    ?? (sub as unknown as { current_period_end?: number }).current_period_end ?? null;
  return {
    organisationId: (sub.metadata?.organisation_id as string | undefined) ?? null,
    customerId: typeof sub.customer === "string" ? sub.customer : sub.customer?.id ?? null,
    subscriptionId: sub.id,
    status: sub.status,
    priceId: item?.price?.id ?? null,
    currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    trialEnd: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    canceledAt: sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null,
  };
}

type Admin = SupabaseClient;

async function applySubscription(admin: Admin, sub: Stripe.Subscription, eventCreated: number, orgHint: string | null) {
  const s = subscriptionSnapshot(sub);
  const { data, error } = await admin.rpc("billing_apply_subscription", {
    p_org: s.organisationId ?? orgHint, p_customer_id: s.customerId, p_subscription_id: s.subscriptionId,
    p_status: s.status, p_price_id: s.priceId, p_current_period_end: s.currentPeriodEnd, p_trial_end: s.trialEnd,
    p_cancel_at_period_end: s.cancelAtPeriodEnd, p_canceled_at: s.canceledAt, p_event_created: eventCreated,
  } as never);
  if (error) throw new Error(`billing_apply_subscription: ${error.message}`);
  return { result: data as string, organisationId: s.organisationId ?? orgHint };
}

/**
 * Process one verified event exactly once. Returns the outcome recorded in stripe_events.
 * Throwing makes the route answer 500 so Stripe retries (the ledger allows a retry of failed events).
 */
export async function processStripeEvent(admin: Admin, event: Stripe.Event, client: Stripe = getStripe()): Promise<"processed" | "ignored" | "duplicate"> {
  const { data: fresh, error: beginErr } = await admin.rpc("billing_begin_event", {
    p_event_id: event.id, p_type: event.type, p_created: event.created,
  } as never);
  if (beginErr) throw new Error(`billing_begin_event: ${beginErr.message}`);
  if (!fresh) return "duplicate";

  let org: string | null = null;
  try {
    let outcome: "processed" | "ignored" = "processed";
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        org = (session.metadata?.organisation_id as string | undefined) ?? session.client_reference_id ?? null;
        if (session.mode !== "subscription" || !session.subscription) { outcome = "ignored"; break; }
        const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
        const sub = await client.subscriptions.retrieve(subId);
        const r = await applySubscription(admin, sub, event.created, org);
        if (r.result === "unknown_organisation") outcome = "ignored";
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
      case "customer.subscription.paused":
      case "customer.subscription.resumed": {
        const r = await applySubscription(admin, event.data.object as Stripe.Subscription, event.created, null);
        org = r.organisationId;
        if (r.result !== "applied") outcome = "ignored";
        break;
      }
      case "invoice.paid":
      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice & { subscription?: string | { id: string } | null };
        const parent = (invoice as unknown as { parent?: { subscription_details?: { subscription?: string } } }).parent;
        const subId = parent?.subscription_details?.subscription
          ?? (typeof invoice.subscription === "string" ? invoice.subscription : invoice.subscription?.id);
        if (!subId) { outcome = "ignored"; break; }
        const sub = await client.subscriptions.retrieve(subId);
        const r = await applySubscription(admin, sub, event.created, null);
        org = r.organisationId;
        if (r.result !== "applied") outcome = "ignored";
        break;
      }
      default:
        outcome = "ignored";
    }
    await admin.rpc("billing_finish_event", { p_event_id: event.id, p_status: outcome, p_org: org, p_error: null } as never);
    return outcome;
  } catch (e) {
    logger.error("stripe_event_failed", { eventId: event.id, type: event.type, ...errorInfo(e) });
    await admin.rpc("billing_finish_event", { p_event_id: event.id, p_status: "failed", p_org: org,
      p_error: e instanceof Error ? e.message : "unknown" } as never);
    throw e;
  }
}
