import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMasonEngineeringTaskContract } from "@/lib/harmony/code/mason-engineering-task";
import { createMasonExecutionIdentity } from "@/lib/harmony/code/mason-execution-identity";
import { MASON_DEFAULT_AUTONOMY_LEVEL } from "@/lib/harmony/code/mason-production-runtime";
import {
  evaluateMasonLedgerCompleteness,
  summarizeMasonLedgerRuns,
} from "@/lib/harmony/code/mason-ledger-completeness";
import type { MasonExecutionLedgerEvent } from "@/lib/harmony/code/mason-ledger";
import {
  runMasonClosedLoopExecution,
  type MasonClosedLoopAdapters,
  type MasonClosedLoopConfig,
  type MasonClosedLoopInput,
} from "@/lib/workforce/mason-closed-loop";
import { classifyMasonTransientError } from "@/lib/workforce/mason-transient-retry";
import type { FounderDirective } from "@/lib/harmony/autonomy/types";

/**
 * Round 18 — the autonomy raise.
 *
 * The raise is a level plus a contract change, not a bypass: these tests
 * pin the shipped level, prove non-protected work executes at the real
 * readiness seam while protected work still pauses for a persisted
 * Founder approval payload, prove the signature lines hold in the
 * policy engine (directive denial + approval-class + destructive), and
 * cover the pieces the raise turns on — live 3/3 correction budgets,
 * the one-shot transient execution retry under the kill switch, and
 * the ledger completeness check.
 */

const getActiveDirectivesMock = vi.fn(async () => [] as FounderDirective[]);
const createApprovalPayloadMock = vi.fn(async (_userId: string, _companyId: string | null, payload: unknown) => payload);

vi.mock("@/lib/harmony/autonomy/data-access", () => ({
  getActiveDirectives: (...args: unknown[]) => getActiveDirectivesMock(...(args as [])),
  createApprovalPayload: (...args: unknown[]) => createApprovalPayloadMock(...(args as [string, string | null, unknown])),
}));

vi.mock("@/lib/workforce/autonomy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workforce/autonomy")>();
  return {
    ...actual,
    assertMasonExecutionAllowed: vi.fn(async () => ({ allowed: true as const })),
    recordMasonExecutionHalt: vi.fn(async () => undefined),
  };
});

function task(path: string) {
  const executionIdentity = createMasonExecutionIdentity({
    userId: "founder-1",
    companyId: "company-1",
    actorId: "founder-1",
    source: "founder_session",
    repository: "AIOS-HQ/aios-platform",
    objective: "Ship the change",
    correlationId: "round18",
  });
  return createMasonEngineeringTaskContract({
    objective: "Ship the change",
    repository: "AIOS-HQ/aios-platform",
    executionIdentity,
    requestedOutcome: "open_pull_request",
    branchName: "mason/round18",
    fileChanges: [{ path, content: "export const shipped = true;\n" }],
  });
}

const STANDING_DIRECTIVE: FounderDirective = {
  id: "directive-standing-mason",
  founder_id: "founder-1",
  agent: "mason",
  domain: "engineering",
  allowed_actions: ["create_branch", "commit_file", "open_pull_request", "create_issue"],
  denied_actions: ["merge_pull_request", "deploy_production", "delete_repository"],
  status: "active",
  granted_at: "2026-12-30T00:00:00.000Z",
  created_at: "2026-12-30T00:00:00.000Z",
  updated_at: "2026-12-30T00:00:00.000Z",
};

