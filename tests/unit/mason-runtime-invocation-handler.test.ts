import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Runtime-invocation fix at the handler seam (fixes 1 + 3):
 *  - handleMasonEngineeringMessage passes its already-computed verified
 *    `approved` boolean into the closed loop as `resumeApproved`, so only a
 *    genuine approved resumption can resume an approval pause.
 *  - When the loop short-circuits and the production runtime is never
 *    invoked, the handler returns a structured blocked result naming the
 *    snapshot terminal state instead of throwing
 *    mason_production_runtime_not_invoked (which the resume spine used to
 *    record as an opaque resume_exception).
 */

const runLoopMock = vi.fn();

vi.mock("@/lib/julius/mason-retrieval", () => ({
  retrieveMasonExecutionContext: vi.fn(async (input: Record<string, unknown>) => ({
    status: "found",
    context: {
      company_id: (input.context as Record<string, unknown>).company_id,
      user_id: (input.context as Record<string, unknown>).user_id,
      actor_id: "mason",
      execution_id: (input.context as Record<string, unknown>).execution_id,
      correlation_id: (input.context as Record<string, unknown>).correlation_id,
      causation_id: null,
      worker_id: "mason",
      source_type: "mason_runtime",
      source_id: (input.context as Record<string, unknown>).source_id,
      timestamp: new Date().toISOString(),
      trace: (input.context as Record<string, unknown>).trace,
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
    executionId: "exec",
    branch: null,
    commitSha: null,
    pullRequestNumber: null,
    validationMode: "external_ci",
  })),
}));

const baseMessage = {
  userId: "founder-1",
  companyId: "co-1",
  message: "Create branch mason/test and open PR",
  requestedOutcome: "create_branch" as const,
  branchName: "mason/test",
  repository: "AIOS-HQ/aios-platform",
};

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

describe("mason-action runtime-invocation fix", () => {
  beforeEach(() => {
    runLoopMock.mockReset();
  });

  it("passes resumeApproved=true to the loop for a verified approved_payload resumption", async () => {
    runLoopMock.mockImplementation(async () => ({
      executionId: "exec-1",
      correlationId: "corr-1",
      terminalState: "completed",
      states: [],
      report: { terminalState: "completed" },
    }));
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");

    await handleMasonEngineeringMessage({
      ...baseMessage,
      requesterAuthorization: { role: "founder", verified: true, source: "approved_payload" },
    });

    expect(runLoopMock).toHaveBeenCalledTimes(1);
    const [loopInput] = runLoopMock.mock.calls[0] as [Record<string, unknown>];
    expect(loopInput.resumeApproved).toBe(true);
  });

  it("passes resumeApproved=false for an unverified caller", async () => {
    runLoopMock.mockImplementation(async (_input, adapters) => {
      await (adapters as { runExecution: (i: unknown) => Promise<unknown> }).runExecution({
        ...(_input as Record<string, unknown>),
        plan: { summary: "grounded" },
      });
      return {
        executionId: "exec-1",
        correlationId: "corr-1",
        terminalState: "completed",
        states: [],
        report: { terminalState: "completed" },
      };
    });
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");

    await handleMasonEngineeringMessage({
      ...baseMessage,
      requesterAuthorization: { role: "system", verified: false, source: "trusted_runtime" },
    });

    const [loopInput] = runLoopMock.mock.calls[0] as [Record<string, unknown>];
    expect(loopInput.resumeApproved).toBe(false);
  });

  it("returns a structured blocked result naming the snapshot state when the loop short-circuits", async () => {
    // Short-circuit: the loop returns a terminal report WITHOUT ever
    // calling the runExecution adapter, so productionResult stays null.
    runLoopMock.mockImplementation(async () => ({
      executionId: "exec-1",
      correlationId: "corr-1",
      terminalState: "awaiting_founder_approval",
      states: [],
      report: { terminalState: "awaiting_founder_approval" },
    }));
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");

    const result = await handleMasonEngineeringMessage({
      ...baseMessage,
      requesterAuthorization: { role: "founder", verified: true, source: "server_session" },
    });

    expect(result.status).toBe("blocked");
    expect(result.summary).toContain("awaiting_founder_approval");
    expect(result.summary).toContain("was not invoked");
    expect(result.pullRequestUrl).toBeNull();
    const diagnostics = result.diagnostics as unknown as Record<string, unknown> | undefined;
    expect(diagnostics?.closedLoopTerminalState).toBe("awaiting_founder_approval");
  });
});
