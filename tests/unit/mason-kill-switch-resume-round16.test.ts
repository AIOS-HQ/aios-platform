import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Round 16 — kill-switch checkpoint 3 (approval resumption), composed
 * through the REAL resume spine and the REAL approve route.
 *
 * An approval granted before the workforce kill switch was thrown must
 * not execute after it. The composition mirrors mason-ci-flip-fix.test.ts:
 * the Mason handler and the data-access layer are doubled at their real
 * shapes, while the gate itself is the REAL shared assertion reading a
 * mocked workforce client — so the refusal tested here is the refusal
 * production produces. The route flips the payload only on
 * `ok || dispatched`; a kill-switch refusal is a pre-dispatch refusal
 * (dispatched: false), so the payload must stay pending and retryable.
 */

const h = vi.hoisted(() => {
  const buildPayload = () => ({
    approval_id: "approval-kill-switch-1",
    original_actor: "harmony",
    original_agent: "mason",
    original_domain: "engineering",
    original_action: "open_pull_request",
    original_params: {
      objective: "Create a note and open a pull request against beta-integration",
      repository: "AIOS-HQ/aios-platform",
      openPullRequest: true,
      executionId: "exec-kill-switch-1",
      policyDecision: {
        decision: "approval_required",
        requiresApproval: true,
        approvedAt: "2026-12-30T04:20:00.000Z",
      },
      taskContract: {
        requestedOutcome: "open_pull_request",
        executionIdentity: {
          executionId: "exec-kill-switch-1",
          requestId: "req-kill-switch-1",
          correlationId: "corr-kill-switch-1",
        },
        runtimeRequest: {
          branchName: "mason/kill-switch-test",
          baseBranch: "beta-integration",
          fileChanges: [{ path: "docs/kill-switch-test.md", content: "# note\n" }],
        },
      },
    },
    required_context: {},
    created_at: "2026-12-30T04:18:00.000Z",
    expires_at: "2099-01-01T00:00:00Z",
  });
  return {
    buildPayload,
    payloadStatus: "pending" as string,
    recorded: [] as Array<Record<string, unknown>>,
    handlerResult: null as unknown,
    handlerCalls: 0,
    approveApprovalCalls: [] as Array<[string, string]>,
    gateRow: { data: { kill_switch: true, lockdown: false }, error: null } as {
      data: unknown;
      error: unknown;
    },
    reset() {
      this.payloadStatus = "pending";
      this.recorded = [];
      this.handlerResult = null;
      this.handlerCalls = 0;
      this.approveApprovalCalls = [];
      this.gateRow = { data: { kill_switch: true, lockdown: false }, error: null };
    },
  };
});

const COMPLETED_RESULT = {
  status: "completed",
  summary: "Mason executed and the loop completed. (Julius retrieval: empty)",
  pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/566",
  previewUrl: null,
  diagnostics: { closedLoopTerminalState: "completed", runtimeInvoked: true },
};

vi.mock("@/lib/auth/user", () => ({
  getCurrentUser: vi.fn(async () => ({ id: "founder-1" })),
}));
vi.mock("@/lib/julius/wiring", () => ({
  resolvePrimaryCompanyId: vi.fn(async () => "company-1"),
}));
vi.mock("@/lib/event-mesh/publish", () => ({
  eventForReference: vi.fn((x: unknown) => x),
  publishAiosEventBestEffort: vi.fn(async () => {}),
}));
vi.mock("@/lib/workforce/mason-action", () => ({
  handleMasonEngineeringMessage: vi.fn(async () => {
    h.handlerCalls += 1;
    return h.handlerResult;
  }),
}));
vi.mock("@/lib/event-mesh/workforce-client", () => {
  function gateBuilder() {
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.eq = () => builder;
    builder.maybeSingle = async () => h.gateRow;
    return builder;
  }
  function genericBuilder() {
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.eq = () => builder;
    builder.order = () => builder;
    builder.insert = () => builder;
    builder.maybeSingle = async () => ({ data: null, error: null });
    builder.then = (resolve: (v: unknown) => void) => resolve({ data: null, error: null });
    return builder;
  }
  return {
    createWorkforceClient: vi.fn(async () => ({
      from: (table: string) => (table === "agent_autonomy_global" ? gateBuilder() : genericBuilder()),
    })),
    markEventMeshWorkerProcess: () => undefined,
    isEventMeshWorkerProcess: () => false,
    EVENT_MESH_WORKER_ENV: "AIOS_EVENT_MESH_WORKER",
  };
});
vi.mock("@/lib/harmony/autonomy/data-access", () => ({
  getApprovalPayload: vi.fn(async () =>
    h.payloadStatus === "pending" ? h.buildPayload() : null,
  ),
  getApprovedApprovalPayload: vi.fn(async () =>
    h.payloadStatus === "approved" ? h.buildPayload() : null,
  ),
  getApprovalById: vi.fn(async () => ({ ...h.buildPayload(), status: h.payloadStatus })),
  approveApproval: vi.fn(async (userId: string, approvalId: string) => {
    h.approveApprovalCalls.push([userId, approvalId]);
    h.payloadStatus = "approved";
    return true;
  }),
  rejectApproval: vi.fn(async () => true),
  recordExecutionResult: vi.fn(async (_userId: string, _companyId: string | null, result: Record<string, unknown>) => {
    const existing = h.recorded.findIndex((row) => row.execution_id === result.execution_id);
    if (existing >= 0) h.recorded[existing] = result;
    else h.recorded.push(result);
    return result;
  }),
  findExecutionResultByExecutionId: vi.fn(async (_u: string, _c: string | null, executionId: string) =>
    h.recorded.find((row) => row.execution_id === executionId) ?? null,
  ),
  findExecutionResultByRequestId: vi.fn(async (_u: string, _c: string | null, requestId: string) =>
    h.recorded.find((row) => row.request_id === requestId) ?? null,
  ),
  findExecutionResultByCorrelationId: vi.fn(async (_u: string, _c: string | null, correlationId: string) =>
    h.recorded.find((row) => row.correlation_id === correlationId) ?? null,
  ),
}));