describe("Round 18 — the raise itself", () => {
  beforeEach(() => {
    getActiveDirectivesMock.mockReset();
    getActiveDirectivesMock.mockResolvedValue([]);
    createApprovalPayloadMock.mockClear();
  });

  it("ships autonomy level 3 (AUTONOMOUS) as Mason's default", () => {
    expect(MASON_DEFAULT_AUTONOMY_LEVEL).toBe(3);
  });

  it("task contract: non-protected work no longer requires approval; protected work still does", () => {
    const open = task("src/lib/harmony/oversight/snapshot.ts");
    expect(open.approvalRequirements.required).toBe(false);
    expect(open.approvalRequirements.level).toBeNull();

    const guarded = task("src/lib/auth/roles.ts");
    expect(guarded.approvalRequirements.required).toBe(true);
    expect(guarded.approvalRequirements.level).toBe("founder");
    expect(guarded.approvalRequirements.reasons.join(" ")).toContain("protected");
  });

  it("non-protected work order proceeds WITHOUT an approval pause at the shipped level", async () => {
    const { determineMasonExecutionReadiness } = await import("@/lib/harmony/autonomy/mason-integration");
    const contract = task("src/lib/harmony/oversight/snapshot.ts");
    const readiness = await determineMasonExecutionReadiness(
      "founder-1",
      "company-1",
      contract.objective,
      contract.repository,
      MASON_DEFAULT_AUTONOMY_LEVEL,
      false,
      { taskContract: contract },
    );
    expect(readiness).toMatchObject({ ready_now: true, requires_approval: false, is_blocked: false });
    expect(createApprovalPayloadMock).not.toHaveBeenCalled();
  });

  it("protected-path work order STILL pauses for Founder approval at the shipped level", async () => {
    const { determineMasonExecutionReadiness } = await import("@/lib/harmony/autonomy/mason-integration");
    const contract = task("src/lib/billing/invoice.ts");
    const readiness = await determineMasonExecutionReadiness(
      "founder-1",
      "company-1",
      contract.objective,
      contract.repository,
      MASON_DEFAULT_AUTONOMY_LEVEL,
      false,
      { taskContract: contract },
    );
    expect(readiness).toMatchObject({ ready_now: false, requires_approval: true, is_blocked: false });
    expect(createApprovalPayloadMock).toHaveBeenCalledTimes(1);
  });

  it("the standing directive authorizes routine work even at level 0 (Rule 1 outranks the level)", async () => {
    getActiveDirectivesMock.mockResolvedValue([STANDING_DIRECTIVE]);
    const { determineMasonExecutionReadiness } = await import("@/lib/harmony/autonomy/mason-integration");
    const contract = task("src/lib/harmony/oversight/snapshot.ts");
    const readiness = await determineMasonExecutionReadiness(
      "founder-1",
      "company-1",
      contract.objective,
      contract.repository,
      0,
      false,
      { taskContract: contract },
    );
    expect(readiness).toMatchObject({ ready_now: true, requires_approval: false, is_blocked: false });
    expect(createApprovalPayloadMock).not.toHaveBeenCalled();
  });

  it("signature lines hold in the engine: merge/deploy/delete never execute at the shipped level", async () => {
    const { evaluateMasonExecutionPolicy } = await import("@/lib/harmony/autonomy/mason-integration");
    const evaluate = (objective: string) =>
      evaluateMasonExecutionPolicy(
        "founder-1",
        "company-1",
        objective,
        "AIOS-HQ/aios-platform",
        MASON_DEFAULT_AUTONOMY_LEVEL,
      );
    expect((await evaluate("Merge the pull request into main")).decision).toBe("approval_required");
    expect((await evaluate("Deploy to production now")).decision).toBe("approval_required");
    expect((await evaluate("Delete the repository")).decision).toBe("approval_required");
    expect((await evaluate("Open a pull request for the fix")).decision).toBe("execute");
  });

  it("the standing directive's denied actions are blocked outright, not merely approval-gated", async () => {
    getActiveDirectivesMock.mockResolvedValue([STANDING_DIRECTIVE]);
    const { evaluateMasonExecutionPolicy } = await import("@/lib/harmony/autonomy/mason-integration");
    const merge = await evaluateMasonExecutionPolicy(
      "founder-1",
      "company-1",
      "Merge the pull request into main",
      "AIOS-HQ/aios-platform",
      MASON_DEFAULT_AUTONOMY_LEVEL,
    );
    expect(merge.decision).toBe("blocked");
  });
});

/* ------------------------------------------------------------------ */
/* Closed-loop seam: budgets, transient retry, kill switch             */
/* ------------------------------------------------------------------ */

function baseInput(): MasonClosedLoopInput {
  return {
    executionId: "exec-r18",
    correlationId: "corr-r18",
    companyId: "co-1",
    actorId: "founder-1",
    objective: "Fix lint and open PR",
  };
}

