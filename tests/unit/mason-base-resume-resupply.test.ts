import { describe, expect, it, vi } from "vitest";

/**
 * Base + CI gate fix round — the two seams that need the REAL default
 * wiring and cannot live in the handler-mocked suite:
 *  - the resume spine's default runMason re-supplies the stored contract's
 *    baseBranch into the handler (fix 1, resume leg);
 *  - the real closed loop polling the real CI classifier with the
 *    production adapter's binding composition (fix 2, loop leg).
 */

const masonActionCalls: Array<Record<string, unknown>> = [];
const createApprovalPayloadMock = vi.fn(
  async (_userId: string, _companyId: string | null, payload: unknown) => payload,
);

vi.mock("@/lib/workforce/mason-action", () => ({
  handleMasonEngineeringMessage: vi.fn(async (input: Record<string, unknown>) => {
    masonActionCalls.push(input);
    return {
      status: "completed",
      summary: "resumed and done",
      pullRequestUrl: null,
      previewUrl: null,
      diagnostics: { closedLoopTerminalState: "completed" },
    };
  }),
}));

vi.mock("@/lib/harmony/autonomy/data-access", () => ({
  getActiveDirectives: vi.fn(async () => []),
  createApprovalPayload: (...args: unknown[]) =>
    createApprovalPayloadMock(...(args as [string, string | null, unknown])),
}));

import { createMasonEngineeringTaskContract } from "@/lib/harmony/code/mason-engineering-task";
import { createMasonExecutionIdentity } from "@/lib/harmony/code/mason-execution-identity";
import { resumeApprovedExecution, type ResumeDeps } from "@/lib/harmony/autonomy/execution-resumption";
import type { ApprovalPayload } from "@/lib/harmony/autonomy/types";
import {
  runMasonClosedLoopExecution,
  type MasonClosedLoopAdapters,
  type MasonClosedLoopInput,
} from "@/lib/workforce/mason-closed-loop";
import {
  classifyCiEvidenceBinding,
  CI_REGISTRATION_GRACE_MS,
  type CiObservedCheck,
  type CiWatchSample,
} from "@/lib/workforce/mason-ci-watch";
import {
  defaultMasonValidationRequirements,
  getAggregateGithubCheckSatisfaction,
  getGithubCheckAliasesForRequirements,
} from "@/lib/harmony/code/mason-validation-policy";
import type { MasonCiResult } from "@/lib/workforce/mason-closed-loop";

const NOW = new Date("2026-12-29T23:30:00.000Z");

async function buildPayload(baseBranch?: string) {
  const { determineMasonExecutionReadiness } = await import("@/lib/harmony/autonomy/mason-integration");
  const executionIdentity = createMasonExecutionIdentity({
    userId: "founder-1",
    companyId: "company-1",
    actorId: "founder-1",
    source: "founder_session",
    repository: "AIOS-HQ/aios-platform",
    objective: "Open a pull request against the integration branch",
    correlationId: `resupply-${baseBranch ?? "null"}`,
  });
  const contract = createMasonEngineeringTaskContract({
    objective: "Open a pull request against the integration branch",
    repository: "AIOS-HQ/aios-platform",
    executionIdentity,
    requestedOutcome: "open_pull_request",
    branchName: "mason/resupply",
    baseBranch,
    fileChanges: [{ path: "docs/note.md", content: "# note\n" }],
  });
  await determineMasonExecutionReadiness(
    "founder-1",
    "company-1",
    contract.objective,
    contract.repository,
    0,
    false,
    { taskContract: contract },
  );
  const call = createApprovalPayloadMock.mock.calls.at(-1);
  return call?.[2] as ApprovalPayload;
}