function approveRequest() {
  return new Request("http://localhost/api/harmony/autonomy/approve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ approval_id: "approval-kill-switch-1", decision: "approve" }),
  });
}

beforeEach(() => {
  h.reset();
});

describe("checkpoint 3: approval resumption under the kill switch (real spine + real route)", () => {
  it("engaged switch: the approved Mason payload is NOT dispatched and NOT flipped — it stays pending and retryable", async () => {
    h.gateRow = { data: { kill_switch: true, lockdown: false }, error: null };
    h.handlerResult = COMPLETED_RESULT;

    const { POST } = await import("@/app/api/harmony/autonomy/approve/route");
    const res = await POST(approveRequest());
    const body = await res.json();

    // The Mason runtime was never invoked.
    expect(h.handlerCalls).toBe(0);
    // The payload was NOT flipped: it stays pending, so the Founder can
    // resume it once the switch clears.
    expect(h.approveApprovalCalls).toEqual([]);
    expect(h.payloadStatus).toBe("pending");
    expect(res.status).toBe(202);
    expect(body.status).toBe("approved_blocked");
    // The refusal is recorded honestly: blocked, kill-switch code,
    // recoverable (not a terminal prior).
    expect(h.recorded).toHaveLength(1);
    expect(h.recorded[0]?.status).toBe("blocked");
    expect((h.recorded[0]?.error as { code?: string } | null)?.code).toBe("workforce_kill_switch_engaged");
    expect((h.recorded[0]?.error as { recoverable?: boolean } | null)?.recoverable).toBe(true);
  });

  it("unreadable switch state: the resume also refuses, fail-closed, with the state-unavailable code", async () => {
    h.gateRow = { data: null, error: { message: "db unreachable" } };
    h.handlerResult = COMPLETED_RESULT;

    const { POST } = await import("@/app/api/harmony/autonomy/approve/route");
    const res = await POST(approveRequest());

    expect(h.handlerCalls).toBe(0);
    expect(h.approveApprovalCalls).toEqual([]);
    expect(h.payloadStatus).toBe("pending");
    expect(res.status).toBe(202);
    expect((h.recorded[0]?.error as { code?: string } | null)?.code).toBe(
      "workforce_kill_switch_state_unavailable",
    );
  });

  it("switch clears: the SAME payload then resumes, executes, and flips", async () => {
    h.gateRow = { data: { kill_switch: true, lockdown: false }, error: null };
    h.handlerResult = COMPLETED_RESULT;

    const { POST } = await import("@/app/api/harmony/autonomy/approve/route");
    const first = await POST(approveRequest());
    expect(first.status).toBe(202);
    expect(h.payloadStatus).toBe("pending");
    expect(h.handlerCalls).toBe(0);

    // The Founder clears the switch and approves again: the recorded
    // refusal was recoverable, so the resume re-dispatches for real.
    h.gateRow = { data: { kill_switch: false, lockdown: false }, error: null };
    const second = await POST(approveRequest());
    const secondBody = await second.json();

    expect(second.status).toBe(200);
    expect(secondBody.status).toBe("approved");
    expect(h.handlerCalls).toBe(1);
    expect(h.approveApprovalCalls).toEqual([["founder-1", "approval-kill-switch-1"]]);
    expect(h.payloadStatus).toBe("approved");
    expect(h.recorded[0]?.status).toBe("completed");
  });

  it("spine-level: an injected lockdown refusal returns dispatched: false and records the halt audit", async () => {
    const { resumeApprovedExecution } = await import("@/lib/harmony/autonomy/execution-resumption");
    type ResumeDeps = import("@/lib/harmony/autonomy/execution-resumption").ResumeDeps;

    const runMason = vi.fn(async () => COMPLETED_RESULT);
    const recordMasonExecutionHalt = vi.fn(async () => undefined);
    const deps: Partial<ResumeDeps> = {
      getApprovalPayload: async () => h.buildPayload() as never,
      getApprovedApprovalPayload: async () => null,
      recordExecutionResult: async (_u, _c, result) => result,
      findExecutionResultByExecutionId: async () => null,
      findExecutionResultByRequestId: async () => null,
      findExecutionResultByCorrelationId: async () => null,
      runConnector: async () => ({ ok: true, status: "completed", message: "ok" }),
      runMason,
      runWorkItem: async () => "completed",
      checkMasonExecutionAllowed: async () => ({
        allowed: false,
        decision: "lockdown",
        reason: "workforce_lockdown_active",
        cause: "engaged",
      }),
      recordMasonExecutionHalt,
      now: () => new Date("2026-12-30T04:25:00.000Z"),
    };

    const outcome = await resumeApprovedExecution("founder-1", "approval-kill-switch-1", "company-1", deps);

    expect(outcome.ok).toBe(false);
    expect(outcome.dispatched).toBe(false);
    expect(outcome.error).toBe("workforce_lockdown_active");
    expect(runMason).not.toHaveBeenCalled();
    expect(outcome.execution_result?.status).toBe("blocked");
    expect(outcome.execution_result?.error?.code).toBe("workforce_lockdown_active");
    expect(outcome.execution_result?.error?.recoverable).toBe(true);
    expect(recordMasonExecutionHalt).toHaveBeenCalledTimes(1);
    expect(recordMasonExecutionHalt).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "founder-1",
        gate: expect.objectContaining({ decision: "lockdown", reason: "workforce_lockdown_active" }),
      }),
    );
  });
});
