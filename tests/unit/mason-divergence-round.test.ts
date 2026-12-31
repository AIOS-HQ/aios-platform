import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Divergence Round (2026-12-31) — one test block per fix, per the spec's
 * verification bar. Source audit: mason-plan-conformance-audit-2026-12-30.md
 * (D-1, D-4, D-2, D-8).
 *
 *  Fix 1 (D-1) structural branch wall — executor-level refusal of a commit
 *              request naming "main", audited in the ledger; mason/* flow
 *              unaffected; production adapters refuse before the connector.
 *  Fix 2 (D-4) close_pull_request — registered capability + GitHub-write
 *              implementation; a failed run's rollback closes its PR
 *              through the REAL connector runtime and records success.
 *  Fix 3 (D-2) kill switch fail-closed — a missing agent_autonomy_global
 *              row resolves to NOT allowed.
 *  Fix 4 (D-8) digest route founder gate — 403 for a merely authenticated
 *              non-founder; 200 for a founder.
 */

const h = vi.hoisted(() => ({
  gateRow: { data: null, error: null } as { data: unknown; error: unknown },
  currentUser: null as { id: string; email: string } | null,
  isAdmin: false,
  digestCalls: 0,
  reset() {
    this.gateRow = { data: null, error: null };
    this.currentUser = null;
    this.isAdmin = false;
    this.digestCalls = 0;
  },
}));

// Table-aware workforce client: the autonomy gate reads
// agent_autonomy_global through maybeSingle (driven by h.gateRow); every
// other table (agent_actions audit rows, ledger inserts) accepts writes
// and reads empty.
vi.mock("@/lib/event-mesh/workforce-client", () => {
  function builder(table: string): Record<string, unknown> {
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = () => b;
    b.order = () => b;
    b.limit = () => b;
    b.insert = () => b;
    b.update = () => b;
    b.maybeSingle = async () =>
      table === "agent_autonomy_global" ? h.gateRow : { data: null, error: null };
    b.single = async () => ({ data: null, error: null });
    b.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
    return b;
  }
  return {
    EVENT_MESH_WORKER_ENV: "AIOS_EVENT_MESH_WORKER",
    markEventMeshWorkerProcess: () => undefined,
    isEventMeshWorkerProcess: () => false,
    createWorkforceClient: async () => ({ from: (table: string) => builder(table) }),
  };
});

vi.mock("@/lib/integrations/token-refresh", () => ({
  getValidAccessToken: vi.fn(async () => "github-test-token"),
}));

vi.mock("@/lib/integrations/connector-config", () => ({
  isConnectorConfigured: vi.fn(() => true),
}));

vi.mock("@/lib/integrations/connections", () => ({
  getConnections: vi.fn(async () => [
    { provider: "github", status: "connected" },
    { provider: "vercel", status: "connected" },
  ]),
}));

vi.mock("@/lib/integrations/clients/vercel", () => ({
  getCanonicalVercelDeploymentStatus: vi.fn(async () => ({
    status: "healthy",
    evidenceTier: "github_vercel_deployment_status",
    evidenceSources: ["github_vercel_status"],
    gitShaMatches: true,
  })),
}));

vi.mock("@/lib/harmony/os/events", () => ({
  emitActivity: vi.fn(async () => undefined),
}));

vi.mock("@/lib/auth/user", () => ({
  getCurrentUser: vi.fn(async () => h.currentUser),
}));

vi.mock("@/lib/auth/roles", () => ({
  currentUserIsAdmin: vi.fn(async () => h.isAdmin),
  isFounderUser: vi.fn(() => h.isAdmin),
}));

vi.mock("@/lib/julius/wiring", () => ({
  resolvePrimaryCompanyId: vi.fn(async () => "co-1"),
}));

vi.mock("@/lib/harmony/autonomy/mason-digest-data", () => ({
  assembleMasonDigest: vi.fn(async () => {
    h.digestCalls += 1;
    return { sections: [], generatedAt: "2026-12-31T00:00:00.000Z" };
  }),
}));

import {
  assertMasonWorkingBranch,
  isMasonWorkingBranch,
} from "@/lib/harmony/code/mason-branch-wall";
import {
  executeMasonRuntimePlan,
  type MasonRuntimeExecutorAdapters,
} from "@/lib/harmony/code/mason-runtime-executor";
import { createMasonProductionAdapters } from "@/lib/harmony/code/mason-production-runtime";
import { createMasonEngineeringTaskContract } from "@/lib/harmony/code/mason-engineering-task";
import {
  createMasonRollbackPlan,
  executeMasonRollbackPlan,
} from "@/lib/harmony/code/mason-rollback";
import type { MasonRuntimeExecutionResult } from "@/lib/harmony/code/mason-runtime-executor";
import { getConnector } from "@/lib/integrations/connectors";
import { runGithubWrite } from "@/lib/integrations/clients/github-write";
import { assertMasonExecutionAllowed } from "@/lib/workforce/autonomy";
import { GET as digestGET } from "@/app/api/autonomy/digest/route";

