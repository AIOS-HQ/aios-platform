import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Base + CI gate + audit fix round (2026-12-29, PR #563 diagnosis):
 *  Fix 1 — the ordered base branch is authoritative: authorship schema,
 *          deterministic objective parser, contract/bridge null default
 *          (the GitHub client resolves the repo's real default).
 *  Fix 2 — the CI gate observes reality: aggregate "validate" check
 *          satisfies the defaults it executes; absence is pending inside
 *          a registration grace window and fails closed after it.
 *  Fix 3 — audit integrity: superseding records carry explicit nulls, and
 *          the recorded status composes runtime + closed-loop terminal
 *          state.
 */

const h = vi.hoisted(() => ({
  runtimeCalls: [] as Array<Record<string, unknown>>,
  loopCalls: [] as unknown[],
  authoredJson: null as string | null,
  githubRuns: [] as Array<Record<string, unknown>>,
  loopTerminal: "completed" as string,
}));

const runLoopMock = vi.fn();
const runGithubReadMock = vi.fn();
const createApprovalPayloadMock = vi.fn(
  async (_userId: string, _companyId: string | null, payload: unknown) => payload,
);

vi.mock("@/lib/ai/provider", () => ({
  getProvider: vi.fn(() => ({
    name: "test",
    generate: async () =>
      h.authoredJson ??
      JSON.stringify({ outcome: "plan_only", branchName: null, baseBranch: null, issueTitle: null, issueBody: null, issueLabels: [], fileChanges: [] }),
  })),
  isRealProviderConfigured: vi.fn(() => true),
}));

vi.mock("@/lib/julius/mason-retrieval", () => ({
  retrieveMasonExecutionContext: vi.fn(async (input: { context: Record<string, unknown> }) => ({
    status: "found",
    context: { ...input.context, timestamp: new Date().toISOString() },
    entries: [],
    degraded: false,
    error: null,
  })),
}));

vi.mock("@/lib/workforce/mason-closed-loop", () => ({
  runMasonClosedLoopExecution: (...args: unknown[]) => runLoopMock(...args),
}));

vi.mock("@/lib/harmony/code/mason-production-runtime", () => ({
  runMasonProductionRuntime: vi.fn(async (input: Record<string, unknown>) => {
    h.runtimeCalls.push(input);
    return {
      status: "completed",
      summary: "runtime complete",
      pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/77",
      previewUrl: null,
      executionId: (input.executionIdentity as Record<string, unknown>).executionId,
      branch: input.branchName,
      commitSha: "abc123",
      pullRequestNumber: 77,
      validationMode: "external_ci",
    };
  }),
}));

vi.mock("@/lib/harmony/code/mason-ledger", async () => {
  const actual = await vi.importActual<typeof import("@/lib/harmony/code/mason-ledger")>(
    "@/lib/harmony/code/mason-ledger",
  );
  return {
    ...actual,
    appendMasonLedgerEvent: vi.fn(async () => ({ id: "ledger-1" })),
    listMasonExecutionTimeline: vi.fn(async () => []),
  };
});

vi.mock("@/lib/workforce/mason-learning", () => ({
  recordMasonEngineeringLearning: vi.fn(async () => ({ julius: { status: "written" }, companySkill: null })),
}));

vi.mock("@/lib/integrations/clients/github", () => ({
  runGithubRead: (...args: unknown[]) => runGithubReadMock(...args),
}));

vi.mock("@/lib/integrations/clients/vercel", () => ({
  getCanonicalVercelDeploymentStatus: vi.fn(async () => ({
    status: "healthy",
    evidenceTier: "github_vercel_deployment_status",
    evidenceSources: ["github_vercel_status"],
    environment: "preview",
    requestedGitSha: "abc123",
    gitSha: "abc123",
    gitShaMatches: true,
    requiredChecksPassed: true,
  })),
}));

vi.mock("@/lib/integrations/token-refresh", () => ({
  getValidAccessToken: vi.fn(async () => "test-token"),
}));

vi.mock("@/lib/harmony/autonomy/data-access", () => ({
  getActiveDirectives: vi.fn(async () => []),
  createApprovalPayload: (...args: unknown[]) =>
    createApprovalPayloadMock(...(args as [string, string | null, unknown])),
}));

import { parseMasonAuthorshipResponse } from "@/lib/workforce/mason-authorship";
import { createMasonEngineeringTaskContract } from "@/lib/harmony/code/mason-engineering-task";
import { createMasonExecutionIdentity } from "@/lib/harmony/code/mason-execution-identity";
import { createMasonExecutionBridge } from "@/lib/harmony/code/mason-execution-bridge";
import { createMasonLiveExecutionPlan } from "@/lib/harmony/code/mason-live-execution";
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
import { resumeApprovedExecution, type ResumeDeps } from "@/lib/harmony/autonomy/execution-resumption";
import type { ApprovalPayload, ExecutionResult } from "@/lib/harmony/autonomy/types";

const FOUNDER = { role: "founder" as const, verified: true, source: "server_session" as const };
const NOW = new Date("2026-12-29T23:30:00.000Z");

beforeEach(() => {
  h.runtimeCalls.length = 0;
  h.loopCalls.length = 0;
  h.authoredJson = null;
  h.githubRuns = [];
  h.loopTerminal = "completed";
  runLoopMock.mockReset();
  runGithubReadMock.mockReset();
  createApprovalPayloadMock.mockClear();
  runGithubReadMock.mockResolvedValue({ ok: true, data: { runs: h.githubRuns } });
  runLoopMock.mockImplementation(async (input: Record<string, unknown>, adapters: Record<string, unknown>) => {
    h.loopCalls.push(input);
    await (adapters.runExecution as (i: unknown) => Promise<unknown>)({ ...input, plan: { summary: "grounded" } });
    return {
      executionId: input.executionId,
      correlationId: input.correlationId,
      terminalState: h.loopTerminal,
      states: [],
      report: { terminalState: h.loopTerminal },
    };
  });
});

/* ------------------------------------------------------------------ */
/* Fix 1 — base provenance                                             */
/* ------------------------------------------------------------------ */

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

describe("fix 1: deterministic objective parser", () => {
  it("extracts the base named by from/against/base-branch phrasing", async () => {
    const { parseBaseBranchFromObjective } = await import("@/lib/workforce/mason-authorship");
    expect(
      parseBaseBranchFromObjective(
        "Create a new branch named mason/x from beta-integration. On that branch, create one file and open a pull request against beta-integration. Do not merge anything.",
      ),
    ).toBe("beta-integration");
    expect(parseBaseBranchFromObjective("Open a pull request against release/2027-01 please")).toBe("release/2027-01");
    expect(parseBaseBranchFromObjective("Use base branch develop for this work")).toBe("develop");
    expect(parseBaseBranchFromObjective("Merge the feature into main")).toBe("main");
  });

  it("returns null when no base is named, when names conflict, or when the candidate is not a branch reference", async () => {
    const { parseBaseBranchFromObjective } = await import("@/lib/workforce/mason-authorship");
    expect(parseBaseBranchFromObjective("Fix the login bug and open a pull request")).toBeNull();
    expect(parseBaseBranchFromObjective("Create from beta-integration but target against main")).toBeNull();
    expect(parseBaseBranchFromObjective("Create the branch from ../outside")).toBeNull();
    expect(parseBaseBranchFromObjective("Rebase from feature//double-slash")).toBeNull();
  });
});

describe("fix 1: authorship proposal carries baseBranch", () => {
  it("parses and validates an authored base branch", () => {
    const proposal = parseMasonAuthorshipResponse(
      JSON.stringify({
        outcome: "open_pull_request",
        branchName: "mason/authored",
        baseBranch: "beta-integration",
        fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
        issueLabels: [],
      }),
    );
    expect(proposal?.baseBranch).toBe("beta-integration");
  });

  it("drops an authored base that is not a valid branch reference, and nulls it for plan_only", () => {
    const invalid = parseMasonAuthorshipResponse(
      JSON.stringify({
        outcome: "open_pull_request",
        branchName: "mason/authored",
        baseBranch: "not a branch!!",
        fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
        issueLabels: [],
      }),
    );
    expect(invalid?.baseBranch).toBeNull();

    const planOnly = parseMasonAuthorshipResponse(
      JSON.stringify({ outcome: "plan_only", baseBranch: "beta-integration", fileChanges: [] }),
    );
    expect(planOnly?.baseBranch).toBeNull();
  });
});

describe("fix 1: contract and bridge default to null, never a literal", () => {
  function identity() {
    return createMasonExecutionIdentity({
      userId: "founder-1",
      companyId: "company-1",
      actorId: "founder-1",
      source: "founder_session",
      repository: "AIOS-HQ/aios-platform",
      objective: "Ship it",
      correlationId: "base-fix",
    });
  }

  it("contract builder: explicit base wins; absent base is null", () => {
    const explicit = createMasonEngineeringTaskContract({
      objective: "Ship it",
      repository: "AIOS-HQ/aios-platform",
      executionIdentity: identity(),
      baseBranch: "beta-integration",
    });
    expect(explicit.runtimeRequest.baseBranch).toBe("beta-integration");

    const absent = createMasonEngineeringTaskContract({
      objective: "Ship it",
      repository: "AIOS-HQ/aios-platform",
      executionIdentity: identity(),
    });
    expect(absent.runtimeRequest.baseBranch).toBeNull();

    const blank = createMasonEngineeringTaskContract({
      objective: "Ship it",
      repository: "AIOS-HQ/aios-platform",
      executionIdentity: identity(),
      baseBranch: "   ",
    });
    expect(blank.runtimeRequest.baseBranch).toBeNull();
  });

  it("bridge: scopedPlan.baseBranch is null when unspecified", () => {
    const unspecified = createMasonExecutionBridge({
      objective: "Fix the bug",
      repository: "AIOS-HQ/aios-platform",
      requesterRole: "founder",
      founderApproved: true,
    });
    expect(unspecified.scopedPlan.baseBranch).toBeNull();

    const specified = createMasonExecutionBridge({
      objective: "Fix the bug",
      repository: "AIOS-HQ/aios-platform",
      requesterRole: "founder",
      founderApproved: true,
      baseBranch: "beta-integration",
    });
    expect(specified.scopedPlan.baseBranch).toBe("beta-integration");
  });

  it("live plan: both create_branch and open_pull_request carry the ordered base; unspecified base is undefined so the client fallback engages", () => {
    const withBase = createMasonLiveExecutionPlan({
      objective: "Fix the bug and open a PR",
      repository: "AIOS-HQ/aios-platform",
      requesterRole: "founder",
      requestedOutcome: "open_pull_request",
      founderApproved: true,
      baseBranch: "beta-integration",
      branchName: "mason/fix",
      openPullRequest: true,
      fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
    });
    const createBranch = withBase.operations.find((op) => op.kind === "github_create_branch");
    const openPr = withBase.operations.find((op) => op.kind === "github_open_pull_request");
    expect(createBranch?.params.base).toBe("beta-integration");
    expect(openPr?.params.base).toBe("beta-integration");

    const withoutBase = createMasonLiveExecutionPlan({
      objective: "Fix the bug and open a PR",
      repository: "AIOS-HQ/aios-platform",
      requesterRole: "founder",
      requestedOutcome: "open_pull_request",
      founderApproved: true,
      branchName: "mason/fix",
      openPullRequest: true,
      fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
    });
    const createBranch2 = withoutBase.operations.find((op) => op.kind === "github_create_branch");
    const openPr2 = withoutBase.operations.find((op) => op.kind === "github_open_pull_request");
    expect(createBranch2?.params.base).toBeUndefined();
    expect(openPr2?.params.base).toBeUndefined();
  });
});

describe("fix 1: GitHub client falls back to the repository's real default branch", () => {
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

  function stubFetch(defaultBranch: string) {
    fetchCalls.length = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      fetchCalls.push({ url, init });
      const respond = (json: unknown, status = 200) => ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => json,
      });
      if (url === "https://api.github.com/repos/AIOS-HQ/aios-platform") {
        return respond({ default_branch: defaultBranch });
      }
      if (url.startsWith("https://api.github.com/repos/AIOS-HQ/aios-platform/git/ref/heads/")) {
        return respond({ object: { sha: "sha-of-base" } });
      }
      if (url === "https://api.github.com/repos/AIOS-HQ/aios-platform/git/refs") {
        return respond({ ref: "refs/heads/mason/x" }, 201);
      }
      if (url === "https://api.github.com/repos/AIOS-HQ/aios-platform/pulls") {
        return respond({ number: 9, html_url: "https://github.com/AIOS-HQ/aios-platform/pull/9" }, 201);
      }
      return respond({ message: "unexpected" }, 404);
    });
  }

  it("create_branch without a base resolves the repo default via lookup (not a literal)", async () => {
    stubFetch("develop");
    const { runGithubWrite } = await import("@/lib/integrations/clients/github-write");
    const result = await runGithubWrite("founder-1", "create_branch", {
      repo: "AIOS-HQ/aios-platform",
      branch: "mason/x",
    });
    expect(result.ok).toBe(true);
    expect(result.data?.base).toBe("develop");
    expect(fetchCalls.some((call) => call.url.endsWith("/git/ref/heads/develop"))).toBe(true);
    vi.unstubAllGlobals();
  });

  it("open_pull_request with a null base resolves the repo default via lookup", async () => {
    stubFetch("develop");
    const { runGithubWrite } = await import("@/lib/integrations/clients/github-write");
    const result = await runGithubWrite("founder-1", "open_pull_request", {
      repo: "AIOS-HQ/aios-platform",
      title: "Mason PR",
      head: "mason/x",
      base: null,
    });
    expect(result.ok).toBe(true);
    const post = fetchCalls.find((call) => call.url.endsWith("/pulls"));
    expect(JSON.parse(String(post?.init?.body)).base).toBe("develop");
    vi.unstubAllGlobals();
  });

  it("an explicit base is used verbatim and no default lookup happens", async () => {
    stubFetch("develop");
    const { runGithubWrite } = await import("@/lib/integrations/clients/github-write");
    const result = await runGithubWrite("founder-1", "create_branch", {
      repo: "AIOS-HQ/aios-platform",
      branch: "mason/x",
      base: "beta-integration",
    });
    expect(result.ok).toBe(true);
    expect(result.data?.base).toBe("beta-integration");
    expect(fetchCalls.some((call) => call.url === "https://api.github.com/repos/AIOS-HQ/aios-platform")).toBe(false);
    expect(fetchCalls.some((call) => call.url.endsWith("/git/ref/heads/beta-integration"))).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe("fix 1: handler wiring precedence — explicit input > authored > parsed > null", () => {
  async function runHandler(overrides: Record<string, unknown>) {
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");
    return handleMasonEngineeringMessage({
      userId: "founder-1",
      companyId: "co-1",
      repository: "AIOS-HQ/aios-platform",
      message: "Do the work",
      requesterAuthorization: FOUNDER,
      ...overrides,
    } as never);
  }

  function authoredWith(baseBranch: string | null) {
    h.authoredJson = JSON.stringify({
      outcome: "open_pull_request",
      branchName: "mason/authored",
      baseBranch,
      issueTitle: null,
      issueBody: null,
      issueLabels: [],
      fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
    });
  }

  it("explicit caller base beats authored and parsed values", async () => {
    authoredWith("develop");
    await runHandler({
      message: "Create a branch from beta-integration and open a pull request against beta-integration",
      baseBranch: "release/1.0",
      requestedOutcome: "open_pull_request",
      branchName: "mason/x",
      fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
    });
    expect(h.runtimeCalls[0]?.baseBranch).toBe("release/1.0");
  });

  it("authored base beats the parsed objective value", async () => {
    authoredWith("develop");
    await runHandler({
      message: "Create a branch from beta-integration and open a pull request against beta-integration",
    });
    expect(h.runtimeCalls[0]?.baseBranch).toBe("develop");
  });

  it("the deterministic parser supplies the base when neither caller nor authorship does", async () => {
    authoredWith(null);
    await runHandler({
      message:
        "Create a new branch named mason/retest from beta-integration. On that branch create one file and open a pull request against beta-integration.",
    });
    expect(h.runtimeCalls[0]?.baseBranch).toBe("beta-integration");
  });

  it("no base anywhere resolves to null (the client default lookup decides at execution)", async () => {
    authoredWith(null);
    await runHandler({ message: "Fix the login bug and open a pull request" });
    expect(h.runtimeCalls[0]?.baseBranch).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Fix 2 — CI gate                                                     */
/* ------------------------------------------------------------------ */

const DEFAULT_ALIASES = getGithubCheckAliasesForRequirements(defaultMasonValidationRequirements());
const AGGREGATE = getAggregateGithubCheckSatisfaction(defaultMasonValidationRequirements());

function ciSample(): CiWatchSample {
  return {
    status: "pending",
    requiredChecksPassed: false,
    headSha: "sha-1",
    repository: "AIOS-HQ/aios-platform",
    prNumber: 42,
    branch: "mason/test",
    observedAt: new Date().toISOString(),
  };
}

function observedCheck(overrides: Partial<CiObservedCheck> = {}): CiObservedCheck {
  return {
    name: "validate",
    status: "completed",
    conclusion: "success",
    lifecycle: "passed",
    headSha: "sha-1",
    branch: "mason/test",
    repository: "AIOS-HQ/aios-platform",
    prNumber: 42,
    workflowId: "wf-1",
    checkId: "check-1",
    source: "check_run",
    observedAt: new Date().toISOString(),
    ...overrides,
  };
}

function ciBinding(overrides: Record<string, unknown> = {}) {
  return {
    repository: "AIOS-HQ/aios-platform",
    prNumber: 42,
    branch: "mason/test",
    expectedHeadSha: "sha-1",
    requiredChecks: DEFAULT_ALIASES,
    aggregateCheckSatisfaction: AGGREGATE,
    ...overrides,
  };
}

describe("fix 2: registration grace — absence is pending inside the window, failed after it", () => {
  it("no observed checks + deadline in the future → pending", () => {
    const result = classifyCiEvidenceBinding(
      ciSample(),
      ciBinding({ missingChecksPendingUntilMs: Date.now() + 60_000 }),
      [],
    );
    expect(result.status).toBe("pending");
    expect(result.detail).toBe("required_checks_pending");
    expect(result.requiredChecksPassed).toBe(false);
  });

  it("no observed checks + deadline in the past → failed closed", () => {
    const result = classifyCiEvidenceBinding(
      ciSample(),
      ciBinding({ missingChecksPendingUntilMs: Date.now() - 1 }),
      [],
    );
    expect(result.status).toBe("failed");
    expect(result.detail).toBe("required_checks_missing");
  });

  it("an observed failure outranks the grace window", () => {
    const failedLint = observedCheck({ name: "lint", conclusion: "failure", lifecycle: "failed" });
    const result = classifyCiEvidenceBinding(
      ciSample(),
      ciBinding({ missingChecksPendingUntilMs: Date.now() + 60_000 }),
      [failedLint],
    );
    expect(result.status).toBe("failed");
    expect(result.detail).toBe("required_check_failed");
  });
});

describe("fix 2: the aggregate validate check satisfies the defaults it executes", () => {
  it("validate success → all five defaults pass", () => {
    const result = classifyCiEvidenceBinding(ciSample(), ciBinding(), [observedCheck()]);
    expect(result.status).toBe("passed");
    expect(result.requiredChecksPassed).toBe(true);
    expect(result.checkClassifications).toHaveLength(DEFAULT_ALIASES.length);
    expect(result.checkClassifications?.every((entry) => entry.status === "passed")).toBe(true);
  });

  it("validate failure → the defaults fail", () => {
    const result = classifyCiEvidenceBinding(
      ciSample(),
      ciBinding(),
      [observedCheck({ conclusion: "failure", lifecycle: "failed" })],
    );
    expect(result.status).toBe("failed");
    expect(result.detail).toBe("required_check_failed");
  });

  it("validate still running → pending", () => {
    const result = classifyCiEvidenceBinding(
      ciSample(),
      ciBinding(),
      [observedCheck({ status: "in_progress", conclusion: null, lifecycle: "pending" })],
    );
    expect(result.status).toBe("pending");
    expect(result.requiredChecksPassed).toBe(false);
  });

  it("without the aggregate mapping the same evidence is missing (the Dec 29 defect, isolated)", () => {
    const binding = ciBinding();
    delete (binding as Record<string, unknown>).aggregateCheckSatisfaction;
    const result = classifyCiEvidenceBinding(ciSample(), binding, [observedCheck()]);
    expect(result.status).toBe("failed");
    expect(result.detail).toBe("required_checks_missing");
  });
});

describe("fix 2: production readCiStatus adapter composes grace + aggregate", () => {
  async function captureAdapters(callback: (input: never, adapters: never) => Promise<void>) {
    runLoopMock.mockImplementationOnce(async (input: unknown, adapters: unknown) => {
      await (adapters as { runExecution: (i: unknown) => Promise<unknown> }).runExecution({
        ...(input as Record<string, unknown>),
        plan: { summary: "grounded" },
      });
      await callback(input as never, adapters as never);
      return {
        executionId: (input as Record<string, unknown>).executionId,
        correlationId: (input as Record<string, unknown>).correlationId,
        terminalState: "completed",
        states: [],
        report: { terminalState: "completed" },
      };
    });
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");
    return handleMasonEngineeringMessage({
      userId: "founder-1",
      companyId: "co-1",
      repository: "AIOS-HQ/aios-platform",
      message: "Validate the exact PR head",
      requesterAuthorization: FOUNDER,
      requestedOutcome: "open_pull_request",
      branchName: "mason/base-ci-audit",
      fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
    } as never);
  }

  function validateRun(overrides: Record<string, unknown> = {}) {
    return {
      name: "validate",
      status: "completed",
      conclusion: "success",
      head_sha: "abc123",
      head_branch: "mason/base-ci-audit",
      repository: "AIOS-HQ/aios-platform",
      pr_number: 77,
      workflow_id: 11,
      id: 22,
      updated_at: new Date().toISOString(),
      ...overrides,
    };
  }

  it("no checks yet + fresh CI-stage start → pending (registration grace)", async () => {
    runGithubReadMock.mockResolvedValue({ ok: true, data: { runs: [] } });
    await captureAdapters(async (input, adapters) => {
      const ci = await (adapters as { readCiStatus: (i: unknown) => Promise<{ status: string; detail?: string }> }).readCiStatus({
        ...(input as Record<string, unknown>),
        attempt: 1,
        ciPollStartedAt: Date.now(),
      });
      expect(ci.status).toBe("pending");
      expect(ci.detail).toBe("required_checks_pending");
    });
  });

  it("no checks + CI-stage start older than the grace window → failed closed", async () => {
    runGithubReadMock.mockResolvedValue({ ok: true, data: { runs: [] } });
    await captureAdapters(async (input, adapters) => {
      const ci = await (adapters as { readCiStatus: (i: unknown) => Promise<{ status: string; detail?: string }> }).readCiStatus({
        ...(input as Record<string, unknown>),
        attempt: 1,
        ciPollStartedAt: Date.now() - CI_REGISTRATION_GRACE_MS - 5_000,
      });
      expect(ci.status).toBe("failed");
      expect(ci.detail).toBe("required_checks_missing");
    });
  });

  it("no stage start (single-shot read) keeps the fail-closed default", async () => {
    runGithubReadMock.mockResolvedValue({ ok: true, data: { runs: [] } });
    await captureAdapters(async (input, adapters) => {
      const ci = await (adapters as { readCiStatus: (i: unknown) => Promise<{ status: string; detail?: string }> }).readCiStatus({
        ...(input as Record<string, unknown>),
        attempt: 1,
      });
      expect(ci.status).toBe("failed");
      expect(ci.detail).toBe("required_checks_missing");
    });
  });

  it("the repo's single validate run satisfies the five defaults through the adapter", async () => {
    runGithubReadMock.mockResolvedValue({ ok: true, data: { runs: [validateRun()] } });
    await captureAdapters(async (input, adapters) => {
      const ci = await (adapters as { readCiStatus: (i: unknown) => Promise<{ status: string; requiredChecksPassed?: boolean }> }).readCiStatus({
        ...(input as Record<string, unknown>),
        attempt: 1,
        ciPollStartedAt: Date.now(),
      });
      expect(ci.status).toBe("passed");
      expect(ci.requiredChecksPassed).toBe(true);
    });
  });

  it("a failing validate run still fails through the adapter", async () => {
    runGithubReadMock.mockResolvedValue({ ok: true, data: { runs: [validateRun({ conclusion: "failure" })] } });
    await captureAdapters(async (input, adapters) => {
      const ci = await (adapters as { readCiStatus: (i: unknown) => Promise<{ status: string; detail?: string }> }).readCiStatus({
        ...(input as Record<string, unknown>),
        attempt: 1,
        ciPollStartedAt: Date.now(),
      });
      expect(ci.status).toBe("failed");
      expect(ci.detail).toBe("required_check_failed");
    });
  });
});

/* ------------------------------------------------------------------ */
/* Fix 3 — audit integrity                                             */
/* ------------------------------------------------------------------ */

describe("fix 3: handler composes runtime status with the loop terminal state", () => {
  it("runtime completed + loop escalated → blocked, naming the loop state", async () => {
    h.loopTerminal = "escalated";
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");
    const result = await handleMasonEngineeringMessage({
      userId: "founder-1",
      companyId: "co-1",
      repository: "AIOS-HQ/aios-platform",
      message: "Ship the change",
      requesterAuthorization: FOUNDER,
      requestedOutcome: "open_pull_request",
      branchName: "mason/x",
      fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
    } as never);
    expect(result.status).toBe("blocked");
    expect(result.summary).toContain("escalated");
    expect((result.diagnostics as Record<string, unknown>).closedLoopTerminalState).toBe("escalated");
  });

  it("runtime completed + loop completed → completed", async () => {
    h.loopTerminal = "completed";
    const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");
    const result = await handleMasonEngineeringMessage({
      userId: "founder-1",
      companyId: "co-1",
      repository: "AIOS-HQ/aios-platform",
      message: "Ship the change",
      requesterAuthorization: FOUNDER,
      requestedOutcome: "open_pull_request",
      branchName: "mason/x",
      fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
    } as never);
    expect(result.status).toBe("completed");
  });
});

function masonContract() {
  const executionIdentity = createMasonExecutionIdentity({
    userId: "founder-1",
    companyId: "company-1",
    actorId: "founder-1",
    source: "founder_session",
    repository: "AIOS-HQ/aios-platform",
    objective: "Open a pull request for the retest note",
    correlationId: "base-ci-audit-fix",
  });
  return createMasonEngineeringTaskContract({
    objective: "Open a pull request for the retest note",
    repository: "AIOS-HQ/aios-platform",
    executionIdentity,
    requestedOutcome: "open_pull_request",
    branchName: "mason/base-ci-audit-fix",
    fileChanges: [{ path: "docs/retest-note.md", content: "# retest\n" }],
  });
}

async function masonPayload(): Promise<ApprovalPayload> {
  const { determineMasonExecutionReadiness } = await import("@/lib/harmony/autonomy/mason-integration");
  const contract = masonContract();
  await determineMasonExecutionReadiness(
    "founder-1",
    "company-1",
    contract.objective,
    contract.repository,
    0,
    false,
    { taskContract: contract },
  );
  return createApprovalPayloadMock.mock.calls[0]?.[2] as ApprovalPayload;
}

function resumeDeps(
  payload: ApprovalPayload,
  overrides: Partial<ResumeDeps> = {},
): { deps: Partial<ResumeDeps>; recorded: ExecutionResult[] } {
  const recorded: ExecutionResult[] = [];
  const deps: Partial<ResumeDeps> = {
    getApprovalPayload: async () => payload,
    getApprovedApprovalPayload: async () => null,
    recordExecutionResult: async (_u, _c, result) => {
      recorded.push(result);
      return result;
    },
    findExecutionResultByExecutionId: async () => null,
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

describe("fix 3: spine records explicit nulls and the loop's terminal state", () => {
  it("a completed resume records error: null (present, not undefined) and closedLoopTerminalState", async () => {
    const payload = await masonPayload();
    const runMason = vi.fn(async () => ({
      status: "completed",
      summary: "PR opened",
      pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/999",
      previewUrl: null,
      diagnostics: { closedLoopTerminalState: "completed" },
    }));
    const { deps, recorded } = resumeDeps(payload, { runMason });
    const outcome = await resumeApprovedExecution("founder-1", payload.approval_id, "company-1", deps);

    expect(outcome.ok).toBe(true);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.status).toBe("completed");
    expect("error" in (recorded[0] as ExecutionResult)).toBe(true);
    expect(recorded[0]?.error).toBeNull();
    expect(recorded[0]?.result_data?.closedLoopTerminalState).toBe("completed");
  });

  it("runtime completed + loop escalated (handler-composed blocked) records blocked with the loop state named", async () => {
    const payload = await masonPayload();
    const runMason = vi.fn(async () => ({
      status: "blocked",
      summary: "PR opened. The closed loop terminated escalated after the runtime completed its operations.",
      pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/999",
      previewUrl: null,
      diagnostics: { closedLoopTerminalState: "escalated" },
    }));
    const { deps, recorded } = resumeDeps(payload, { runMason });
    const outcome = await resumeApprovedExecution("founder-1", payload.approval_id, "company-1", deps);

    expect(outcome.ok).toBe(false);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.status).toBe("blocked");
    expect(recorded[0]?.error?.code).toBe("blocked");
    expect(recorded[0]?.result_data?.closedLoopTerminalState).toBe("escalated");
  });
});