function depsWithoutRunMason(payload: ApprovalPayload): Partial<ResumeDeps> {
  // Every dep except runMason is stubbed: the DEFAULT runMason (the code
  // under test) re-supplies the stored contract into the handler.
  return {
    getApprovalPayload: async () => payload,
    getApprovedApprovalPayload: async () => null,
    recordExecutionResult: async (_u, _c, result) => result,
    findExecutionResultByExecutionId: async () => null,
    findExecutionResultByRequestId: async () => null,
    findExecutionResultByCorrelationId: async () => null,
    runConnector: async () => ({ ok: true, status: "completed", message: "ok" }),
    runWorkItem: async () => "completed",
    now: () => NOW,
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

describe("fix 1: resume re-supplies the stored contract's baseBranch unchanged", () => {
  it("a stored beta-integration contract resumes against beta-integration", async () => {
    masonActionCalls.length = 0;
    const payload = await buildPayload("beta-integration");
    const outcome = await resumeApprovedExecution(
      "founder-1",
      payload.approval_id,
      "company-1",
      depsWithoutRunMason(payload),
    );
    expect(outcome.ok).toBe(true);
    expect(masonActionCalls).toHaveLength(1);
    expect(masonActionCalls[0]?.baseBranch).toBe("beta-integration");
    expect(masonActionCalls[0]?.branchName).toBe("mason/resupply");
  });

  it("a stored null base resumes as null (repo default decides at execution)", async () => {
    masonActionCalls.length = 0;
    const payload = await buildPayload(undefined);
    const outcome = await resumeApprovedExecution(
      "founder-1",
      payload.approval_id,
      "company-1",
      depsWithoutRunMason(payload),
    );
    expect(outcome.ok).toBe(true);
    expect(masonActionCalls).toHaveLength(1);
    expect(masonActionCalls[0]?.baseBranch).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Fix 2 at the loop seam: the real loop polling a readCiStatus that   */
/* composes the real classifier exactly as the production adapter does */
/* ------------------------------------------------------------------ */

const ALIASES = getGithubCheckAliasesForRequirements(defaultMasonValidationRequirements());
const SATISFACTION = getAggregateGithubCheckSatisfaction(defaultMasonValidationRequirements());

const loopInput: MasonClosedLoopInput = {
  executionId: "exec-base-ci-audit",
  correlationId: "corr-base-ci-audit",
  companyId: "co-1",
  actorId: "founder-1",
  objective: "poll CI honestly",
  repository: "AIOS-HQ/aios-platform",
  branch: "mason/branch",
};

function validateRun(): CiObservedCheck {
  return {
    name: "validate",
    status: "completed",
    conclusion: "success",
    lifecycle: "passed",
    headSha: "head-1",
    branch: "mason/branch",
    repository: "AIOS-HQ/aios-platform",
    prNumber: 5,
    workflowId: "wf-1",
    checkId: "check-1",
    source: "check_run",
    observedAt: new Date().toISOString(),
  };
}

function mapSample(sample: CiWatchSample): MasonCiResult {
  if (sample.status === "passed") {
    return { status: "passed", requiredChecksPassed: true, detail: sample.detail, headSha: sample.headSha ?? null };
  }
  if (sample.status === "pending") {
    return { status: "pending", requiredChecksPassed: false, detail: sample.detail, headSha: sample.headSha ?? null };
  }
  return { status: "failed", requiredChecksPassed: false, detail: sample.detail ?? "required_checks_not_passed", headSha: sample.headSha ?? null };
}

/**
 * Mirrors the production readCiStatus composition in mason-action.ts:
 * the binding's grace deadline is the loop-supplied CI-stage start plus
 * CI_REGISTRATION_GRACE_MS (or an already-expired deadline when
 * `expired` is set, to exercise the post-window regime without waiting
 * four minutes of wall clock).
 */
function productionShapedReadCiStatus(runsProvider: () => CiObservedCheck[], expired = false) {
  return vi.fn(async (input: MasonClosedLoopInput & { attempt: number; ciPollStartedAt?: number }) => {
    const sample: CiWatchSample = {
      status: "pending",
      requiredChecksPassed: false,
      headSha: "head-1",
      repository: "AIOS-HQ/aios-platform",
      prNumber: 5,
      branch: "mason/branch",
      observedAt: new Date().toISOString(),
    };
    const classified = classifyCiEvidenceBinding(
      sample,
      {
        repository: "AIOS-HQ/aios-platform",
        prNumber: 5,
        branch: "mason/branch",
        expectedHeadSha: "head-1",
        requiredChecks: ALIASES,
        aggregateCheckSatisfaction: SATISFACTION,
        missingChecksPendingUntilMs: expired
          ? Date.now() - 1
          : input.ciPollStartedAt
            ? input.ciPollStartedAt + CI_REGISTRATION_GRACE_MS
            : null,
      },
      runsProvider(),
    );
    return mapSample(classified);
  });
}

function makeLoopAdapters(overrides: Partial<MasonClosedLoopAdapters> = {}): MasonClosedLoopAdapters {
  return {
    retrieveContext: vi.fn(async () => ({ found: true, status: "found" })),
    createPlan: vi.fn(async () => ({ summary: "plan" })),
    runExecution: vi.fn(async () => ({ ok: true })),
    runValidation: vi.fn(async () => ({ ok: true })),
    planCorrection: vi.fn(async () => ({ detail: "fix" })),
    runCorrection: vi.fn(async () => ({ ok: true })),
    createCommit: vi.fn(async () => ({ commitSha: "sha-1" })),
    pushBranch: vi.fn(async () => ({ branch: "mason/branch" })),
    createPullRequest: vi.fn(async () => ({ prNumber: 5 })),
    readCiStatus: vi.fn(async () => ({ status: "passed", requiredChecksPassed: true, detail: "green", headSha: "head-1" })),
    decideRemediation: vi.fn(async () => ({ run: false, detail: "self_repair_not_implemented" })),
    runRemediation: vi.fn(async () => ({ ok: false })),
    sleep: vi.fn(async () => undefined),
    evaluateMergeGate: vi.fn(async ({ ci }) => ({ ready: ci.status === "passed" && Boolean(ci.requiredChecksPassed) })),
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
}

const PRODUCTION_BUDGETS = { maxValidationCorrectionAttempts: 0, maxCiRemediationAttempts: 0 };

describe("fix 2: closed loop + classifier composition", () => {
  it("checks registering inside the grace window end at ci_passed, never ci_failed", async () => {
    let calls = 0;
    const readCiStatus = productionShapedReadCiStatus(() => {
      calls += 1;
      return calls < 3 ? [] : [validateRun()];
    });
    const adapters = makeLoopAdapters({ readCiStatus });

    const result = await runMasonClosedLoopExecution(loopInput, adapters, PRODUCTION_BUDGETS);

    expect(calls).toBe(3);
    expect(result.report.states).toContain("ci_passed");
    expect(result.report.states).not.toContain("ci_failed");
    expect(result.terminalState).toBe("merged");
  });

  it("checks still absent after the grace window fail closed and escalate at the locked zero budget", async () => {
    const readCiStatus = productionShapedReadCiStatus(() => [], true);
    const adapters = makeLoopAdapters({ readCiStatus });

    const result = await runMasonClosedLoopExecution(loopInput, adapters, PRODUCTION_BUDGETS);

    expect(result.report.states).toContain("ci_failed");
    expect(result.report.states).toContain("escalated");
    expect(result.terminalState).toBe("escalated");
  });
});
