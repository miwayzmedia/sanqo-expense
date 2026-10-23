// Language: TypeScript
// Stripe webhook endpoint. Verifies the signature (and timestamp tolerance) over the raw body
// before doing anything, then processes the event exactly once (stripe_events ledger).
import type Stripe from "stripe";
import { getStripe, processStripeEvent } from "@/lib/billing/stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { serverEnv } from "@/lib/server-env";
import { logger } from "@/lib/logger";

export async function POST(req: Request) {
  const secret = serverEnv().STRIPE_WEBHOOK_SECRET;
  if (!secret || !process.env.STRIPE_SECRET_KEY) return new Response("Billing not configured", { status: 503 });
  const signature = req.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400 });
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(body, signature, secret, 300);
  } catch {
    logger.warn("stripe_signature_invalid");
    return new Response("Invalid signature", { status: 400 });
  }
  try {
    const outcome = await processStripeEvent(createAdminClient(), event);
    return Response.json({ received: true, outcome });
  } catch {
    // 500 → Stripe retries with backoff; the ledger lets a failed event be processed again.
    return new Response("Processing failed", { status: 500 });
  }
}
