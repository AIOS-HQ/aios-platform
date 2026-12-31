import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Round 16 — kill-switch wiring.
 *
 * The workforce kill switch / lockdown live in `agent_autonomy_global`;
 * until this round nothing on Mason's execution path consulted them.
 * These tests pin the brake at the real seams:
 *  - the shared fail-closed assertion itself (against a mocked workforce
 *    client — the same client the assertion reads in production),
 *  - checkpoint 1 (handler entry) and checkpoint 4 (inside the closed
 *    loop) composed through the REAL handler + REAL closed loop with
 *    only the production runtime doubled,
 *  - the closed loop's correction/remediation checkpoints with stub
 *    adapters,
 *  - checkpoint 5 (the production runtime's readiness gate).
 * Checkpoint 2 (worker dispatch) shares checkpoint 1's handler seam and
 * the same assertion; checkpoint 3 (approval resumption) is composed
 * through the real spine + approve route in
 * mason-kill-switch-resume-round16.test.ts.
 */

type GateRead = { data: unknown; error: unknown } | "throw";

const h = vi.hoisted(() => ({
  gateQueue: [] as GateRead[],
  gateFallback: { data: null, error: null } as GateRead,
  ledgerInserts: [] as Array<Record<string, unknown>>,
  auditInserts: [] as Array<Record<string, unknown>>,
  auditClientThrows: false,
  reset() {
    this.gateQueue = [];
    this.gateFallback = { data: null, error: null };
    this.ledgerInserts = [];
    this.auditInserts = [];
    this.auditClientThrows = false;
  },
}));

const ALLOWED_ROW: GateRead = { data: { kill_switch: false, lockdown: false }, error: null };
const ENGAGED_ROW: GateRead = { data: { kill_switch: true, lockdown: false }, error: null };
const LOCKDOWN_ROW: GateRead = { data: { kill_switch: false, lockdown: true }, error: null };

vi.mock("@/lib/event-mesh/workforce-client", () => {
  function gateBuilder() {
    const next = h.gateQueue.length ? h.gateQueue.shift()! : h.gateFallback;
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.eq = () => builder;
    builder.maybeSingle = async () => {
      if (next === "throw") throw new Error("workforce_client_unavailable");
      return next;
    };
    return builder;
  }
  function ledgerBuilder() {
    const builder: Record<string, unknown> = {};
    let inserted: Record<string, unknown> | null = null;
    builder.insert = (row: Record<string, unknown>) => {
      inserted = row;
      h.ledgerInserts.push(row);
      return builder;
    };
    builder.select = () => builder;
    builder.eq = () => builder;
    builder.order = () => builder;
    builder.maybeSingle = async () => ({ data: inserted, error: null });
    // Awaited directly by the timeline list query.
    builder.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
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
      from: (table: string) =>
        table === "agent_autonomy_global"
          ? gateBuilder()
          : table === "mason_execution_events"
            ? ledgerBuilder()
            : genericBuilder(),
    })),
    markEventMeshWorkerProcess: () => undefined,
    isEventMeshWorkerProcess: () => false,
    EVENT_MESH_WORKER_ENV: "AIOS_EVENT_MESH_WORKER",
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => {
    if (h.auditClientThrows) {
      throw new Error("`cookies` was called outside a request scope. Read more: https://nextjs.org/docs/messages/next-dynamic-api-wrong-context");
    }
    return {
      from: (table: string) => ({
        insert: async (row: Record<string, unknown>) => {
          if (table === "agent_autonomy_audit") h.auditInserts.push(row);
          return { error: null };
        },
      }),
    };
  }),
}));

const runtime = vi.hoisted(() => ({
  runMasonProductionRuntime: vi.fn(),
}));
vi.mock("@/lib/harmony/code/mason-production-runtime", () => ({
  runMasonProductionRuntime: runtime.runMasonProductionRuntime,
}));

vi.mock("@/lib/workforce/mason-learning", () => ({
  recordMasonEngineeringLearning: vi.fn(async () => undefined),
}));

vi.mock("@/lib/harmony/autonomy/data-access", () => ({
  getActiveDirectives: vi.fn(async () => []),
  createApprovalPayload: vi.fn(async () => null),
}));

