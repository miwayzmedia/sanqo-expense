// Language: TypeScript — Stripe webhook processing: signature verification, idempotency,
// event routing and failure handling (database calls replaced by a recording double).
import { describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test-publishable-key");
vi.stubEnv("SUPABASE_SECRET_KEY", "service-key-for-tests");
vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");

const { processStripeEvent, subscriptionSnapshot } = await import("@/lib/billing/stripe");

function fakeAdmin(begin: boolean, applyResult = "applied") {
  const calls: Array<[string, Record<string, unknown>]> = [];
  return {
    calls,
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      calls.push([fn, args]);
      if (fn === "billing_begin_event") return { data: begin, error: null };
      if (fn === "billing_apply_subscription") return { data: applyResult, error: null };
      return { data: null, error: null };
    }),
  };
}

const sub = {
  id: "sub_1", object: "subscription", status: "active", customer: "cus_1", cancel_at_period_end: false, canceled_at: null,
  trial_end: null, metadata: { organisation_id: "11111111-1111-1111-1111-111111111111" },
  items: { data: [{ price: { id: "price_growth" }, current_period_end: 1800000000 }] },
} as unknown as Stripe.Subscription;

const event = (type: string, object: unknown, id = "evt_1") => ({ id, type, created: 1792700000, data: { object } }) as unknown as Stripe.Event;

describe("subscription snapshot", () => {
  it("reads period end from items (new API) and metadata", () => {
    const s = subscriptionSnapshot(sub);
    expect(s.priceId).toBe("price_growth");
    expect(s.organisationId).toBe("11111111-1111-1111-1111-111111111111");
    expect(s.currentPeriodEnd).toBe(new Date(1800000000 * 1000).toISOString());
  });
});

describe("processStripeEvent", () => {
  it("applies a subscription update once and records it as processed", async () => {
    const admin = fakeAdmin(true);
    const outcome = await processStripeEvent(admin as never, event("customer.subscription.updated", sub), {} as Stripe);
    expect(outcome).toBe("processed");
    expect(admin.calls.map((c) => c[0])).toEqual(["billing_begin_event", "billing_apply_subscription", "billing_finish_event"]);
    expect(admin.calls[1][1]).toMatchObject({ p_status: "active", p_price_id: "price_growth", p_event_created: 1792700000 });
    expect(admin.calls[2][1]).toMatchObject({ p_status: "processed" });
  });
  it("does nothing for a replayed event", async () => {
    const admin = fakeAdmin(false);
    expect(await processStripeEvent(admin as never, event("customer.subscription.updated", sub), {} as Stripe)).toBe("duplicate");
    expect(admin.calls).toHaveLength(1);
  });
  it("ignores unrelated events and stale updates", async () => {
    const a1 = fakeAdmin(true);
    expect(await processStripeEvent(a1 as never, event("charge.refunded", {}), {} as Stripe)).toBe("ignored");
    const a2 = fakeAdmin(true, "stale_event_ignored");
    expect(await processStripeEvent(a2 as never, event("customer.subscription.updated", sub), {} as Stripe)).toBe("ignored");
  });
  it("retrieves the subscription for completed checkouts", async () => {
    const admin = fakeAdmin(true);
    const client = { subscriptions: { retrieve: vi.fn(async () => sub) } } as unknown as Stripe;
    const session = { mode: "subscription", subscription: "sub_1", client_reference_id: "11111111-1111-1111-1111-111111111111", metadata: {} };
    expect(await processStripeEvent(admin as never, event("checkout.session.completed", session), client)).toBe("processed");
    expect(client.subscriptions.retrieve).toHaveBeenCalledWith("sub_1");
  });
  it("marks failures so Stripe retries", async () => {
    const admin = fakeAdmin(true);
    admin.rpc.mockImplementation((async (fn: string) => fn === "billing_begin_event" ? { data: true, error: null }
      : fn === "billing_apply_subscription" ? { data: null, error: { message: "No plan is configured" } } : { data: null, error: null }) as never);
    await expect(processStripeEvent(admin as never, event("customer.subscription.updated", sub), {} as Stripe)).rejects.toThrow(/No plan/);
    expect(admin.rpc).toHaveBeenLastCalledWith("billing_finish_event", expect.objectContaining({ p_status: "failed" }));
  });
});

describe("signature verification (as used by the webhook route)", () => {
  const stripe = new Stripe("sk_test_123");
  const secret = "whsec_test_secret";
  const payload = JSON.stringify({ id: "evt_sig", object: "event", type: "customer.subscription.updated", created: 1, data: { object: {} } });
  it("accepts a correctly signed payload", () => {
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
    expect(stripe.webhooks.constructEvent(payload, header, secret, 300).id).toBe("evt_sig");
  });
  it("rejects tampering, wrong secrets and old timestamps", () => {
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
    expect(() => stripe.webhooks.constructEvent(payload.replace("evt_sig", "evt_bad"), header, secret, 300)).toThrow();
    expect(() => stripe.webhooks.constructEvent(payload, header, "whsec_other", 300)).toThrow();
    const old = stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp: Math.floor(Date.now() / 1000) - 3600 });
    expect(() => stripe.webhooks.constructEvent(payload, old, secret, 300)).toThrow();
  });
});
