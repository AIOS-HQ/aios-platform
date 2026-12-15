import { beforeEach, describe, expect, it, vi } from "vitest";

type Filter = [string, string, unknown];

const dbState = vi.hoisted(() => ({
  available: true,
  updates: [] as { table: string; payload: Record<string, unknown>; filters: Filter[] }[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    if (!dbState.available) return null;
    return {
      from: (table: string) => ({
        update: (payload: Record<string, unknown>) => {
          const record: { table: string; payload: Record<string, unknown>; filters: Filter[] } = {
            table,
            payload,
            filters: [],
          };
          dbState.updates.push(record);
          const chain: {
            eq: (column: string, value: unknown) => typeof chain;
            neq: (column: string, value: unknown) => typeof chain;
            then: (resolve: (value: { error: null }) => void) => void;
          } = {
            eq: (column, value) => {
              record.filters.push(["eq", column, value]);
              return chain;
            },
            neq: (column, value) => {
              record.filters.push(["neq", column, value]);
              return chain;
            },
            then: (resolve) => resolve({ error: null }),
          };
          return chain;
        },
      }),
    };
  },
}));

describe("markSubscriptionPastDue", () => {
  beforeEach(() => {
    dbState.available = true;
    dbState.updates = [];
  });

  it("writes the past_due status subscription.updated would store", async () => {
    const { markSubscriptionPastDue } = await import("@/lib/billing/store");

    await markSubscriptionPastDue("sub_123");

    expect(dbState.updates).toHaveLength(1);
    const { table, payload, filters } = dbState.updates[0];
    expect(table).toBe("subscriptions");
    expect(payload.status).toBe("past_due");
    expect(typeof payload.updated_at).toBe("string");
    expect(filters).toContainEqual(["eq", "stripe_subscription_id", "sub_123"]);
  });

  it("never resurrects a canceled subscription", async () => {
    const { markSubscriptionPastDue } = await import("@/lib/billing/store");

    await markSubscriptionPastDue("sub_123");

    expect(dbState.updates[0].filters).toContainEqual(["neq", "status", "canceled"]);
  });

  it("is idempotent: a repeat event writes the same status again", async () => {
    const { markSubscriptionPastDue } = await import("@/lib/billing/store");

    await markSubscriptionPastDue("sub_123");
    await markSubscriptionPastDue("sub_123");

    expect(dbState.updates).toHaveLength(2);
    expect(dbState.updates[0].payload.status).toBe("past_due");
    expect(dbState.updates[1].payload.status).toBe("past_due");
    expect(dbState.updates[1].filters).toContainEqual([
      "eq",
      "stripe_subscription_id",
      "sub_123",
    ]);
  });

  it("no-ops quietly when the admin client is unavailable", async () => {
    dbState.available = false;
    const { markSubscriptionPastDue } = await import("@/lib/billing/store");

    await expect(markSubscriptionPastDue("sub_123")).resolves.toBeUndefined();
    expect(dbState.updates).toHaveLength(0);
  });
});
