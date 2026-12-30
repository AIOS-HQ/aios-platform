import { describe, expect, it, vi } from "vitest";
import {
  runMasonClosedLoopExecution,
  type MasonClosedLoopAdapters,
  type MasonClosedLoopConfig,
  type MasonClosedLoopInput,
  type MasonClosedLoopSnapshot,
} from "@/lib/workforce/mason-closed-loop";
import type { MasonProductionRuntimeResult } from "@/lib/harmony/code/mason-production-runtime";
import { resumeApprovedExecution, type ResumeDeps } from "@/lib/harmony/autonomy/execution-resumption";
import type { ApprovalPayload, ExecutionResult } from "@/lib/harmony/autonomy/types";

/**
 * Runtime-invocation fix (2026-12-29 incident, second layer): the resume
 * reached Mason's handler, but the closed loop reconstructed an
 * awaiting_founder_approval snapshot from the first run's ledger timeline
 * and short-circuited as if the pause were terminal, so runExecution was
 * never called and the handler threw mason_production_runtime_not_invoked.
 * In front of that, the spine's prior-result dedupe would have answered a
 * re-approval with the recorded failed/recoverable row without dispatching.
 */

// ── Closed loop ─────────────────────────────────────────────────────────────

const loopInput: MasonClosedLoopInput = {
  executionId: "exec-resume-1",
  correlationId: "corr-resume-1",
  companyId: "co-1",
  actorId: "founder-1",
  objective: "resume the approved run",
};

const loopConfig: MasonClosedLoopConfig = {
  maxValidationCorrectionAttempts: 1,
  maxCiRemediationAttempts: 1,
};

const PAUSED_STATES = [
  "objective_received",
  "context_retrieved",
  "planning",
  "plan_ready",
  "execution_started",
  "approval_pending",
  "completed",
] as const;

function awaitingSnapshot(): MasonClosedLoopSnapshot {
  return {
    companyId: loopInput.companyId,
    correlationId: loopInput.correlationId,
    executionId: loopInput.executionId,
    terminalState: "awaiting_founder_approval",
    currentState: "completed",
    completedStates: [...PAUSED_STATES],
    irreversible: { commitCreated: false, branchPushed: false, pullRequestCreated: false, merged: false },
    unresolvedGate: true,
    validationAttempts: 0,
    ciAttempts: 0,
    updatedAt: new Date().toISOString(),
  };
}

function terminalSnapshot(terminalState: "completed" | "merged"): MasonClosedLoopSnapshot {
  return {
    companyId: loopInput.companyId,
    correlationId: loopInput.correlationId,
    executionId: loopInput.executionId,
    terminalState,
    currentState: "completed",
    completedStates: [
      "objective_received",
      "context_retrieved",
      "planning",
      "plan_ready",
      "execution_started",
      "validation_running",
      "validation_passed",
      "commit_created",
      "branch_pushed",
      "pull_request_created",
      "ci_pending",
      "ci_passed",
      ...(terminalState === "merged" ? (["merge_ready", "merged"] as const) : []),
      "completed",
    ],
    irreversible: { commitCreated: true, branchPushed: true, pullRequestCreated: true, merged: terminalState === "merged" },
    unresolvedGate: false,
    validationAttempts: 0,
    ciAttempts: 0,
    updatedAt: new Date().toISOString(),
  };
}

function makeLoopAdapters(snapshot: MasonClosedLoopSnapshot | null) {
  const appended: string[] = [];
  const saved: MasonClosedLoopSnapshot[] = [];
  const adapters: MasonClosedLoopAdapters = {
    retrieveContext: vi.fn(async () => ({ found: true, status: "found" })),
    createPlan: vi.fn(async () => ({ summary: "plan" })),
    runExecution: vi.fn(async () => ({ ok: true })),
    runValidation: vi.fn(async () => ({ ok: true })),
    planCorrection: vi.fn(async () => ({ detail: "correction" })),
    runCorrection: vi.fn(async () => ({ ok: true })),
    createCommit: vi.fn(async () => ({ commitSha: "sha" })),
    pushBranch: vi.fn(async () => ({ branch: "mason/branch" })),
    createPullRequest: vi.fn(async () => ({ prNumber: 12 })),
    readCiStatus: vi.fn(async () => ({ status: "passed" as const, requiredChecksPassed: true })),
    decideRemediation: vi.fn(async () => ({ run: true })),
    runRemediation: vi.fn(async () => ({ ok: true })),
    evaluateMergeGate: vi.fn(async () => ({ ready: true })),
    performMerge: vi.fn(async () => ({ mergedSha: "merged-sha" })),
    writeJulius: vi.fn(async () => undefined),
    appendLedger: vi.fn(async ({ state }) => {
      appended.push(state);
    }),
    buildFinalReport: vi.fn(async ({ terminalState, states, validationAttempts, ciAttempts, ciPassed, merged, unresolvedGate }) => ({
      terminalState,
      merged,
      ciPassed,
      unresolvedGate,
      validationAttempts,
      ciAttempts,
      states: states.map((s) => s.state),
    })),
    loadSnapshot: vi.fn(async () => snapshot),
    saveSnapshot: vi.fn(async (snap) => {
      saved.push(snap);
    }),
  };
  return { adapters, appended, saved };
}