const identity = {
  executionId: "mason:founder-1:co-1:aios:divergence",
  correlationId: "correlation-divergence",
  causationId: null,
  userId: "founder-1",
  companyId: "co-1",
  actorId: "founder-1",
  source: "founder_session" as const,
};

function recordingAdapters() {
  return {
    github: {
      createBranch: vi.fn(async () => ({ branch: "mason/fix-runtime" })),
      commitFile: vi.fn(async () => ({ commitSha: "commit-123" })),
      openPullRequest: vi.fn(async () => ({ url: "https://github.com/AIOS-HQ/aios-platform/pull/999" })),
      createIssue: vi.fn(async () => ({ number: 7 })),
      closePullRequest: vi.fn(async () => ({ closed: true })),
    },
    vercel: {
      inspectPreview: vi.fn(async () => ({ previewUrl: "https://preview.example.vercel.app" })),
    },
    harmony: {
      requestValidation: vi.fn(async () => ({ requested: true })),
      reportOutcome: vi.fn(async () => ({ reported: true })),
      recordActivity: vi.fn(async () => ({ recorded: true })),
      updateReviewQueue: vi.fn(async () => ({ queued: true })),
      updateJuliusMemory: vi.fn(async () => ({ remembered: true })),
      updateCompanySkills: vi.fn(async () => ({ learned: true })),
    },
  } satisfies MasonRuntimeExecutorAdapters;
}

function planInput(branchName: string) {
  return {
    objective: "Fix the AIOS GitHub integration bug and open a PR",
    repository: "AIOS-HQ/aios-platform",
    founderApproved: true,
    requesterRole: "founder" as const,
    requestedOutcome: "open_pull_request" as const,
    openPullRequest: true,
    branchName,
    fileChanges: [
      {
        path: "src/lib/example.ts",
        content: "export const example = true;\n",
        message: "Mason scoped runtime update",
      },
    ],
  };
}

beforeEach(() => {
  h.reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Divergence fix 1 — structural branch wall (audit D-1)", () => {
  it("refuses a commit request naming \"main\" before any GitHub adapter runs, and the refusal is written to the execution ledger", async () => {
    const adapters = recordingAdapters();
    const ledgerEvents: Array<Record<string, unknown>> = [];
    const ledgerWriter = vi.fn(async (event: Record<string, unknown>) => {
      ledgerEvents.push(event);
      return null;
    });

    const result = await executeMasonRuntimePlan(planInput("main"), adapters, {
      ledgerWriter: ledgerWriter as never,
      executionIdentity: identity,
    });

    expect(result.status).not.toBe("completed");
    expect(adapters.github.createBranch).not.toHaveBeenCalled();
    expect(adapters.github.commitFile).not.toHaveBeenCalled();
    expect(adapters.github.openPullRequest).not.toHaveBeenCalled();

    const blocked = result.results.find((r) => r.status === "blocked");
    expect(blocked?.summary).toContain("mason_branch_wall_refused");
    expect(blocked?.summary).toContain("\"main\"");

    // The audit: the plan loop records the blocked operation in
    // mason_execution_events via the ledger writer.
    const auditEvent = ledgerEvents.find(
      (e) =>
        e.eventType === "connector_operation_failed" &&
        typeof e.summary === "string" &&
        e.summary.includes("mason_branch_wall_refused"),
    );
    expect(auditEvent).toBeDefined();
    expect(auditEvent?.resultStatus).toBe("blocked");
  });

  it("leaves the normal mason/* flow unaffected end to end", async () => {
    const adapters = recordingAdapters();
    const ledgerWriter = vi.fn(async () => null);

    const result = await executeMasonRuntimePlan(planInput("mason/fix-runtime"), adapters, {
      ledgerWriter: ledgerWriter as never,
      executionIdentity: identity,
    });

    expect(result.status).toBe("completed");
    expect(adapters.github.createBranch).toHaveBeenCalledWith(
      expect.objectContaining({ branch: "mason/fix-runtime" }),
    );
    expect(adapters.github.commitFile).toHaveBeenCalledWith(
      expect.objectContaining({ branch: "mason/fix-runtime" }),
    );
    expect(adapters.github.openPullRequest).toHaveBeenCalledWith(
      expect.objectContaining({ head: "mason/fix-runtime" }),
    );
  });

  it("accepts only mason/* working branches at the predicate level", () => {
    expect(isMasonWorkingBranch("mason/fix-runtime")).toBe(true);
    expect(isMasonWorkingBranch("main")).toBe(false);
    expect(isMasonWorkingBranch("beta-integration")).toBe(false);
    expect(isMasonWorkingBranch("feature/mason-looking")).toBe(false);
    expect(isMasonWorkingBranch("mason/")).toBe(false);
    expect(isMasonWorkingBranch("")).toBe(false);
    expect(isMasonWorkingBranch(null)).toBe(false);
    expect(isMasonWorkingBranch(undefined)).toBe(false);
    expect(() => assertMasonWorkingBranch("main")).toThrow(/mason_branch_wall_refused/);
    expect(() => assertMasonWorkingBranch("mason/ok")).not.toThrow();
  });

  it("production GitHub-write adapters refuse a non-mason branch before any connector call", async () => {
    const adapters = createMasonProductionAdapters(productionInput());
    // The adapter methods assert synchronously, ahead of the connector
    // call — the throw IS the refusal (callers invoke them inside
    // try/catch: the executor and the rollback engine both do).
    expect(() =>
      adapters.github.commitFile({
        repository: "AIOS-HQ/aios-platform",
        branch: "main",
        path: "src/lib/example.ts",
        content: "export const x = 1;\n",
        message: "should never land",
      }),
    ).toThrow(/mason_branch_wall_refused/);
    expect(() =>
      adapters.github.createBranch({ repository: "AIOS-HQ/aios-platform", branch: "main" }),
    ).toThrow(/mason_branch_wall_refused/);
    expect(() =>
      adapters.github.openPullRequest({
        repository: "AIOS-HQ/aios-platform",
        title: "x",
        head: "main",
        body: "x",
      }),
    ).toThrow(/mason_branch_wall_refused/);
  });
});

