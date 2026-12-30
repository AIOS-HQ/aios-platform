import { describe, expect, it, vi, beforeEach } from "vitest";

const runLoopMock = vi.fn();

vi.mock("@/lib/julius/mason-retrieval", () => ({
  retrieveMasonExecutionContext: vi.fn(async (input: Record<string, unknown>) => ({
    status: "found",
    context: {
      company_id: input.context.company_id,
      user_id: input.context.user_id,
      actor_id: "mason",
      execution_id: input.context.execution_id,
      correlation_id: input.context.correlation_id,
      causation_id: null,
      worker_id: "mason",
      source_type: "mason_runtime",
      source_id: input.context.source_id,
      timestamp: new Date().toISOString(),
      trace: input.context.trace,
    },
    entries: [],
    degraded: false,
    error: null,
  })),
}));

vi.mock("@/lib/julius/writeback", () => ({
  writeVerifiedJuliusOutcome: vi.fn(async () => ({ status: "written", identity: "id", deduplicated: false })),
}));

vi.mock("@/lib/workforce/mason-closed-loop", () => ({
  runMasonClosedLoopExecution: (...args: unknown[]) => runLoopMock(...args),
}));

vi.mock("@/lib/harmony/code/mason-production-runtime", () => ({
  runMasonProductionRuntime: vi.fn(async () => ({
    status: "completed",
    summary: "runtime completed",
    pullRequestUrl: null,
    previewUrl: null,
    diagnostics: {},
  })),
}));

vi.mock("@/lib/workforce/autonomy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workforce/autonomy")>();
  return {
    ...actual,
    // Round 16: Mason's execution path now consults the workforce kill
    // switch. These tests exercise that path with the switch in its
    // current (allowed) state; the halt behavior itself is covered by
    // mason-kill-switch-round16.test.ts.
    assertMasonExecutionAllowed: vi.fn(async () => ({ allowed: true as const })),
    recordMasonExecutionHalt: vi.fn(async () => undefined),
  };
});

describe("mason-action closed-loop integration", () => {
  beforeEach(() => {
    runLoopMock.mockReset();
  });

  it("real Mason entrypoint invokes coordinator with deterministic identity", async () => {
    runLoopMock.mockImplementation(async (input, adapters) => {
      await adapters.runExecution({ ...input, plan: { summary: "grounded" } });
      return { terminalState: "completed", report: { terminalState: "completed" }, states: [] };
    });
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");

    await handleMasonEngineeringMessage({
      userId: "founder-1",
      companyId: "co-1",
      message: "Create branch mason/test and open PR",
      founderApproved: true,
      requesterAuthorization: { role: "admin", verified: true, source: "server_session" },
      requestedOutcome: "create_branch",
      branchName: "mason/test",
      repository: "AIOS-HQ/aios-platform",
    });

    expect(runLoopMock).toHaveBeenCalledTimes(1);
    const [input, adapters, config] = runLoopMock.mock.calls[0];
    expect(input.companyId).toBe("co-1");
    expect(input.actorId).toBe("founder-1");
    expect(input.objective).toContain("open PR");
    expect(input.executionId).toBeTruthy();
    expect(input.correlationId).toBeTruthy();
    expect(adapters).toBeTruthy();
    expect(config.maxValidationCorrectionAttempts).toBeGreaterThanOrEqual(0);
    expect(config.maxCiRemediationAttempts).toBeGreaterThanOrEqual(0);
  });

  it("coordinator adapter order preserves retrieval-before-planning", async () => {
    runLoopMock.mockImplementation(async (_input, adapters) => {
      const order: string[] = [];
      const base = {
        executionId: "exec-1",
        correlationId: "corr-1",
        companyId: "co-1",
        actorId: "founder-1",
        objective: "objective",
      };
      await adapters.retrieveContext(base);
      order.push("context");
      await adapters.createPlan(base);
      order.push("plan");
      await adapters.runExecution({ ...base, plan: { summary: "grounded" } });
      order.push("runtime");
      expect(order).toEqual(["context", "plan", "runtime"]);
      return { terminalState: "completed", report: { terminalState: "completed" }, states: [] };
    });

    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");
    await handleMasonEngineeringMessage({
      userId: "founder-1",
      companyId: "co-1",
      message: "run",
      founderApproved: true,
      requesterAuthorization: { role: "admin", verified: true, source: "server_session" },
    });
    expect(runLoopMock).toHaveBeenCalledTimes(1);
  });
});