function blockedRuntimeResult(summary: string): MasonProductionRuntimeResult {
  return {
    status: "blocked",
    summary,
    pullRequestUrl: null,
    previewUrl: null,
    executionId: loopInput.executionId,
    branch: null,
    commitSha: null,
    pullRequestNumber: null,
    validationMode: "external_ci",
  };
}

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

describe("closed loop resumes an approved pause (fix 1)", () => {
  it("awaiting snapshot + resumeApproved resumes and calls runExecution through to completion", async () => {
    const { adapters, appended, saved } = makeLoopAdapters(awaitingSnapshot());

    const result = await runMasonClosedLoopExecution(
      { ...loopInput, resumeApproved: true },
      adapters,
      loopConfig,
    );

    expect(adapters.runExecution).toHaveBeenCalledTimes(1);
    expect(result.terminalState).toBe("merged");
    // The first run's states are NOT re-appended: the timeline continues
    // from execution_started with only genuinely new transitions.
    expect(appended).toEqual([
      "validation_running",
      "validation_passed",
      "commit_created",
      "branch_pushed",
      "pull_request_created",
      "ci_pending",
      "ci_passed",
      "merge_ready",
      "merged",
      "completed",
    ]);
    // Seeded progress is preserved in the snapshots the resumed run saves.
    const finalSaved = saved.at(-1);
    expect(finalSaved?.completedStates).toContain("execution_started");
    expect(finalSaved?.completedStates).toContain("validation_passed");
    expect(finalSaved?.completedStates).toContain("merged");
  });

  it("awaiting snapshot + resumeApproved continues the same timeline when the runtime blocks again", async () => {
    const { adapters, appended } = makeLoopAdapters(awaitingSnapshot());
    adapters.runExecution = vi.fn(async () =>
      blockedRuntimeResult("Awaiting Founder approval. Approval ID: approval-2."),
    );

    // Must resolve — a wrong `current` seed would throw invalid_transition.
    const result = await runMasonClosedLoopExecution(
      { ...loopInput, resumeApproved: true },
      adapters,
      loopConfig,
    );

    expect(adapters.runExecution).toHaveBeenCalledTimes(1);
    expect(result.terminalState).toBe("awaiting_founder_approval");
    // execution_started -> approval_pending -> completed, appended onto the
    // existing execution timeline (no re-append of the seeded states).
    expect(appended).toEqual(["approval_pending", "completed"]);
    expect(result.states.map((s) => s.state)).toEqual(["objective_received", "approval_pending", "completed"]);
  });

  it("awaiting snapshot without the flag still short-circuits (unapproved re-entry unchanged)", async () => {
    const { adapters, appended } = makeLoopAdapters(awaitingSnapshot());

    const result = await runMasonClosedLoopExecution({ ...loopInput }, adapters, loopConfig);

    expect(result.terminalState).toBe("awaiting_founder_approval");
    expect(adapters.runExecution).not.toHaveBeenCalled();
    expect(appended).toEqual([]);
  });

  it("completed snapshot + resumeApproved still short-circuits", async () => {
    const { adapters, appended } = makeLoopAdapters(terminalSnapshot("completed"));

    const result = await runMasonClosedLoopExecution(
      { ...loopInput, resumeApproved: true },
      adapters,
      loopConfig,
    );

    expect(result.terminalState).toBe("completed");
    expect(adapters.runExecution).not.toHaveBeenCalled();
    expect(adapters.createCommit).not.toHaveBeenCalled();
    expect(appended).toEqual([]);
  });

  it("merged snapshot + resumeApproved still short-circuits (irreversible-repeat guard intact)", async () => {
    const { adapters, appended } = makeLoopAdapters(terminalSnapshot("merged"));

    const result = await runMasonClosedLoopExecution(
      { ...loopInput, resumeApproved: true },
      adapters,
      loopConfig,
    );

    expect(result.terminalState).toBe("merged");
    expect(adapters.runExecution).not.toHaveBeenCalled();
    expect(adapters.performMerge).not.toHaveBeenCalled();
    expect(appended).toEqual([]);
  });
});

// ── Spine prior-result dedupe scoping ───────────────────────────────────────

const NOW = new Date("2026-12-29T22:30:00.000Z");

