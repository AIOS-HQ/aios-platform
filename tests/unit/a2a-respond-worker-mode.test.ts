import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression coverage for Fix Round 5: `respondToTask` (a2a) is called by
 * the Event Mesh workforce handlers AFTER a dispatch completes, i.e. inside
 * the standalone worker process where `cookies()` from next/headers throws.
 * It must therefore resolve its Supabase client through
 * `createWorkforceClient()` — the cookie client in request mode, the
 * service-role admin client in worker mode — instead of building the
 * request-scoped cookie client directly.
 *
 * Here the cookie factory is mocked to throw exactly the way `cookies()`
 * does outside a request scope, and the admin factory returns an in-memory
 * fake. Worker mode must complete the response; request mode must surface
 * the throw (proving the factory switch is what carries the worker).
 */

const state = vi.hoisted(() => ({
  messages: [] as Record<string, unknown>[],
  sequence: 0,
}));

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
}));

function tableBuilder() {
  const filters: Record<string, unknown> = {};
  const builder = {
    insert(payload: Record<string, unknown>) {
      state.sequence += 1;
      const created = {
        id: `agent_messages-${state.sequence}`,
        created_at: "2026-07-13T00:00:00.000Z",
        updated_at: "2026-07-13T00:00:00.000Z",
        ...payload,
      };
      state.messages.push(created);
      return {
        select: () => ({
          maybeSingle: async () => ({ data: created, error: null }),
        }),
      };
    },
    select() {
      return builder;
    },
    eq(key: string, value: unknown) {
      filters[key] = value;
      return builder;
    },
    update(payload: Record<string, unknown>) {
      const target = state.messages.find((message) =>
        Object.entries(filters).every(([key, value]) => message[key] === value),
      );
      if (target) Object.assign(target, payload);
      return builder;
    },
    maybeSingle: async () => {
      const found = state.messages.find((message) =>
        Object.entries(filters).every(([key, value]) => message[key] === value),
      );
      return { data: found ?? null, error: null };
    },
    then(resolve: (value: { data: null; error: null }) => void) {
      resolve({ data: null, error: null });
    },
  };
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/company-skills/utilization", () => ({
  appendSkillContext: (body: string | undefined) => body ?? "",
  consultCompanySkills: async () => ({ skills: [] }),
  recordSkillConsultation: async () => undefined,
}));

const emitActivityMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@/lib/harmony/os/events", () => ({
  emitActivity: emitActivityMock,
}));

vi.mock("@/lib/julius/wiring", () => ({
  juliusRecall: async () => [],
  juliusRemember: async () => true,
}));

vi.mock("@/lib/organizational-intelligence/engine", () => ({
  appendOrganizationalContext: (body: string | undefined) => body ?? "",
  buildOrganizationalIntelligence: async () => ({
    strongestCollaboration: null,
    bottlenecks: [],
    planningContext: "",
  }),
}));

vi.mock("@/lib/harmony/adaptive-planning", () => ({
  appendAdaptivePlan: (body: string | undefined) => body ?? "",
  buildAdaptiveExecutionPlan: async () => null,
}));

vi.mock("@/lib/company-skills/library", () => ({
  learnCompanySkill: async () => undefined,
}));

vi.mock("@/lib/harmony/reflection", () => ({
  reflectAfterEvent: async () => undefined,
}));

vi.mock("@/lib/event-mesh/publish", () => ({
  eventForReference: (input: unknown) => input,
  publishAiosEventBestEffort: async () => undefined,
}));

const PARENT = {
  id: "parent-1",
  user_id: "user-1",
  company_id: "company-1",
  from_agent: "harmony",
  to_agent: "auditor",
  kind: "task",
  status: "in_progress",
  risk: "routine",
  parent_id: null,
  subject: "Run the governance sweep",
  body: "Sweep the workspace.",
  context: {},
  outcome: null,
  created_at: "2026-07-13T00:00:00.000Z",
  updated_at: "2026-07-13T00:00:00.000Z",
};

describe("respondToTask client resolution (Fix Round 5)", () => {
  beforeEach(() => {
    delete process.env.AIOS_EVENT_MESH_WORKER;
    state.messages = [{ ...PARENT }];
    state.sequence = 0;
    mocks.createClient
      .mockReset()
      .mockRejectedValue(new Error("`cookies()` was called outside a request scope"));
    mocks.createAdminClient
      .mockReset()
      .mockImplementation(() => ({ from: () => tableBuilder() }));
  });

  afterEach(() => {
    delete process.env.AIOS_EVENT_MESH_WORKER;
  });

  it("completes through the service-role client in worker mode", async () => {
    process.env.AIOS_EVENT_MESH_WORKER = "true";
    const { respondToTask } = await import("@/lib/harmony/agents/a2a");
    const response = await respondToTask({
      userId: "user-1",
      companyId: "company-1",
      parentId: "parent-1",
      fromAgent: "auditor",
      outcome: "Sweep complete: posture ok.",
      status: "completed",
    });
    expect(response).not.toBeNull();
    expect(response?.kind).toBe("response");
    expect(response?.status).toBe("completed");
    expect(mocks.createAdminClient).toHaveBeenCalled();
    expect(mocks.createClient).not.toHaveBeenCalled();
    const parent = state.messages.find((message) => message.id === "parent-1");
    expect(parent?.status).toBe("completed");
    expect(parent?.outcome).toBe("Sweep complete: posture ok.");
  });

  it("skips its own Activity write when the caller already wrote it (emitActivity: false)", async () => {
    process.env.AIOS_EVENT_MESH_WORKER = "true";
    emitActivityMock.mockClear();
    const { respondToTask } = await import("@/lib/harmony/agents/a2a");
    const skipped = await respondToTask({
      userId: "user-1",
      companyId: "company-1",
      parentId: "parent-1",
      fromAgent: "auditor",
      outcome: "Sweep complete: posture ok.",
      status: "completed",
      emitActivity: false,
    });
    expect(skipped).not.toBeNull();
    expect(emitActivityMock).not.toHaveBeenCalled();

    emitActivityMock.mockClear();
    const written = await respondToTask({
      userId: "user-1",
      companyId: "company-1",
      parentId: "parent-1",
      fromAgent: "auditor",
      outcome: "Sweep complete: posture ok.",
      status: "completed",
    });
    expect(written).not.toBeNull();
    expect(emitActivityMock).toHaveBeenCalledTimes(1);
    expect(emitActivityMock).toHaveBeenCalledWith(
      expect.objectContaining({ summary: "Auditor completed: Run the governance sweep" }),
    );
  });

  it("still resolves the cookie client in request mode (and surfaces its throw)", async () => {
    const { respondToTask } = await import("@/lib/harmony/agents/a2a");
    await expect(
      respondToTask({
        userId: "user-1",
        companyId: "company-1",
        parentId: "parent-1",
        fromAgent: "auditor",
        outcome: "Sweep complete: posture ok.",
      }),
    ).rejects.toThrow("outside a request scope");
    expect(mocks.createClient).toHaveBeenCalledTimes(1);
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });
});
