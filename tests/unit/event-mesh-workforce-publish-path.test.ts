import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiosEventEnvelope } from "@/lib/event-mesh/types";

/**
 * Regression coverage for the live A2A → Event Mesh publish path.
 *
 * The workforce dispatcher dead-letters any task event whose
 * `context.executionId` is empty ("missing_execution_context"). The event
 * must therefore be built through the REAL publish path — `delegateTask` /
 * `sendAgentMessage` → `eventForReference` → `createAiosEventEnvelope` →
 * mesh publish — never a hand-built context, and then handed to the real
 * dispatcher exactly as the mesh would deliver it.
 */

const state = vi.hoisted(() => ({
  messages: [] as Record<string, unknown>[],
  published: [] as AiosEventEnvelope[],
  responses: [] as Record<string, unknown>[],
  activities: [] as Record<string, unknown>[],
  sequence: 0,
}));

function tableBuilder(table: string) {
  const filters: Record<string, unknown> = {};
  let selected = false;
  const builder = {
    insert(payload: Record<string, unknown>) {
      state.sequence += 1;
      const created = {
        id: `${table}-${state.sequence}`,
        created_at: "2026-07-13T00:00:00.000Z",
        updated_at: "2026-07-13T00:00:00.000Z",
        ...payload,
      };
      if (table === "agent_messages") state.messages.push(created);
      return {
        select: () => ({
          maybeSingle: async () => ({ data: created, error: null }),
        }),
      };
    },
    select() {
      selected = true;
      return builder;
    },
    eq(key: string, value: unknown) {
      filters[key] = value;
      return builder;
    },
    in() {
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
      if (table !== "agent_messages" || !selected) return { data: null, error: null };
      const found = state.messages.find((message) =>
        Object.entries(filters).every(([key, value]) => message[key] === value),
      );
      return { data: found ?? null, error: null };
    },
    then(resolve: (value: { data: { id: string }[]; error: null }) => void) {
      const target = state.messages.find((message) =>
        Object.entries(filters).every(([key, value]) => message[key] === value),
      );
      resolve({ data: target ? [{ id: String(target.id) }] : [], error: null });
    },
  };
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => tableBuilder(table),
  }),
}));

vi.mock("@/lib/event-mesh/config", () => ({
  getEventMesh: () => ({
    publish: async (event: AiosEventEnvelope) => {
      state.published.push(event);
      return {
        ok: true,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        status: "published" as const,
        transport: "test",
      };
    },
  }),
}));

vi.mock("@/lib/company-skills/utilization", () => ({
  appendSkillContext: (body: string | undefined) => body,
  consultCompanySkills: vi.fn(async () => ({ skills: [] })),
  recordSkillConsultation: vi.fn(async () => {}),
}));

vi.mock("@/lib/harmony/os/events", () => ({
  emitActivity: vi.fn(async (payload) => {
    state.activities.push(payload);
  }),
}));

vi.mock("@/lib/julius/wiring", () => ({
  juliusRecall: vi.fn(async () => []),
  juliusRemember: vi.fn(async () => true),
  getJuliusAwareness: vi.fn(async () => ({
    objectives: [],
    decisions: [],
    activities: [],
    knowledge: [],
    total: 0,
  })),
  resolvePrimaryCompanyId: vi.fn(async () => "company-1"),
}));

vi.mock("@/lib/organizational-intelligence/engine", () => ({
  appendOrganizationalContext: (body: string | undefined) => body,
  buildOrganizationalIntelligence: vi.fn(async () => ({
    strongestCollaboration: null,
    bottlenecks: [],
    planningContext: [],
  })),
}));

vi.mock("@/lib/harmony/adaptive-planning", () => ({
  appendAdaptivePlan: (body: string | undefined) => body,
  buildAdaptiveExecutionPlan: vi.fn(async () => null),
}));

vi.mock("@/lib/company-skills/library", () => ({
  learnCompanySkill: vi.fn(async () => ({ id: "skill-learned" })),
}));

// Keep the REAL sendAgentMessage (the publish path under test); only the
// dispatcher's response write-back is captured instead of executed.
vi.mock("@/lib/harmony/agents/a2a", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/harmony/agents/a2a")>();
  return {
    ...original,
    respondToTask: vi.fn(async (payload) => {
      state.responses.push(payload);
      return null;
    }),
  };
});

vi.mock("@/lib/integrations/connector-runtime", () => ({
  runConnectorCapability: vi.fn(async () => ({
    ok: true,
    status: "executed",
    message: "ok",
    data: { ok: true },
  })),
}));

vi.mock("@/lib/agents/auditor/service", () => ({
  runGovernanceSweep: vi.fn(async () => ({ ok: true, remediations: 2 })),
  runAudit: vi.fn(async () => ({
    posture: "attention",
    score: 82,
    summary: "Mock audit posture.",
    counts: {},
    findings: [],
  })),
}));

vi.mock("@/lib/harmony/os/execution", () => ({
  executeWorkItem: vi.fn(async () => "completed"),
}));

describe("A2A publish path → workforce dispatcher (executionId regression)", () => {
  beforeEach(() => {
    state.messages = [];
    state.published = [];
    state.responses = [];
    state.activities = [];
    state.sequence = 0;
    process.env.AIOS_EVENT_MESH_WORKFORCE_EXECUTION = "true";
  });

  it("stamps context.executionId at publish time so the dispatcher does not dead-letter", async () => {
    const { delegateTask } = await import("@/lib/harmony/agents/a2a");
    const message = await delegateTask({
      userId: "user-1",
      companyId: "company-1",
      fromAgent: "harmony",
      toAgent: "auditor",
      subject: "Inspect readiness",
    });
    expect(message).not.toBeNull();

    const event = state.published.find((entry) => entry.eventType === "workforce.task.created");
    expect(event).toBeDefined();
    expect(event?.taskRef).toEqual({ type: "agent_message", id: message?.id });
    const executionId = event?.context?.executionId;
    expect(typeof executionId).toBe("string");
    expect(String(executionId).trim().length).toBeGreaterThan(0);

    const { handleWorkforceTaskCreated } = await import("@/lib/event-mesh/workforce-handlers");
    const deadLetter = vi.fn(async () => ({ ok: true, action: "dead_letter" as const }));
    const delivery = {
      deliveryId: "delivery-1",
      consumerName: "aios-workforce-dispatcher",
      receivedAt: "2026-07-13T00:00:00.000Z",
      attempt: 1,
      event: event as AiosEventEnvelope,
      acknowledge: vi.fn(async () => ({ ok: true, action: "ack" as const })),
      negativeAcknowledge: vi.fn(async () => ({ ok: true, action: "retry" as const })),
      deadLetter,
    };

    await handleWorkforceTaskCreated(delivery);

    expect(deadLetter).not.toHaveBeenCalled();
    expect(state.responses).toHaveLength(1);
    expect(state.responses[0]?.status).toBe("completed");
    expect(String(state.responses[0]?.outcome)).toContain("auditor_sweep");
  });
});