beforeEach(() => {
  h.reset();
  runtime.runMasonProductionRuntime.mockReset();
  runtime.runMasonProductionRuntime.mockImplementation(async () => ({
    status: "blocked",
    summary: "Awaiting Founder approval. Approval ID: approval-test. Founder approval required.",
    pullRequestUrl: null,
    previewUrl: null,
    executionId: "exec-test",
    branch: null,
    commitSha: null,
    pullRequestNumber: null,
    validationMode: "external_ci",
  }));
});

// ---------------------------------------------------------------------------
// The shared assertion
// ---------------------------------------------------------------------------

describe("assertMasonExecutionAllowed (the shared kill-switch gate)", () => {
  it("refuses when the kill switch is engaged", async () => {
    h.gateFallback = ENGAGED_ROW;
    const { assertMasonExecutionAllowed } = await import("@/lib/workforce/autonomy");
    const gate = await assertMasonExecutionAllowed("founder-1");
    expect(gate).toEqual({
      allowed: false,
      decision: "kill_switch",
      reason: "workforce_kill_switch_engaged",
      cause: "engaged",
    });
  });

  it("refuses when lockdown is active", async () => {
    h.gateFallback = LOCKDOWN_ROW;
    const { assertMasonExecutionAllowed } = await import("@/lib/workforce/autonomy");
    const gate = await assertMasonExecutionAllowed("founder-1");
    expect(gate).toEqual({
      allowed: false,
      decision: "lockdown",
      reason: "workforce_lockdown_active",
      cause: "engaged",
    });
  });

  it("allows when the row shows both switches off", async () => {
    h.gateFallback = ALLOWED_ROW;
    const { assertMasonExecutionAllowed } = await import("@/lib/workforce/autonomy");
    expect(await assertMasonExecutionAllowed("founder-1")).toEqual({ allowed: true });
  });

  it("fails closed when no row exists — a missing row means the state cannot be loaded (Divergence Round, audit D-2)", async () => {
    // SUPERSEDED BEHAVIOR: this test previously pinned the diverged
    // reading (absent row → DEFAULT_GLOBAL → allowed). Design §1.4
    // governs: state that cannot be loaded is treated as halted, and a
    // missing agent_autonomy_global row is exactly that. getAutonomyState
    // still defaults an absent row for display purposes; the execution
    // gate no longer does.
    h.gateFallback = { data: null, error: null };
    const { assertMasonExecutionAllowed } = await import("@/lib/workforce/autonomy");
    const gate = await assertMasonExecutionAllowed("founder-1");
    expect(gate).toEqual({
      allowed: false,
      decision: "kill_switch",
      reason: "workforce_kill_switch_state_unavailable",
      cause: "state_unavailable",
    });
  });

  it("fails closed when the read errors", async () => {
    h.gateFallback = { data: null, error: { message: "connection reset" } };
    const { assertMasonExecutionAllowed } = await import("@/lib/workforce/autonomy");
    const gate = await assertMasonExecutionAllowed("founder-1");
    expect(gate).toEqual({
      allowed: false,
      decision: "kill_switch",
      reason: "workforce_kill_switch_state_unavailable",
      cause: "state_unavailable",
    });
  });

  it("fails closed when the client cannot be built", async () => {
    h.gateFallback = "throw";
    const { assertMasonExecutionAllowed } = await import("@/lib/workforce/autonomy");
    const gate = await assertMasonExecutionAllowed("founder-1");
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) expect(gate.reason).toBe("workforce_kill_switch_state_unavailable");
  });

  it("fails closed on a malformed row (non-boolean switch fields)", async () => {
    h.gateFallback = { data: { kill_switch: "on", lockdown: false }, error: null };
    const { assertMasonExecutionAllowed } = await import("@/lib/workforce/autonomy");
    const gate = await assertMasonExecutionAllowed("founder-1");
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) expect(gate.reason).toBe("workforce_kill_switch_state_unavailable");
  });

  it("fails closed with no user id", async () => {
    const { assertMasonExecutionAllowed } = await import("@/lib/workforce/autonomy");
    expect((await assertMasonExecutionAllowed("")).allowed).toBe(false);
  });
});