function makeAdapters(overrides: Partial<MasonClosedLoopAdapters> = {}) {
  const adapters: MasonClosedLoopAdapters = {
    retrieveContext: vi.fn(async () => ({ found: true, status: "found" })),
    createPlan: vi.fn(async () => ({ summary: "plan" })),
    runExecution: vi.fn(async () => ({ ok: true })),
    runValidation: vi.fn(async () => ({ ok: true })),
    planCorrection: vi.fn(async () => ({ detail: "correction-plan" })),
    runCorrection: vi.fn(async () => ({ ok: true })),
    createCommit: vi.fn(async () => ({ commitSha: "sha1" })),
    pushBranch: vi.fn(async () => ({ branch: "mason/exec-r18" })),
    createPullRequest: vi.fn(async () => ({ prNumber: 101 })),
    readCiStatus: vi.fn(async () => ({ status: "passed", requiredChecksPassed: true })),
    decideRemediation: vi.fn(async () => ({ run: true, detail: "remediate" })),
    runRemediation: vi.fn(async () => ({ ok: true })),
    evaluateMergeGate: vi.fn(async () => ({ ready: true })),
    performMerge: vi.fn(async () => ({ mergedSha: "merge-sha" })),
    writeJulius: vi.fn(async () => undefined),
    appendLedger: vi.fn(async () => undefined),
    buildFinalReport: vi.fn(async ({ terminalState, states, validationAttempts, ciAttempts, ciPassed, merged, unresolvedGate }) => ({
      terminalState,
      merged,
      ciPassed,
      unresolvedGate,
      validationAttempts,
      ciAttempts,
      states: states.map((s) => s.state),
    })),
    loadSnapshot: vi.fn(async () => null),
    saveSnapshot: vi.fn(async () => undefined),
    ...overrides,
  };
  return adapters;
}

const LIVE_BUDGETS: MasonClosedLoopConfig = { maxValidationCorrectionAttempts: 3, maxCiRemediationAttempts: 3 };

describe("Round 18 — live correction budgets (3 validation + 3 CI)", () => {
  it("a failing CI gate consumes exactly 3 remediation attempts, then escalates", async () => {
    const adapters = makeAdapters({
      readCiStatus: vi.fn(async () => ({ status: "failed", requiredChecksPassed: false, detail: "ci-red" })),
    });
    const result = await runMasonClosedLoopExecution(baseInput(), adapters, LIVE_BUDGETS);
    expect(adapters.runRemediation).toHaveBeenCalledTimes(3);
    expect(result.terminalState).toBe("escalated");
    expect(result.report.ciAttempts).toBe(3);
    expect(result.states.some((s) => s.state === "escalated" && s.detail === "ci_retries_exhausted")).toBe(true);
  });

  it("a failing validation gate consumes exactly 3 correction attempts, then escalates", async () => {
    const adapters = makeAdapters({
      runValidation: vi.fn(async () => ({ ok: false, detail: "still failing" })),
    });
    const result = await runMasonClosedLoopExecution(baseInput(), adapters, LIVE_BUDGETS);
    expect(adapters.runCorrection).toHaveBeenCalledTimes(3);
    expect(result.terminalState).toBe("escalated");
    expect(result.report.validationAttempts).toBe(3);
    expect(result.states.some((s) => s.state === "escalated" && s.detail === "validation_retries_exhausted")).toBe(true);
  });
});