function productionInput() {
  const taskContract = createMasonEngineeringTaskContract({
    objective: "Fix the AIOS GitHub integration bug",
    repository: "AIOS-HQ/aios-platform",
    executionIdentity: identity,
    requestedOutcome: "plan_only",
  });
  return {
    objective: "Fix the AIOS GitHub integration bug",
    repository: "AIOS-HQ/aios-platform",
    founderApproved: true,
    requesterRole: "founder" as const,
    requestedOutcome: "plan_only" as const,
    userId: "founder-1",
    companyId: "co-1",
    executionIdentity: identity,
    taskContract,
  };
}

function failedRuntimeWithPr(): MasonRuntimeExecutionResult {
  return {
    status: "failed",
    summary: "failed",
    pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/42",
    previewUrl: null,
    branch: "mason/rollback",
    commitSha: "commit-123",
    pullRequestNumber: 42,
    results: [
      {
        operation: {
          kind: "github_create_branch",
          connectorId: "github",
          capabilityId: "create_branch",
          approved: true,
          summary: "create branch",
          params: { repo: "AIOS-HQ/aios-platform", branch: "mason/rollback", base: "main" },
        },
        status: "completed",
        summary: "ok",
        output: { branch: "mason/rollback" },
      },
      {
        operation: {
          kind: "github_open_pull_request",
          connectorId: "github",
          capabilityId: "open_pull_request",
          approved: true,
          summary: "open pr",
          params: { repo: "AIOS-HQ/aios-platform", title: "x", head: "mason/rollback", base: "main", body: "x" },
        },
        status: "completed",
        summary: "ok",
        output: { pr_number: 42, url: "https://github.com/AIOS-HQ/aios-platform/pull/42" },
      },
      {
        operation: {
          kind: "validation_request",
          connectorId: "harmony",
          capabilityId: "request_validation_commands",
          approved: true,
          summary: "validate",
          params: { repo: "AIOS-HQ/aios-platform", branch: "mason/rollback", commands: ["npm test"] },
        },
        status: "failed",
        summary: "validation failed",
      },
    ],
    plan: {
      bridge: { scopedPlan: { branchName: "mason/rollback" } },
    } as MasonRuntimeExecutionResult["plan"],
  };
}

