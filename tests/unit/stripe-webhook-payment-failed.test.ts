import { beforeEach, describe, expect, it, vi } from "vitest";

const stripeState = vi.hoisted(() => ({
  event: null as Record<string, unknown> | null,
}));

const storeSpies = vi.hoisted(() => ({
  upsertSubscription: vi.fn(async () => {}),
  markSubscriptionDeleted: vi.fn(async () => {}),
  markSubscriptionPastDue: vi.fn(async () => {}),
}));

vi.mock("@/lib/billing/stripe", () => ({
  isStripeConfigured: () => true,
  getWebhookSecret: () => "whsec_test",
  constructWebhookEvent: () => stripeState.event,
  getSubscription: vi.fn(async () => ({})),
}));

vi.mock("@/lib/billing/store", () => storeSpies);

function webhookRequest() {
  return new Request("http://localhost/api/stripe/webhook", {
    method: "POST",
    body: "{}",
    headers: { "stripe-signature": "t=1,v1=test" },
  });
}

describe("stripe webhook — invoice.payment_failed", () => {
  beforeEach(() => {
    stripeState.event = null;
  });

  it("marks the invoice's subscription past due and acknowledges", async () => {
    stripeState.event = {
      type: "invoice.payment_failed",
      data: { object: { id: "in_123", subscription: "sub_123", customer: "cus_123" } },
    };
    const { POST } = await import("@/app/api/stripe/webhook/route");

    const res = await POST(webhookRequest());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ received: true });
    expect(storeSpies.markSubscriptionPastDue).toHaveBeenCalledTimes(1);
    expect(storeSpies.markSubscriptionPastDue).toHaveBeenCalledWith("sub_123");
    expect(storeSpies.upsertSubscription).not.toHaveBeenCalled();
  });

  it("acknowledges a duplicate delivery without error (idempotent handling)", async () => {
    stripeState.event = {
      type: "invoice.payment_failed",
      data: { object: { id: "in_123", subscription: "sub_123" } },
    };
    const { POST } = await import("@/app/api/stripe/webhook/route");

    const first = await POST(webhookRequest());
    const second = await POST(webhookRequest());

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(storeSpies.markSubscriptionPastDue).toHaveBeenCalledTimes(2);
  });

  it("ignores a payment_failed event with no subscription id", async () => {
    stripeState.event = {
      type: "invoice.payment_failed",
      data: { object: { id: "in_123", subscription: null } },
    };
    const { POST } = await import("@/app/api/stripe/webhook/route");

    const res = await POST(webhookRequest());

    expect(res.status).toBe(200);
    expect(storeSpies.markSubscriptionPastDue).not.toHaveBeenCalled();
  });

  it("does not touch past-due state for subscription.updated events", async () => {
    stripeState.event = {
      type: "customer.subscription.updated",
      data: {
        object: { id: "sub_123", status: "active", metadata: { user_id: "user-1" } },
      },
    };
    const { POST } = await import("@/app/api/stripe/webhook/route");

    const res = await POST(webhookRequest());

    expect(res.status).toBe(200);
    expect(storeSpies.upsertSubscription).toHaveBeenCalledTimes(1);
    expect(storeSpies.markSubscriptionPastDue).not.toHaveBeenCalled();
  });
});
