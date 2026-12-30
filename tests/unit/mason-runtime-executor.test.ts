import { describe, expect, it, vi } from "vitest";
import {
  executeMasonRuntimePlan,
  type MasonRuntimeExecutorAdapters,
} from "@/lib/harmony/code/mason-runtime-executor";

function adapters(): MasonRuntimeExecutorAdapters {
  return {
    github: {
      createBranch: vi.fn(async () => ({ branch: "mason/fix-runtime" })),
      commitFile: vi.fn(async () => ({ commitSha: "commit-123" })),
      openPullRequest: vi.fn(async () => ({ url: "https://github.com/AIOS-HQ/aios-platform/pull/999" })),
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
  };
}

const baseInput = {
  objective: "Fix the AIOS GitHub integration bug and open a PR",
  repository: "AIOS-HQ/aios-platform",
  founderApproved: true,
  requesterRole: "founder" as const,
  requestedOutcome: "open_pull_request" as const,
  branchName: "mason/fix-runtime",
  fileChanges: [
    {
      path: "src/lib/example.ts",
      content: "export const example = true;\n",
      message: "Mason scoped runtime update",
    },
  ],
};

const executionIdentity = {
  executionId: "mason:founder-1:co-1:aios:runtime",
  correlationId: "correlation-1",
  causationId: null,
  userId: "founder-1",
  companyId: "co-1",
  actorId: "founder-1",
  source: "founder_session" as const,
};

describe("Mason runtime executor", () => {
  const ledgerWriter = vi.fn(async () => null);

  it("executes approved GitHub, validation, Vercel, and Harmony operations in order", async () => {
    const runtimeAdapters = adapters();
    // Intent-driven behavior: the PR + Vercel preview operations exist only when
    // the caller explicitly requests a pull request (openPullRequest: true).
    const result = await executeMasonRuntimePlan(
      { ...baseInput, openPullRequest: true },
      runtimeAdapters,
      { ledgerWriter, executionIdentity },
    );

    expect(result.status).toBe("completed");
    expect(result.results.map((item) => item.operation.kind)).toEqual([
      "github_create_branch",
      "github_commit_file",
      "validation_request",
      "github_open_pull_request",
      "vercel_check_preview",
      "harmony_report_outcome",
      "activity_record",
    ]);
    // baseInput names no base branch: the adapter receives base: undefined
    // and the GitHub write client resolves the repo's real default branch
    // at execution time (Base + CI gate fix round — previously the plan
    // manufactured a hardcoded "main" here).
    expect(runtimeAdapters.github.createBranch).toHaveBeenCalledWith(
      expect.objectContaining({
        repository: "AIOS-HQ/aios-platform",
        branch: "mason/fix-runtime",
      }),
    );
    expect(vi.mocked(runtimeAdapters.github.createBranch).mock.calls[0]?.[0].base).toBeUndefined();
    expect(runtimeAdapters.github.commitFile).toHaveBeenCalledWith({
      repository: "AIOS-HQ/aios-platform",
      branch: "mason/fix-runtime",
      path: "src/lib/example.ts",
      content: "export const example = true;\n",
      message: "Mason scoped runtime update",
    });
    expect(runtimeAdapters.harmony.requestValidation).toHaveBeenCalledWith({
      repository: "AIOS-HQ/aios-platform",
      branch: "mason/fix-runtime",
      commands: ["npm run lint", "npm run typecheck", "npm test", "npm run i18n:check", "npm run build"],
      executionId: executionIdentity.executionId,
      correlationId: executionIdentity.correlationId,
    });
    expect(result.pullRequestUrl).toBe("https://github.com/AIOS-HQ/aios-platform/pull/999");
    expect(result.previewUrl).toBe("https://preview.example.vercel.app");
  });

  it("blocks runtime execution until Founder approval exists", async () => {
    const runtimeAdapters = adapters();
    const result = await executeMasonRuntimePlan(
      { ...baseInput, founderApproved: false },
      runtimeAdapters,
      { ledgerWriter, executionIdentity },
    );

    expect(result.status).toBe("blocked");
    expect(result.results).toEqual([]);
    expect(runtimeAdapters.github.createBranch).not.toHaveBeenCalled();
    expect(result.summary).toContain("Founder approval");
  });

  it("blocks subscriber runtime execution", async () => {
    const runtimeAdapters = adapters();
    const result = await executeMasonRuntimePlan(
      { ...baseInput, requesterRole: "subscriber" },
      runtimeAdapters,
      { ledgerWriter, executionIdentity },
    );

    expect(result.status).toBe("blocked");
    expect(result.results).toEqual([]);
    expect(runtimeAdapters.github.createBranch).not.toHaveBeenCalled();
  });

  it("stops execution when a connector adapter fails", async () => {
    const runtimeAdapters = adapters();
    vi.mocked(runtimeAdapters.github.commitFile).mockRejectedValueOnce(new Error("GitHub file write failed"));

    const result = await executeMasonRuntimePlan(baseInput, runtimeAdapters, { ledgerWriter, executionIdentity });

    expect(result.status).toBe("failed");
    expect(result.results.map((item) => item.operation.kind)).toEqual(["github_create_branch", "github_commit_file"]);
    expect(result.results[1].error).toBe("GitHub file write failed");
    expect(runtimeAdapters.github.openPullRequest).not.toHaveBeenCalled();
  });

  it("never exposes merge execution through the runtime plan", async () => {
    const result = await executeMasonRuntimePlan(baseInput, adapters(), { ledgerWriter, executionIdentity });

    expect(result.results.map((item) => item.operation.capabilityId)).not.toContain("merge_pull_request");
    expect(result.plan.bridge.mergePolicy.mergeAllowedNow).toBe(false);
  });
});