describe("Divergence fix 2 — close_pull_request rollback repair (audit D-4)", () => {
  it("registers close_pull_request as a GitHub write capability", () => {
    const github = getConnector("github");
    const capability = github?.capabilities.find((c) => c.id === "close_pull_request");
    expect(capability).toBeDefined();
    expect(capability?.mode).toBe("write");
  });

  it("closes the PR through the GitHub API (PATCH pulls/{n} with state=closed)", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return new Response(
          JSON.stringify({ number: 42, state: "closed", html_url: "https://github.com/AIOS-HQ/aios-platform/pull/42" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const result = await runGithubWrite("founder-1", "close_pull_request", {
      repo: "AIOS-HQ/aios-platform",
      pr_number: 42,
    });

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ number: 42, state: "closed", closed: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.github.com/repos/AIOS-HQ/aios-platform/pulls/42");
    expect(calls[0].method).toBe("PATCH");
    expect(calls[0].body).toEqual({ state: "closed" });
  });

  it("rejects a close request without a valid PR number", async () => {
    const result = await runGithubWrite("founder-1", "close_pull_request", {
      repo: "AIOS-HQ/aios-platform",
    });
    expect(result).toEqual({ ok: false, error: "pr_number_required" });
  });

  it("a failed run's rollback closes its PR through the real connector runtime and records success", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), method: init?.method ?? "GET" });
        return new Response(
          JSON.stringify({ number: 42, state: "closed", html_url: "https://github.com/AIOS-HQ/aios-platform/pull/42" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const runtime = failedRuntimeWithPr();
    const plan = createMasonRollbackPlan({
      request: {
        executionId: "exec-divergence-rollback",
        repository: "AIOS-HQ/aios-platform",
        branch: "mason/rollback",
        trigger: "validation_failure",
      },
      runtime,
    });
    expect(plan.operations.some((op) => op.kind === "close_pull_request")).toBe(true);

    // The REAL production adapters: rollback → adapter → connector
    // runtime (registry + policy) → github-write → GitHub API. Before
    // this fix the runtime answered unknown_capability and the step
    // recorded "failed".
    const adapters = createMasonProductionAdapters(productionInput());
    const result = await executeMasonRollbackPlan(plan, {
      runtime,
      adapters,
      operationScopeId: "AIOS-HQ/aios-platform:mason/rollback",
    });

    const closeStep = result.steps.find((s) => s.operation.kind === "close_pull_request");
    expect(closeStep?.status).toBe("completed");
    expect(result.outcome).toBe("recovered");
    expect(calls).toEqual([
      { url: "https://api.github.com/repos/AIOS-HQ/aios-platform/pulls/42", method: "PATCH" },
    ]);
  });
});

describe("Divergence fix 3 — kill switch fail-closed on a missing row (audit D-2)", () => {
  it("resolves NOT allowed when the agent_autonomy_global row is missing", async () => {
    h.gateRow = { data: null, error: null };
    const gate = await assertMasonExecutionAllowed("founder-1");
    expect(gate).toEqual({
      allowed: false,
      decision: "kill_switch",
      reason: "workforce_kill_switch_state_unavailable",
      cause: "state_unavailable",
    });
  });

  it("still allows when a present row shows both switches off", async () => {
    h.gateRow = { data: { kill_switch: false, lockdown: false }, error: null };
    expect(await assertMasonExecutionAllowed("founder-1")).toEqual({ allowed: true });
  });

  it("still refuses when a present row has the kill switch engaged", async () => {
    h.gateRow = { data: { kill_switch: true, lockdown: false }, error: null };
    const gate = await assertMasonExecutionAllowed("founder-1");
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) expect(gate.reason).toBe("workforce_kill_switch_engaged");
  });
});

describe("Divergence fix 4 — digest route founder gate (audit D-8)", () => {
  it("returns 401 when unauthenticated", async () => {
    h.currentUser = null;
    const res = await digestGET(new Request("http://localhost/api/autonomy/digest"));
    expect(res.status).toBe(401);
    expect(h.digestCalls).toBe(0);
  });

  it("returns 403 for an authenticated non-founder and never assembles the digest", async () => {
    h.currentUser = { id: "user-2", email: "someone@example.com" };
    h.isAdmin = false;
    const res = await digestGET(new Request("http://localhost/api/autonomy/digest"));
    expect(res.status).toBe(403);
    expect(h.digestCalls).toBe(0);
  });

  it("returns 200 for a founder", async () => {
    h.currentUser = { id: "founder-1", email: "founder@example.com" };
    h.isAdmin = true;
    const res = await digestGET(new Request("http://localhost/api/autonomy/digest"));
    expect(res.status).toBe(200);
    expect(h.digestCalls).toBe(1);
  });
});
