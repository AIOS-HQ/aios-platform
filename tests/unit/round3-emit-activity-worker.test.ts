import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Round-3 defect #5 — emitActivity built the request-scoped cookie client
 * directly, which throws inside the standalone Event Mesh worker (no
 * request scope for cookies()). On the shadow-delivery happy path that
 * throw nacked an already-acked delivery, cycling the message to
 * dead-letter with no activity row written. emitActivity must resolve
 * its client through the worker-aware resolver and degrade failures to
 * the ops channel instead of throwing.
 */

const mocks = vi.hoisted(() => ({
  inserted: [] as { client: string; table: string; row: Record<string, unknown> }[],
  insertError: null as { message: string } | null,
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  recordOpsEvent: vi.fn(),
}));

function fakeClient(kind: string) {
  return {
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        mocks.inserted.push({ client: kind, table, row });
        return { error: mocks.insertError };
      },
    }),
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/observability/ops", () => ({
  recordOpsEvent: mocks.recordOpsEvent,
}));

const input = {
  userId: "user-1",
  kind: "agent_action" as const,
  summary: "Event Mesh delivered standup to Auditor; asynchronous execution is in shadow mode.",
  companyId: "company-1",
  actorType: "agent" as const,
  refType: "agent_message",
  refId: "msg-1",
};

describe("emitActivity client resolution", () => {
  beforeEach(() => {
    delete process.env.AIOS_EVENT_MESH_WORKER;
    mocks.inserted.length = 0;
    mocks.insertError = null;
    mocks.createClient.mockReset().mockResolvedValue(fakeClient("cookie"));
    mocks.createAdminClient.mockReset().mockImplementation(() => fakeClient("admin"));
    mocks.recordOpsEvent.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete process.env.AIOS_EVENT_MESH_WORKER;
  });

  it("request mode: writes through the cookie client, exactly as before", async () => {
    const { emitActivity } = await import("@/lib/harmony/os/events");
    await emitActivity(input);
    expect(mocks.inserted).toHaveLength(1);
    expect(mocks.inserted[0].client).toBe("cookie");
    expect(mocks.inserted[0].table).toBe("activity_events");
    expect(mocks.inserted[0].row).toMatchObject({
      user_id: "user-1",
      company_id: "company-1",
      actor_type: "agent",
      kind: "agent_action",
      ref_type: "agent_message",
      ref_id: "msg-1",
    });
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(mocks.recordOpsEvent).not.toHaveBeenCalled();
  });

  it("worker mode: writes through the admin client and never touches cookies()", async () => {
    process.env.AIOS_EVENT_MESH_WORKER = "true";
    // The real cookie client throws outside a request scope; if
    // emitActivity still built it, this rejection would crash the call.
    mocks.createClient.mockReset().mockRejectedValue(
      new Error("`cookies` should be awaited before using its value in a worker"),
    );
    const { emitActivity } = await import("@/lib/harmony/os/events");
    await expect(emitActivity(input)).resolves.toBeUndefined();
    expect(mocks.inserted).toHaveLength(1);
    expect(mocks.inserted[0].client).toBe("admin");
    expect(mocks.recordOpsEvent).not.toHaveBeenCalled();
  });

  it("worker mode: a failed write degrades to the ops channel instead of throwing", async () => {
    process.env.AIOS_EVENT_MESH_WORKER = "true";
    mocks.insertError = { message: "db down" };
    const { emitActivity } = await import("@/lib/harmony/os/events");
    await expect(emitActivity(input)).resolves.toBeUndefined();
    expect(mocks.recordOpsEvent).toHaveBeenCalledTimes(1);
    expect(mocks.recordOpsEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        level: "error",
        source: "activity",
        context: expect.objectContaining({ error: "db down" }),
      }),
    );
  });
});
