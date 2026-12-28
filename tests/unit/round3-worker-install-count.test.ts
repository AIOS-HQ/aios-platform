import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Round-3 defect #4 — the worker detail page showed "0 companies
 * installed" immediately after a successful install, while the
 * marketplace header count was correct. The profile builder counted
 * company_installations through the caller's RLS-scoped client (which
 * only ever sees the caller's own rows and silently read 0), while the
 * rest of the marketplace reads the global count from the
 * security-definer marketplace_install_counts() RPC. The profile must
 * use that same fresh global source.
 */

const ITEM_ID = "item-auditor";

const mocks = vi.hoisted(() => ({
  tablesQueried: [] as string[],
  createClient: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

function fakeClient() {
  return {
    from(table: string) {
      mocks.tablesQueried.push(table);
      if (table === "marketplace_items") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: ITEM_ID } }),
              }),
            }),
          }),
        };
      }
      if (table === "marketplace_item_versions") {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({ data: [] }),
            }),
          }),
        };
      }
      if (table === "company_installations") {
        // The old code path: an RLS-scoped count that reads 0.
        return {
          select: () => ({
            eq: async () => ({ count: 0 }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    rpc: async (fn: string) => {
      if (fn === "marketplace_install_counts") {
        return { data: [{ item_id: ITEM_ID, install_count: 3 }], error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${fn}` } };
    },
  };
}

describe("buildWorkerProfile installedCompanies", () => {
  beforeEach(() => {
    mocks.tablesQueried.length = 0;
    mocks.createClient.mockReset().mockResolvedValue(fakeClient());
  });

  it("reads the global install count from the counts RPC, not the RLS table count", async () => {
    const { buildWorkerProfile } = await import("@/lib/workforce/marketplace");
    const profile = await buildWorkerProfile("auditor");
    expect(profile).not.toBeNull();
    expect(profile?.itemId).toBe(ITEM_ID);
    expect(profile?.installedCompanies).toBe(3);
    expect(mocks.tablesQueried).not.toContain("company_installations");
  });
});
