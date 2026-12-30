import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * CI credit + payload flip fix round (Dec 29, 2026) — the catching tests
 * the diagnosis specified, composed at the seams where the defects lived:
 *
 *  - CI: the previous suites mocked ABOVE the broken seam (pre-normalized
 *    checks, or a runGithubRead double returning runs in a shape the real
 *    client never produces). These tests mock only the HTTP layer and run
 *    the REAL client mapping + REAL normalizer + REAL classifier.
 *
 *  - Flip: the previous suites tested the blocked composition and the
 *    flip gate in isolation. These tests compose the REAL handler-result
 *    shape through the REAL resume spine into the REAL approve route —
 *    only data-access (the database) and the Mason handler itself are
 *    doubled, at their real shapes.
 */

// ---------------------------------------------------------------------------
// CI evidence feed (Fix A)
// ---------------------------------------------------------------------------

vi.mock("@/lib/integrations/token-refresh", () => ({
  getValidAccessToken: vi.fn(async () => "github-test-token"),
}));

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const REPO = "AIOS-HQ/aios-platform";
const PR_NUMBER = 564;
const BRANCH = "mason/live-reproof-2026-12-29";
const HEAD_SHA = "headsha564";

let checkRunsPayload: { total_count: number; check_runs: Array<Record<string, unknown>> } = {
  total_count: 0,
  check_runs: [],
};
let requestedUrls: string[] = [];

function stubGithubFetch() {
  requestedUrls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes(`/pulls/${PR_NUMBER}`)) {
        return jsonResponse({ head: { sha: HEAD_SHA, ref: BRANCH } });
      }
      if (url.includes(`/commits/${HEAD_SHA}/check-runs`)) {
        return jsonResponse(checkRunsPayload);
      }
      throw new Error(`unexpected:${url}`);
    }),
  );
}