function masonPayload(): ApprovalPayload {
  return {
    approval_id: "approval-resume-1",
    original_actor: "founder",
    original_agent: "mason",
    original_domain: "engineering",
    original_action: "open_pull_request",
    original_params: {
      objective: "Open a pull request for the retest note",
      repository: "AIOS-HQ/aios-platform",
      status: "approved",
      policyDecision: {
        decision: "approval_required",
        requiresApproval: true,
        approvedAt: "2026-12-29T22:13:40.000Z",
        actor: "founder",
        agent: "mason",
        domain: "engineering",
        action: "open_pull_request",
      },
      executionIdentity: {
        executionId: "exec-1",
        requestId: "req-1",
        correlationId: "corr-1",
      },
    },
    required_context: {},
    created_at: "2026-12-29T22:13:40.000Z",
    expires_at: "2099-01-01T00:00:00Z",
  };
}

function priorResult(overrides: Partial<ExecutionResult> = {}): ExecutionResult {
  return {
    execution_id: "exec-1",
    request_id: "req-1",
    correlation_id: "corr-1",
    agent: "mason",
    domain: "engineering",
    action: "open_pull_request",
    status: "failed",
    required_approval: true,
    approval_id: "approval-resume-1",
    error: {
      code: "resume_exception",
      message: "mason_production_runtime_not_invoked",
      recoverable: true,
    },
    created_at: "2026-12-29T22:15:00.000Z",
    expires_at: "2027-03-29T22:15:00.000Z",
    emitted_to: ["activity_feed", "review_queue"],
    ...overrides,
  };
}

function spineDeps(prior: ExecutionResult | null, overrides: Partial<ResumeDeps> = {}) {
  const recorded: ExecutionResult[] = [];
  const deps: Partial<ResumeDeps> = {
    getApprovalPayload: async () => masonPayload(),
    getApprovedApprovalPayload: async () => null,
    recordExecutionResult: async (_u, _c, result) => {
      recorded.push(result);
      return result;
    },
    findExecutionResultByExecutionId: async () => prior,
    findExecutionResultByRequestId: async () => null,
    findExecutionResultByCorrelationId: async () => null,
    runConnector: async () => ({ ok: true, status: "completed", message: "ok" }),
    runMason: async () => ({ status: "completed", summary: "done", pullRequestUrl: null, previewUrl: null }),
    runWorkItem: async () => "completed",
    now: () => NOW,
    ...overrides,
  };
  return { deps, recorded };
}

describe("spine dedupe scopes to terminal priors only (fix 2)", () => {
  it("prior failed + recoverable falls through to a real dispatch and records the new outcome", async () => {
    const prior = priorResult();
    const runMason = vi.fn(async () => ({
      status: "completed",
      summary: "PR opened",
      pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/1000",
      previewUrl: null,
    }));
    const { deps, recorded } = spineDeps(prior, { runMason });

    const outcome = await resumeApprovedExecution("founder-1", "approval-resume-1", "company-1", deps);

    expect(runMason).toHaveBeenCalledTimes(1);
    expect(outcome.ok).toBe(true);
    expect(outcome.execution_result?.status).toBe("completed");
    expect(outcome.execution_result).not.toEqual(prior);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.execution_id).toBe("exec-1");
    expect(recorded[0]?.status).toBe("completed");
  });

  it("prior completed answers from memory without dispatching", async () => {
    const prior = priorResult({ status: "completed", error: undefined });
    const runMason = vi.fn();
    const { deps, recorded } = spineDeps(prior, { runMason });

    const outcome = await resumeApprovedExecution("founder-1", "approval-resume-1", "company-1", deps);

    expect(outcome.ok).toBe(true);
    expect(outcome.execution_result).toEqual(prior);
    expect(runMason).not.toHaveBeenCalled();
    expect(recorded).toHaveLength(0);
  });

  it("prior blocked + non-recoverable short-circuits without dispatching", async () => {
    const prior = priorResult({
      status: "blocked",
      error: { code: "missing_policy_decision", message: "no evidence", recoverable: false },
    });
    const runMason = vi.fn();
    const { deps, recorded } = spineDeps(prior, { runMason });

    const outcome = await resumeApprovedExecution("founder-1", "approval-resume-1", "company-1", deps);

    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe("no evidence");
    expect(outcome.execution_result).toEqual(prior);
    expect(runMason).not.toHaveBeenCalled();
    expect(recorded).toHaveLength(0);
  });

  it("prior blocked + recoverable also falls through to dispatch", async () => {
    const prior = priorResult({
      status: "blocked",
      error: { code: "invalid_merge_resume_context", message: "retryable block", recoverable: true },
    });
    const runMason = vi.fn(async () => ({
      status: "completed",
      summary: "done",
      pullRequestUrl: null,
      previewUrl: null,
    }));
    const { deps } = spineDeps(prior, { runMason });

    const outcome = await resumeApprovedExecution("founder-1", "approval-resume-1", "company-1", deps);

    expect(runMason).toHaveBeenCalledTimes(1);
    expect(outcome.ok).toBe(true);
    expect(outcome.execution_result?.status).toBe("completed");
  });
});