describe("recordMasonExecutionHalt (the audit row)", () => {
  it("records an autonomy audit row naming the gate decision and reason", async () => {
    const { recordMasonExecutionHalt } = await import("@/lib/workforce/autonomy");
    await recordMasonExecutionHalt({
      userId: "founder-1",
      companyId: "company-1",
      action: "Mason: open a PR",
      gate: {
        allowed: false,
        decision: "lockdown",
        reason: "workforce_lockdown_active",
        cause: "engaged",
      },
    });
    expect(h.auditInserts).toHaveLength(1);
    expect(h.auditInserts[0]).toMatchObject({
      agent: "mason",
      decision: "lockdown",
      detail: "workforce_lockdown_active (engaged)",
    });
  });

  it("never throws when the audit client cannot be built", async () => {
    h.auditClientThrows = true;
    const { recordMasonExecutionHalt } = await import("@/lib/workforce/autonomy");
    await expect(
      recordMasonExecutionHalt({
        userId: "founder-1",
        companyId: null,
        action: "Mason: open a PR",
        gate: {
          allowed: false,
          decision: "kill_switch",
          reason: "workforce_kill_switch_engaged",
          cause: "engaged",
        },
      }),
    ).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Checkpoints 1 + 4 through the real handler and real closed loop
// ---------------------------------------------------------------------------

describe("handler checkpoints (real handler, real closed loop, doubled runtime)", () => {
  it("checkpoint 1: an engaged switch refuses at handler entry — nothing executes, the halt is recorded", async () => {
    h.gateFallback = ENGAGED_ROW;
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");

    const result = await handleMasonEngineeringMessage({
      userId: "founder-1",
      message: "Mason: create a branch and open a pull request.",
    });

    expect(result.status).toBe("blocked");
    expect(result.summary).toContain("workforce_kill_switch_engaged");
    // Nothing executed: the production runtime was never invoked, and
    // the result says so (the resume spine reads runtimeInvoked to keep
    // such a refusal un-flipped and retryable).
    expect(runtime.runMasonProductionRuntime).not.toHaveBeenCalled();
    expect(result.diagnostics?.runtimeInvoked).toBe(false);
    expect(result.diagnostics?.killSwitchReason).toBe("workforce_kill_switch_engaged");
    // Recorded honestly: a ledger event naming the kill switch, and an
    // autonomy audit row with the kill_switch decision.
    const haltEvent = h.ledgerInserts.find((row) => row.event_type === "execution_cancelled");
    expect(haltEvent).toMatchObject({
      operation_type: "kill_switch_gate",
      result_status: "blocked",
      failure_classification: "workforce_kill_switch_engaged",
    });
    expect(h.auditInserts.some((row) => row.decision === "kill_switch")).toBe(true);
  });

  it("checkpoint 1: an unreadable switch state also refuses at entry (fail-closed)", async () => {
    h.gateFallback = { data: null, error: { message: "db unreachable" } };
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");

    const result = await handleMasonEngineeringMessage({
      userId: "founder-1",
      message: "Mason: create a branch and open a pull request.",
    });

    expect(result.status).toBe("blocked");
    expect(result.summary).toContain("workforce_kill_switch_state_unavailable");
    expect(runtime.runMasonProductionRuntime).not.toHaveBeenCalled();
    expect(result.diagnostics?.runtimeInvoked).toBe(false);
  });

  it("checkpoint 4: a switch thrown mid-run stops the loop at execution_started, before the runtime runs", async () => {
    // First read (handler entry): allowed. Second read (the loop's
    // execution_started checkpoint): engaged.
    h.gateQueue = [ALLOWED_ROW, ENGAGED_ROW];
    h.gateFallback = ENGAGED_ROW;
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");

    const result = await handleMasonEngineeringMessage({
      userId: "founder-1",
      message: "Mason: create a branch and open a pull request.",
    });

    expect(result.status).toBe("blocked");
    expect(result.summary).toContain("workforce_kill_switch_engaged");
    expect(result.summary).toContain("was not invoked");
    expect(runtime.runMasonProductionRuntime).not.toHaveBeenCalled();
    expect(result.diagnostics?.runtimeInvoked).toBe(false);
    expect(result.diagnostics?.closedLoopTerminalState).toBe("failed");
    // The loop recorded the refusal as its terminal ledger detail.
    const failedEvent = h.ledgerInserts.find(
      (row) => row.runtime_state === "failed" && row.operation_type === "mason_closed_loop",
    );
    expect(failedEvent?.summary).toBe("workforce_kill_switch_engaged");
  });

  it("allowed throughout: the normal approval-pause flow is unchanged", async () => {
    h.gateFallback = ALLOWED_ROW;
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");

    const result = await handleMasonEngineeringMessage({
      userId: "founder-1",
      message: "Mason: create a branch and open a pull request.",
    });

    expect(runtime.runMasonProductionRuntime).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("blocked");
    expect(result.summary).toContain("Awaiting Founder approval");
    expect(result.summary).not.toContain("kill switch");
    expect(result.diagnostics?.killSwitchReason).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Checkpoint 4 inside the closed loop (stub adapters)
// ---------------------------------------------------------------------------

describe("closed-loop checkpoints (stub adapters)", () => {
  async function loadLoop() {
    return import("@/lib/workforce/mason-closed-loop");
  }

  function baseAdapters(overrides: Record<string, unknown> = {}) {
    return {
      retrieveContext: vi.fn(async () => ({ found: true, status: "found" })),
      createPlan: vi.fn(async () => ({ summary: "plan" })),
      runExecution: vi.fn(async () => ({ ok: true })),
      runValidation: vi.fn(async () => ({ ok: true })),
      planCorrection: vi.fn(async () => ({ detail: "correction-plan" })),
      runCorrection: vi.fn(async () => ({ ok: true })),
      createCommit: vi.fn(async () => ({ commitSha: "sha1" })),
      pushBranch: vi.fn(async () => ({ branch: "mason/exec-1" })),
      createPullRequest: vi.fn(async () => ({ prNumber: 101 })),
      readCiStatus: vi.fn(async () => ({ status: "passed", requiredChecksPassed: true })),
      decideRemediation: vi.fn(async () => ({ run: true, detail: "remediate" })),
      runRemediation: vi.fn(async () => ({ ok: true })),
      evaluateMergeGate: vi.fn(async () => ({ ready: true })),
      performMerge: vi.fn(async () => ({ mergedSha: "merge-sha" })),
      writeJulius: vi.fn(async () => undefined),
      appendLedger: vi.fn(async () => undefined),
      buildFinalReport: vi.fn(
        async ({ terminalState, states, validationAttempts, ciAttempts, ciPassed, merged, unresolvedGate }: Record<string, unknown>) => ({
          terminalState,
          merged,
          ciPassed,
          unresolvedGate,
          validationAttempts,
          ciAttempts,
          states: (states as Array<{ state: string }>).map((s) => s.state),
        }),
      ),
      loadSnapshot: vi.fn(async () => null),
      saveSnapshot: vi.fn(async () => undefined),
      ...overrides,
    };
  }

  const input = {
    executionId: "exec-1",
    correlationId: "corr-1",
    companyId: "co-1",
    actorId: "founder-1",
    objective: "Fix lint and open PR",
  };

  it("refusal at execution_started: the runtime never runs and the run records failed with the reason", async () => {
    const { runMasonClosedLoopExecution } = await loadLoop();
    const adapters = baseAdapters({
      checkExecutionAllowed: vi.fn(async () => ({ allowed: false, reason: "workforce_kill_switch_engaged" })),
    });

    const result = await runMasonClosedLoopExecution(
      input,
      adapters as never,
      { maxValidationCorrectionAttempts: 2, maxCiRemediationAttempts: 2 },
    );

    expect(result.terminalState).toBe("failed");
    expect(adapters.runExecution).not.toHaveBeenCalled();
    const ledgerCalls = (adapters.appendLedger as ReturnType<typeof vi.fn>).mock.calls;
    const failedAppend = ledgerCalls.find((call) => (call[0] as { state: string }).state === "failed");
    expect((failedAppend?.[0] as { detail?: string })?.detail).toBe("workforce_kill_switch_engaged");
  });

  it("refusal before a correction attempt: the run escalates and no correction is planned or run", async () => {
    const { runMasonClosedLoopExecution } = await loadLoop();
    const adapters = baseAdapters({
      runValidation: vi.fn(async () => ({ ok: false, detail: "lint_failed" })),
      checkExecutionAllowed: vi.fn(async ({ checkpoint }: { checkpoint: string }) =>
        checkpoint === "correction_attempt"
          ? { allowed: false, reason: "workforce_lockdown_active" }
          : { allowed: true },
      ),
    });

    const result = await runMasonClosedLoopExecution(
      input,
      adapters as never,
      { maxValidationCorrectionAttempts: 3, maxCiRemediationAttempts: 2 },
    );

    expect(result.terminalState).toBe("escalated");
    expect(adapters.planCorrection).not.toHaveBeenCalled();
    expect(adapters.runCorrection).not.toHaveBeenCalled();
    const ledgerCalls = (adapters.appendLedger as ReturnType<typeof vi.fn>).mock.calls;
    const escalatedAppend = ledgerCalls.find((call) => (call[0] as { state: string }).state === "escalated");
    expect((escalatedAppend?.[0] as { detail?: string })?.detail).toBe("workforce_lockdown_active");
  });

  it("refusal before a remediation attempt: the run escalates and no remediation is decided or run", async () => {
    const { runMasonClosedLoopExecution } = await loadLoop();
    const runtimeResult = {
      status: "completed",
      summary: "runtime done",
      pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/101",
      previewUrl: null,
      executionId: "exec-1",
      branch: "mason/exec-1",
      commitSha: "sha1",
      pullRequestNumber: 101,
      validationMode: "external_ci",
    };
    const adapters = baseAdapters({
      runExecution: vi.fn(async () => runtimeResult),
      readCiStatus: vi.fn(async () => ({ status: "failed", requiredChecksPassed: false, detail: "validate_failed", headSha: "sha1" })),
      checkExecutionAllowed: vi.fn(async ({ checkpoint }: { checkpoint: string }) =>
        checkpoint === "remediation_attempt"
          ? { allowed: false, reason: "workforce_kill_switch_engaged" }
          : { allowed: true },
      ),
    });

    const result = await runMasonClosedLoopExecution(
      input,
      adapters as never,
      { maxValidationCorrectionAttempts: 2, maxCiRemediationAttempts: 3 },
    );

    expect(result.terminalState).toBe("escalated");
    expect(adapters.decideRemediation).not.toHaveBeenCalled();
    expect(adapters.runRemediation).not.toHaveBeenCalled();
  });

  it("allowed at every checkpoint: the happy path still merges", async () => {
    const { runMasonClosedLoopExecution } = await loadLoop();
    const checkExecutionAllowed = vi.fn(async () => ({ allowed: true }));
    const adapters = baseAdapters({ checkExecutionAllowed });

    const result = await runMasonClosedLoopExecution(
      input,
      adapters as never,
      { maxValidationCorrectionAttempts: 2, maxCiRemediationAttempts: 2 },
    );

    expect(result.terminalState).toBe("merged");
    expect(checkExecutionAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ checkpoint: "execution_started" }),
    );
  });
});

// ---------------------------------------------------------------------------
// Checkpoint 5: the production runtime's readiness gate
// ---------------------------------------------------------------------------

describe("readiness gate checkpoint (determineMasonExecutionReadiness)", () => {
  it("an engaged switch blocks readiness even for a founder-approved execution", async () => {
    h.gateFallback = ENGAGED_ROW;
    const { determineMasonExecutionReadiness } = await import("@/lib/harmony/autonomy/mason-integration");

    const readiness = await determineMasonExecutionReadiness(
      "founder-1",
      "company-1",
      "open a pull request",
      "AIOS-HQ/aios-platform",
      0,
      true,
    );

    expect(readiness.is_blocked).toBe(true);
    expect(readiness.ready_now).toBe(false);
    expect(readiness.requires_approval).toBe(false);
    expect(readiness.reason).toContain("workforce_kill_switch_engaged");
  });

  it("an allowed switch leaves readiness to the policy engine (founder approval executes)", async () => {
    h.gateFallback = ALLOWED_ROW;
    const { determineMasonExecutionReadiness } = await import("@/lib/harmony/autonomy/mason-integration");

    const readiness = await determineMasonExecutionReadiness(
      "founder-1",
      "company-1",
      "open a pull request",
      "AIOS-HQ/aios-platform",
      0,
      true,
    );

    expect(readiness.is_blocked).toBe(false);
    expect(readiness.ready_now).toBe(true);
  });
});