async function readClassifyAndNormalize(missingChecksPendingUntilMs: number | null = null) {
  const { runGithubRead } = await import("@/lib/integrations/clients/github");
  const { normalizeCiObservedChecksFromGithubRuns, classifyCiEvidenceBinding } = await import(
    "@/lib/workforce/mason-ci-watch"
  );
  const {
    defaultMasonValidationRequirements,
    getGithubCheckAliasesForRequirements,
    getAggregateGithubCheckSatisfaction,
  } = await import("@/lib/harmony/code/mason-validation-policy");

  const read = await runGithubRead("founder-1", "review_build_result", {
    repo: REPO,
    prNumber: PR_NUMBER,
    branch: BRANCH,
  });
  expect(read.ok).toBe(true);

  const observedChecks = normalizeCiObservedChecksFromGithubRuns(read.data, {
    repository: REPO,
    prNumber: PR_NUMBER,
    branch: BRANCH,
  });

  const requirements = defaultMasonValidationRequirements();
  const classified = classifyCiEvidenceBinding(
    {
      status: "pending",
      requiredChecksPassed: false,
      repository: REPO,
      prNumber: PR_NUMBER,
      branch: BRANCH,
      headSha: HEAD_SHA,
      observedAt: new Date().toISOString(),
    },
    {
      repository: REPO,
      prNumber: PR_NUMBER,
      branch: BRANCH,
      expectedHeadSha: HEAD_SHA,
      requiredChecks: getGithubCheckAliasesForRequirements(requirements),
      aggregateCheckSatisfaction: getAggregateGithubCheckSatisfaction(requirements),
      missingChecksPendingUntilMs,
    },
    observedChecks,
  );
  return { read, observedChecks, classified };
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

describe("fix A: check-runs evidence reaches the classifier end to end", () => {
  beforeEach(() => {
    stubGithubFetch();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("replays the live re-proof: a completed green validate check run ends ci_passed", async () => {
    // The exact GitHub truth of Dec 29, 2026: the "validate" JOB started
    // 02:58:53Z and completed SUCCESS at 03:00:54Z — while Mason, fed
    // workflow runs with their ids stripped, classified an empty set and
    // declared the checks missing at 03:02:57Z.
    checkRunsPayload = {
      total_count: 1,
      check_runs: [
        {
          id: 424242,
          name: "validate",
          status: "completed",
          conclusion: "success",
          head_sha: HEAD_SHA,
          started_at: "2026-12-30T02:58:53.000Z",
          completed_at: "2026-12-30T03:00:54.000Z",
        },
      ],
    };

    const { observedChecks, classified } = await readClassifyAndNormalize();

    expect(observedChecks).toHaveLength(1);
    expect(observedChecks[0]).toMatchObject({
      name: "validate",
      checkId: "424242",
      lifecycle: "passed",
      headSha: HEAD_SHA,
    });
    expect(classified.status).toBe("passed");
    expect(classified.requiredChecksPassed).toBe(true);
    expect(classified.checkClassifications?.every((entry) => entry.status === "passed")).toBe(true);
    // The evidence came from the check-runs surface for the head SHA,
    // never from the workflow-runs surface that hid it.
    expect(requestedUrls.some((url) => url.includes(`/commits/${HEAD_SHA}/check-runs`))).toBe(true);
    expect(requestedUrls.some((url) => url.includes("/actions/runs"))).toBe(false);
  });

  it("contract: every run the client emits is consumable by the normalizer; id-less runs are impossible", async () => {
    checkRunsPayload = {
      total_count: 3,
      check_runs: [
        {
          id: 424242,
          name: "validate",
          status: "completed",
          conclusion: "success",
          head_sha: HEAD_SHA,
          started_at: "2026-12-30T02:58:53.000Z",
          completed_at: "2026-12-30T03:00:54.000Z",
        },
        {
          id: 424243,
          name: "preview",
          status: "completed",
          conclusion: "success",
          head_sha: HEAD_SHA,
          started_at: "2026-12-30T02:58:53.000Z",
          completed_at: "2026-12-30T02:59:10.000Z",
        },
        {
          // No id: toObservedCheck would discard it (neither workflow_id
          // nor id). The client's own mapping must never emit such a run.
          name: "id-less",
          status: "completed",
          conclusion: "success",
          head_sha: HEAD_SHA,
        },
      ],
    };

    const { runGithubRead } = await import("@/lib/integrations/clients/github");
    const { normalizeCiObservedChecksFromGithubRuns } = await import("@/lib/workforce/mason-ci-watch");
    const read = await runGithubRead("founder-1", "review_build_result", {
      repo: REPO,
      prNumber: PR_NUMBER,
      branch: BRANCH,
    });
    expect(read.ok).toBe(true);
    const runs = (read.data?.runs ?? []) as Array<Record<string, unknown>>;

    // The id-less run was dropped at the client, and every emitted run
    // carries exactly what the normalizer requires: a name, a head_sha,
    // and an id (the checkId source).
    expect(runs.map((run) => run.name)).toEqual(["validate", "preview"]);
    for (const run of runs) {
      expect(typeof run.id === "number" || (typeof run.id === "string" && run.id.length > 0)).toBe(true);
      expect(typeof run.name).toBe("string");
      expect(typeof run.head_sha).toBe("string");
    }

    // And the normalizer discards NONE of what the client emits.
    const observedChecks = normalizeCiObservedChecksFromGithubRuns(read.data, {
      repository: REPO,
      prNumber: PR_NUMBER,
      branch: BRANCH,
    });
    expect(observedChecks).toHaveLength(runs.length);
    expect(observedChecks.every((check) => Boolean(check.checkId))).toBe(true);
  });

  it("an observed in-progress validate run classifies pending even after the grace deadline", async () => {
    checkRunsPayload = {
      total_count: 1,
      check_runs: [
        {
          id: 424244,
          name: "validate",
          status: "in_progress",
          conclusion: null,
          head_sha: HEAD_SHA,
          started_at: "2026-12-30T02:58:53.000Z",
          completed_at: null,
        },
      ],
    };

    // Grace long expired: grace governs ABSENCE only — an observed,
    // still-running aggregate is pending, never missing/failed.
    const { classified } = await readClassifyAndNormalize(Date.now() - 1_000);
    expect(classified.status).toBe("pending");
    expect(classified.detail).toBe("required_checks_pending");
    expect(classified.requiredChecksPassed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Payload flip (Fix B)
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => {
  const buildPayload = () => ({
    approval_id: "approval-reproof-1",
    original_actor: "harmony",
    original_agent: "mason",
    original_domain: "engineering",
    original_action: "open_pull_request",
    original_params: {
      objective: "Create a note and open a pull request against beta-integration",
      repository: "AIOS-HQ/aios-platform",
      openPullRequest: true,
      executionId: "exec-reproof-1",
      policyDecision: {
        decision: "approval_required",
        requiresApproval: true,
        approvedAt: "2026-12-30T02:58:00.000Z",
      },
      taskContract: {
        requestedOutcome: "open_pull_request",
        executionIdentity: {
          executionId: "exec-reproof-1",
          requestId: "req-reproof-1",
          correlationId: "corr-reproof-1",
        },
        runtimeRequest: {
          branchName: "mason/live-reproof-2026-12-29",
          baseBranch: "beta-integration",
          fileChanges: [{ path: "docs/mason-live-reproof-2026-12-29.md", content: "# note\n" }],
        },
      },
    },
    required_context: {},
    created_at: "2026-12-30T02:56:00.000Z",
    expires_at: "2099-01-01T00:00:00Z",
  });
  return {
    buildPayload,
    payloadStatus: "pending" as string,
    recorded: [] as Array<Record<string, unknown>>,
    handlerResult: null as unknown,
    approveApprovalCalls: [] as Array<[string, string]>,
    reset() {
      this.payloadStatus = "pending";
      this.recorded = [];
      this.handlerResult = null;
      this.approveApprovalCalls = [];
    },
  };
});

// The REAL handler-result shape for the Dec 29 re-proof: the runtime
// executed fully (PR #564 opened), the closed loop terminated escalated
// at the CI gate, and the composed headline status is blocked.
const DISPATCHED_BLOCKED_RESULT = {
  status: "blocked",
  summary:
    "Mason executed 7 runtime operation(s). The closed loop terminated escalated after the runtime completed its operations, so this run is recorded as blocked rather than completed. (Julius retrieval: empty)",
  pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/564",
  previewUrl: null,
  diagnostics: { closedLoopTerminalState: "escalated", runtimeInvoked: true },
};

// The REAL handler-result shape when the runtime is never invoked: the
// closed loop restored an approval-pause snapshot and skipped execution.
const NOT_INVOKED_RESULT = {
  status: "blocked",
  summary:
    "Mason production runtime was not invoked: the closed loop restored a awaiting_founder_approval snapshot for this execution and skipped execution. (Julius retrieval: empty)",
  pullRequestUrl: null,
  previewUrl: null,
  diagnostics: { closedLoopTerminalState: "awaiting_founder_approval", runtimeInvoked: false },
};

const COMPLETED_RESULT = {
  status: "completed",
  summary: "Mason executed and the loop completed. (Julius retrieval: empty)",
  pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/565",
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
  handleMasonEngineeringMessage: vi.fn(async () => h.handlerResult),
}));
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
    body: JSON.stringify({ approval_id: "approval-reproof-1", decision: "approve" }),
  });
}

describe("fix B: the payload flip composes handler → spine → approve route", () => {
  beforeEach(() => {
    h.reset();
  });

  it("flips the payload when a dispatched Mason run records blocked (closedLoopTerminalState escalated)", async () => {
    h.handlerResult = DISPATCHED_BLOCKED_RESULT;

    const { POST } = await import("@/app/api/harmony/autonomy/approve/route");
    const res = await POST(approveRequest());
    const body = await res.json();

    // The approval is recorded (payload flipped) even though the recorded
    // execution headline is honestly blocked.
    expect(h.approveApprovalCalls).toEqual([["founder-1", "approval-reproof-1"]]);
    expect(h.payloadStatus).toBe("approved");
    expect(res.status).toBe(200);
    expect(body.status).toBe("approved");
    expect(body.execution_result.status).toBe("blocked");
    expect(body.execution_result.result_data.closedLoopTerminalState).toBe("escalated");
  });

  it("does NOT flip when the runtime was never invoked — and the payload stays retryable", async () => {
    h.handlerResult = NOT_INVOKED_RESULT;

    const { POST } = await import("@/app/api/harmony/autonomy/approve/route");
    const first = await POST(approveRequest());
    const firstBody = await first.json();

    expect(first.status).toBe(202);
    expect(firstBody.status).toBe("approved_blocked");
    expect(h.approveApprovalCalls).toEqual([]);
    expect(h.payloadStatus).toBe("pending");
    // The recorded refusal is recoverable, so it is not a terminal prior:
    // a later approval re-dispatches instead of replaying the refusal.
    expect(h.recorded).toHaveLength(1);
    expect((h.recorded[0]?.error as { recoverable?: boolean } | null)?.recoverable).toBe(true);

    // Retry with a runtime that now runs to completion: the SAME payload
    // resumes, executes, and flips.
    h.handlerResult = COMPLETED_RESULT;
    const second = await POST(approveRequest());
    const secondBody = await second.json();

    expect(second.status).toBe(200);
    expect(secondBody.status).toBe("approved");
    expect(h.approveApprovalCalls).toEqual([["founder-1", "approval-reproof-1"]]);
    expect(h.payloadStatus).toBe("approved");
    expect(h.recorded[0]?.status).toBe("completed");
  });

  it("spine signal: dispatched is true only when the runtime genuinely ran", async () => {
    const { resumeApprovedExecution } = await import("@/lib/harmony/autonomy/execution-resumption");
    type ResumeDeps = import("@/lib/harmony/autonomy/execution-resumption").ResumeDeps;
    const deps = (runMason: ResumeDeps["runMason"]): Partial<ResumeDeps> => ({
      getApprovalPayload: async () => h.buildPayload() as never,
      getApprovedApprovalPayload: async () => null,
      recordExecutionResult: async (_u, _c, result) => result,
      findExecutionResultByExecutionId: async () => null,
      findExecutionResultByRequestId: async () => null,
      findExecutionResultByCorrelationId: async () => null,
      runConnector: async () => ({ ok: true, status: "completed", message: "ok" }),
      runMason,
      runWorkItem: async () => "completed",
      now: () => new Date("2026-12-30T03:03:00.000Z"),
    });

    const dispatched = await resumeApprovedExecution(
      "founder-1",
      "approval-reproof-1",
      "company-1",
      deps(async () => DISPATCHED_BLOCKED_RESULT),
    );
    expect(dispatched.ok).toBe(false);
    expect(dispatched.dispatched).toBe(true);
    expect(dispatched.execution_result?.status).toBe("blocked");

    const notInvoked = await resumeApprovedExecution(
      "founder-1",
      "approval-reproof-1",
      "company-1",
      deps(async () => NOT_INVOKED_RESULT),
    );
    expect(notInvoked.ok).toBe(false);
    expect(notInvoked.dispatched).toBe(false);

    const threw = await resumeApprovedExecution(
      "founder-1",
      "approval-reproof-1",
      "company-1",
      deps(async () => {
        throw new Error("mason_production_runtime_not_invoked");
      }),
    );
    expect(threw.ok).toBe(false);
    expect(threw.dispatched).toBe(false);
    expect(threw.execution_result?.error?.code).toBe("resume_exception");
  });
});
