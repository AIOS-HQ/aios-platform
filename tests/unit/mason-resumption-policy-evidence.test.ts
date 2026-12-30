import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMasonEngineeringTaskContract } from "@/lib/harmony/code/mason-engineering-task";
import { createMasonExecutionIdentity } from "@/lib/harmony/code/mason-execution-identity";
import { resumeApprovedExecution, type ResumeDeps } from "@/lib/harmony/autonomy/execution-resumption";
import { buildWorkItemApprovalPayload } from "@/lib/harmony/autonomy/work-approval";
import {
  buildConnectorApprovalPayload,
  evaluateConnectorRun,
} from "@/lib/harmony/autonomy/connector-policy";
import type { ApprovalPayload, ExecutionResult } from "@/lib/harmony/autonomy/types";

/**
 * Resumption-fix regression suite (2026-12-29 incident): Mason approval
 * payloads never embedded the canonical policy evidence the resume dispatch
 * validates (original_params.policyDecision), so every Mason approval blocked
 * deterministically with missing_policy_decision and Mason was never invoked.
 */

const createApprovalPayloadMock = vi.fn(
  async (_userId: string, _companyId: string | null, payload: ApprovalPayload) => payload,
);

vi.mock("@/lib/harmony/autonomy/data-access", () => ({
  getActiveDirectives: vi.fn(async () => []),
  createApprovalPayload: (...args: unknown[]) =>
    createApprovalPayloadMock(...(args as [string, string | null, ApprovalPayload])),
}));

const NOW = new Date("2026-12-29T21:30:00.000Z");

function masonContract() {
  const executionIdentity = createMasonExecutionIdentity({
    userId: "founder-1",
    companyId: "company-1",
    actorId: "founder-1",
    source: "founder_session",
    repository: "AIOS-HQ/aios-platform",
    objective: "Open a pull request for the retest note",
    correlationId: "resumption-fix-regression",
  });
  return createMasonEngineeringTaskContract({
    objective: "Open a pull request for the retest note",
    repository: "AIOS-HQ/aios-platform",
    executionIdentity,
    requestedOutcome: "open_pull_request",
    branchName: "mason/resumption-fix-regression",
    fileChanges: [{ path: "docs/retest-note.md", content: "# retest\n" }],
  });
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

describe("Mason resumption policy evidence (fix)", () => {
  beforeEach(() => createApprovalPayloadMock.mockClear());

  it("Mason approval payloads embed the canonical policyDecision + policyScope", async () => {
    const { determineMasonExecutionReadiness } = await import(
      "@/lib/harmony/autonomy/mason-integration"
    );
    const contract = masonContract();
    const readiness = await determineMasonExecutionReadiness(
      "founder-1",
      "company-1",
      contract.objective,
      contract.repository,
      0,
      false,
      { taskContract: contract },
    );

    expect(readiness.requires_approval).toBe(true);
    expect(createApprovalPayloadMock).toHaveBeenCalledTimes(1);
    const stored = createApprovalPayloadMock.mock.calls[0]?.[2] as ApprovalPayload;
    const params = stored.original_params as Record<string, unknown>;
    expect(params.policyDecision).toMatchObject({
      decision: "approval_required",
      requiresApproval: true,
      actor: "harmony",
      agent: "mason",
      domain: "engineering",
      action: "open_pull_request",
    });
    const decision = params.policyDecision as { approvedAt?: unknown };
    expect(typeof decision.approvedAt).toBe("string");
    expect(Number.isFinite(Date.parse(decision.approvedAt as string))).toBe(true);
    expect(params.policyScope).toEqual({ companyId: "company-1" });
  });

  it("a Mason-shaped payload now passes policy-evidence validation and resumes to completion", async () => {
    const { determineMasonExecutionReadiness } = await import(
      "@/lib/harmony/autonomy/mason-integration"
    );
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
    const stored = createApprovalPayloadMock.mock.calls[0]?.[2] as ApprovalPayload;

    const runMason = vi.fn(async () => ({
      status: "completed",
      summary: "PR opened",
      pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/999",
      previewUrl: null,
    }));
    const { deps, recorded } = resumeDeps(stored, { runMason });
    const outcome = await resumeApprovedExecution("founder-1", stored.approval_id, "company-1", deps);

    expect(outcome.ok).toBe(true);
    expect(outcome.error).toBeUndefined();
    expect(runMason).toHaveBeenCalledTimes(1);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.status).toBe("completed");
  });

  it("a legacy Mason payload without policy evidence still blocks with missing_policy_decision, recorded as a blocked result", async () => {
    const { determineMasonExecutionReadiness } = await import(
      "@/lib/harmony/autonomy/mason-integration"
    );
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
    const stored = createApprovalPayloadMock.mock.calls[0]?.[2] as ApprovalPayload;
    const legacyParams = { ...(stored.original_params as Record<string, unknown>) };
    delete legacyParams.policyDecision;
    delete legacyParams.policyScope;
    const legacy: ApprovalPayload = { ...stored, original_params: legacyParams };

    const runMason = vi.fn();
    const { deps, recorded } = resumeDeps(legacy, { runMason });
    const outcome = await resumeApprovedExecution("founder-1", legacy.approval_id, "company-1", deps);

    // The validator is not loosened: the block is deterministic, Mason is
    // never invoked, and the outcome is recorded + returned as a blocked
    // execution result (not thrown, not swallowed).
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe("missing_policy_decision");
    expect(runMason).not.toHaveBeenCalled();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.status).toBe("blocked");
    expect(recorded[0]?.error?.code).toBe("missing_policy_decision");
    expect(outcome.execution_result?.status).toBe("blocked");
    expect(outcome.execution_result?.error?.code).toBe("missing_policy_decision");
  });
});

describe("other producers' payloads still validate (regression)", () => {
  it("work-item payload resumes through runWorkItem", async () => {
    const payload = buildWorkItemApprovalPayload({ id: "wi_9", title: "Ship it" }, NOW);
    const runWorkItem = vi.fn(async () => "completed" as const);
    const { deps, recorded } = resumeDeps(payload, { runWorkItem });
    const outcome = await resumeApprovedExecution("founder-1", payload.approval_id, "company-1", deps);

    expect(outcome.ok).toBe(true);
    expect(runWorkItem).toHaveBeenCalledTimes(1);
    expect(recorded[0]?.status).toBe("completed");
  });

  it("connector payload resumes through runConnector", async () => {
    const policy = evaluateConnectorRun({ id: "create_issue", mode: "write", risk: "approval" }, 3);
    const built = buildConnectorApprovalPayload(
      "github",
      "create_issue",
      { repo: "AIOS-HQ/aios-platform" },
      policy,
      NOW,
    );
    const payload: ApprovalPayload = {
      ...built,
      original_params: { ...(built.original_params as Record<string, unknown>), connectionId: "conn-1" },
    };
    const runConnector = vi.fn(async () => ({ ok: true, status: "executed", message: "ok" }));
    const { deps, recorded } = resumeDeps(payload, { runConnector });
    const outcome = await resumeApprovedExecution("founder-1", payload.approval_id, null, deps);

    expect(outcome.ok).toBe(true);
    expect(runConnector).toHaveBeenCalledTimes(1);
    expect(recorded[0]?.status).toBe("completed");
  });
});