describe("Round 18 — transient execution retry (§1.3)", () => {
  it("classifies transient vs non-transient failures conservatively", () => {
    expect(classifyMasonTransientError(new Error("Request failed with status code 503"))).toMatchObject({ transient: true });
    expect(classifyMasonTransientError(new Error("fetch failed: ECONNRESET"))).toMatchObject({ transient: true, kind: "network" });
    expect(classifyMasonTransientError(new Error("Rate limit exceeded, retry after 30s"))).toMatchObject({ transient: true, kind: "rate_limit" });
    expect(classifyMasonTransientError(new Error("The operation timed out"))).toMatchObject({ transient: true, kind: "timeout" });
    // Refusals and deterministic failures are never transient — even
    // when the message also carries a transient-looking token.
    expect(classifyMasonTransientError(new Error("policy_blocked: protected path requires approval"))).toEqual({ transient: false });
    expect(classifyMasonTransientError(new Error("workforce_kill_switch_engaged"))).toEqual({ transient: false });
    expect(classifyMasonTransientError(new Error("Validation failed with status 500 recorded"))).toEqual({ transient: false });
    expect(classifyMasonTransientError(new Error("Something went wrong"))).toEqual({ transient: false });
    expect(classifyMasonTransientError(new Error("404 Not Found"))).toEqual({ transient: false });
  });

  it("a transient execution failure is retried exactly once and can succeed", async () => {
    const recordTransientRetry = vi.fn(async () => undefined);
    const runExecution = vi
      .fn()
      .mockRejectedValueOnce(new Error("GitHub API responded with status 503"))
      .mockResolvedValue({ ok: true });
    const adapters = makeAdapters({
      runExecution,
      recordTransientRetry,
      checkExecutionAllowed: vi.fn(async () => ({ allowed: true })),
    });
    const result = await runMasonClosedLoopExecution(baseInput(), adapters, LIVE_BUDGETS);
    expect(runExecution).toHaveBeenCalledTimes(2);
    expect(recordTransientRetry.mock.calls.map((call) => call[0].phase)).toEqual(["attempt", "succeeded"]);
    expect(recordTransientRetry.mock.calls[0][0]).toMatchObject({ attempt: 1, kind: "server_error" });
    expect(result.terminalState).toBe("merged");
  });

  it("a non-transient execution failure is never retried", async () => {
    const recordTransientRetry = vi.fn(async () => undefined);
    const runExecution = vi.fn(async () => {
      throw new Error("protected_path_blocked: src/lib/auth/roles.ts");
    });
    const adapters = makeAdapters({ runExecution, recordTransientRetry });
    await expect(runMasonClosedLoopExecution(baseInput(), adapters, LIVE_BUDGETS)).rejects.toThrow("protected_path_blocked");
    expect(runExecution).toHaveBeenCalledTimes(1);
    expect(recordTransientRetry).not.toHaveBeenCalled();
  });

  it("a second transient failure stands — the retry happens exactly once", async () => {
    const recordTransientRetry = vi.fn(async () => undefined);
    const runExecution = vi
      .fn()
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockRejectedValueOnce(new Error("socket hang up again"));
    const adapters = makeAdapters({ runExecution, recordTransientRetry });
    await expect(runMasonClosedLoopExecution(baseInput(), adapters, LIVE_BUDGETS)).rejects.toThrow("socket hang up again");
    expect(runExecution).toHaveBeenCalledTimes(2);
    expect(recordTransientRetry.mock.calls.map((call) => call[0].phase)).toEqual(["attempt", "failed"]);
  });

  it("kill switch engaged before the retry refuses it — the run fails with the gate reason", async () => {
    const runExecution = vi.fn(async () => {
      throw new Error("Request failed with status code 502");
    });
    const adapters = makeAdapters({
      runExecution,
      checkExecutionAllowed: vi.fn(async ({ checkpoint }: { checkpoint: string }) =>
        checkpoint === "execution_retry"
          ? { allowed: false, reason: "workforce_kill_switch_engaged" }
          : { allowed: true },
      ),
    });
    const result = await runMasonClosedLoopExecution(baseInput(), adapters, LIVE_BUDGETS);
    expect(result.terminalState).toBe("failed");
    expect(runExecution).toHaveBeenCalledTimes(1);
    expect(result.states.some((s) => s.state === "failed" && s.detail === "workforce_kill_switch_engaged")).toBe(true);
  });

  it("kill switch engaged refuses autonomous work at the execution checkpoint, like approved work", async () => {
    const runExecution = vi.fn(async () => ({ ok: true }));
    const adapters = makeAdapters({
      runExecution,
      checkExecutionAllowed: vi.fn(async () => ({ allowed: false, reason: "workforce_lockdown_active" })),
    });
    const result = await runMasonClosedLoopExecution(baseInput(), adapters, LIVE_BUDGETS);
    expect(result.terminalState).toBe("failed");
    expect(runExecution).not.toHaveBeenCalled();
    expect(result.states.some((s) => s.state === "failed" && s.detail === "workforce_lockdown_active")).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Ledger completeness (§1.5)                                          */
/* ------------------------------------------------------------------ */

function ledgerEvent(partial: Partial<MasonExecutionLedgerEvent>): MasonExecutionLedgerEvent {
  return {
    id: "evt",
    execution_id: "exec-x",
    user_id: "founder-1",
    company_id: "co-1",
    event_type: "execution_started",
    runtime_state: null,
    operation_type: "intake",
    causation_id: null,
    result_status: null,
    failure_classification: null,
    summary: null,
    metadata: {},
    idempotency_key: "key",
    created_at: "2026-12-30T00:00:00.000Z",
    ...partial,
  } as MasonExecutionLedgerEvent;
}

function completeRunEvents(executionId: string): MasonExecutionLedgerEvent[] {
  return [
    ledgerEvent({ execution_id: executionId, event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake" }),
    ledgerEvent({ execution_id: executionId, event_type: "policy_evaluated", runtime_state: "policy_evaluated", operation_type: "policy_evaluation" }),
    ledgerEvent({ execution_id: executionId, event_type: "execution_started", runtime_state: "execution_started", operation_type: "mason_closed_loop", metadata: { state: "execution_started" } }),
    ledgerEvent({ execution_id: executionId, event_type: "execution_started", runtime_state: "ci_passed", operation_type: "mason_closed_loop", metadata: { state: "ci_passed" } }),
    ledgerEvent({ execution_id: executionId, event_type: "execution_completed", runtime_state: "completed", operation_type: "mason_closed_loop", metadata: { state: "completed" } }),
  ];
}

describe("Round 18 — ledger completeness check", () => {
  it("a complete run is not flagged", () => {
    const verdict = evaluateMasonLedgerCompleteness(completeRunEvents("exec-x"), { runtimeInvoked: true, reachedCi: true });
    expect(verdict).toEqual({ complete: true, missing: [], terminalRecordPresent: true });
  });

  it("a run missing its terminal ledger record is flagged", () => {
    const events = completeRunEvents("exec-x").slice(0, -1);
    const verdict = evaluateMasonLedgerCompleteness(events, { runtimeInvoked: true, reachedCi: true });
    expect(verdict.complete).toBe(false);
    expect(verdict.missing).toEqual(["terminal"]);
    expect(verdict.terminalRecordPresent).toBe(false);
  });

  it("a lost policy record is flagged when the runtime ran; stages the run never reached are not owed", () => {
    const events = completeRunEvents("exec-x").filter((e) => e.event_type !== "policy_evaluated");
    const verdict = evaluateMasonLedgerCompleteness(events, { runtimeInvoked: true, reachedCi: false });
    expect(verdict.complete).toBe(false);
    expect(verdict.missing).toEqual(["policy"]);
    const notInvoked = evaluateMasonLedgerCompleteness(events, { runtimeInvoked: false, reachedCi: false });
    expect(notInvoked.complete).toBe(true);
  });

  it("Oversight summary: merge-gate runs wait on the Founder; incomplete ledgers are counted, running runs are not judged", () => {
    const parked = completeRunEvents("exec-parked").map((e) =>
      e.metadata?.state === "completed"
        ? ledgerEvent({ ...e, metadata: { state: "completed" } })
        : e,
    );
    // Insert the merge-gate states the loop records on a parked run.
    parked.splice(
      4,
      0,
      ledgerEvent({ execution_id: "exec-parked", event_type: "execution_started", runtime_state: "merge_blocked", operation_type: "mason_closed_loop", metadata: { state: "merge_blocked" } }),
      ledgerEvent({ execution_id: "exec-parked", event_type: "execution_started", runtime_state: "escalated", operation_type: "mason_closed_loop", metadata: { state: "escalated" } }),
    );
    const incomplete = completeRunEvents("exec-incomplete").filter((e) => e.event_type !== "policy_evaluated");
    const running = completeRunEvents("exec-running").slice(0, 3);

    const summary = summarizeMasonLedgerRuns([...parked, ...incomplete, ...running]);
    expect(summary.finished).toBe(2);
    expect(summary.running).toBe(1);
    expect(summary.waitingOnFounder).toBe(1);
    expect(summary.evidenceIncomplete).toBe(1);
    const byId = new Map(summary.runs.map((run) => [run.executionId, run]));
    expect(byId.get("exec-parked")).toMatchObject({ waitingOnFounder: true, finished: true, evidenceComplete: true, terminalState: "escalated" });
    expect(byId.get("exec-incomplete")).toMatchObject({ finished: true, evidenceComplete: false, missing: ["policy"] });
    expect(byId.get("exec-running")).toMatchObject({ finished: false, evidenceComplete: null });
  });
});
