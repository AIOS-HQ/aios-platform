import { readFileSync } from "fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  runMasonClosedLoopExecution,
  type MasonCiResult,
  type MasonClosedLoopAdapters,
  type MasonClosedLoopConfig,
  type MasonClosedLoopInput,
} from "@/lib/workforce/mason-closed-loop";
import {
  createMasonSelfRepair,
  type MasonRepairAttemptRecord,
  type MasonSelfRepairDeps,
} from "@/lib/workforce/mason-self-repair";
import { parseGithubWorkflowRunId } from "@/lib/workforce/mason-ci-watch";

/**
 * Round 17 — self-repair, dormant.
 *
 * The four stub adapters (`self_repair_not_implemented`) are now the
 * real machinery in mason-self-repair.ts: diagnosis from bound CI
 * evidence, classification (no-progress / environment / pre-existing /
 * flaky / own defect), authorship-driven correction commits on the same
 * branch, protected-path refusal, and the no-progress rule. These tests
 * compose the REAL closed loop with the REAL factory adapters at the
 * loop's seams — only the outside world (GitHub reads/writes,
 * authorship, the ledger sink) is doubled.
 *
 * Dormancy is pinned twice: at the loop seam (budget 0 escalates before
 * any repair adapter is invoked, byte-for-byte the pre-round behavior)
 * and at the production composition (mason-action still passes 0/0 and
 * no longer contains the stub text).
 */

const TARGET = {
  repository: "AIOS-HQ/aios-platform",
  branch: "mason/fix",
  baseBranch: "beta-integration",
  prNumber: 77,
  headSha: "sha-head-1",
};

function baseInput(): MasonClosedLoopInput {
  return {
    executionId: "exec-r17",
    correlationId: "corr-r17",
    companyId: "co-1",
    actorId: "founder-1",
    objective: "Fix the failing gate and open a PR",
    repository: TARGET.repository,
    branch: TARGET.branch,
    pullRequest: TARGET.prNumber,
  };
}

function baseRuns(conclusion: string) {
  return {
    runs: [
      {
        id: 11,
        name: "validate",
        status: "completed",
        conclusion,
        head_sha: "base-sha",
        updated_at: "2026-12-30T00:00:00.000Z",
      },
    ],
  };
}

function makeWorld(overrides: Partial<MasonSelfRepairDeps> = {}) {
  const records: MasonRepairAttemptRecord[] = [];
  const commits: Array<{ branch: string; path: string; message: string }> = [];
  const reruns: string[] = [];
  const issues: Array<{ title: string; body: string }> = [];
  let headNow = "sha-head-1";
  let commitSeq = 0;

  const deps: MasonSelfRepairDeps = {
    resolveTarget: () => ({ ...TARGET }),
    objective: "Fix the failing gate and open a PR",
    readPrBuildResult: vi.fn(async () => ({ ok: true, data: { runs: [] } })),
    readBranchBuildResult: vi.fn(async () => ({ ok: true, data: baseRuns("success") })),
    authorCorrection: vi.fn(async () => [
      { path: "src/lib/example.ts", content: "export const fixed = true;\n", message: null },
    ]),
    commitFile: vi.fn(async (input: { branch: string; path: string; message: string }) => {
      commits.push({ branch: input.branch, path: input.path, message: input.message });
      commitSeq += 1;
      headNow = `sha-fix-${commitSeq}`;
      return { ok: true, commitSha: headNow };
    }),
    rerunFailedJobs: vi.fn(async ({ runId }: { runId: string }) => {
      reruns.push(runId);
      return { ok: true };
    }),
    fileIssue: vi.fn(async (input: { title: string; body: string }) => {
      issues.push(input);
      return { ok: true, number: 555 };
    }),
    readBranchHeadSha: vi.fn(async () => headNow),
    recordAttempt: vi.fn(async (record: MasonRepairAttemptRecord) => {
      records.push(record);
    }),
    ...overrides,
  };

  const repair = createMasonSelfRepair(deps);
  const spies = {
    planCorrection: vi.fn(repair.planCorrection),
    runCorrection: vi.fn(repair.runCorrection),
    decideRemediation: vi.fn(repair.decideRemediation),
    runRemediation: vi.fn(repair.runRemediation),
    hasRemediationChanges: vi.fn(repair.hasRemediationChanges),
  };

  return { deps, repair, spies, records, commits, reruns, issues, getHeadNow: () => headNow };
}

type World = ReturnType<typeof makeWorld>;

function makeLoopAdapters(
  world: World,
  overrides: Partial<MasonClosedLoopAdapters> = {},
): { adapters: MasonClosedLoopAdapters; ledger: Array<{ state: string; detail?: string }> } {
  const ledger: Array<{ state: string; detail?: string }> = [];
  const adapters: MasonClosedLoopAdapters = {
    retrieveContext: vi.fn(async () => ({ found: true, status: "found" })),
    createPlan: vi.fn(async () => ({ summary: "plan" })),
    runExecution: vi.fn(async () => ({ ok: true })),
    runValidation: vi.fn(async () => ({ ok: true })),
    planCorrection: world.spies.planCorrection,
    runCorrection: world.spies.runCorrection,
    createCommit: vi.fn(async () => ({ commitSha: "sha-head-1" })),
    pushBranch: vi.fn(async () => ({ branch: TARGET.branch })),
    createPullRequest: vi.fn(async () => ({ prNumber: TARGET.prNumber })),
    readCiStatus: vi.fn(async () => ({ status: "passed", requiredChecksPassed: true }) as MasonCiResult),
    decideRemediation: world.spies.decideRemediation,
    runRemediation: world.spies.runRemediation,
    hasRemediationChanges: world.spies.hasRemediationChanges,
    refreshPrHeadSha: vi.fn(async () => world.getHeadNow()),
    sleep: vi.fn(async () => undefined),
    evaluateMergeGate: vi.fn(async () => ({ ready: true })),
    performMerge: vi.fn(async () => ({ mergedSha: "merge-sha", merged: true })),
    writeJulius: vi.fn(async () => undefined),
    appendLedger: vi.fn(async ({ state, detail }) => {
      ledger.push({ state, detail });
    }),
    buildFinalReport: vi.fn(
      async ({ terminalState, states, validationAttempts, ciAttempts, ciPassed, merged, unresolvedGate }) => ({
        terminalState,
        merged,
        ciPassed,
        unresolvedGate,
        validationAttempts,
        ciAttempts,
        states: states.map((s) => s.state),
      }),
    ),
    loadSnapshot: vi.fn(async () => null),
    saveSnapshot: vi.fn(async () => undefined),
    ...overrides,
  };
  return { adapters, ledger };
}

function ciFailed(
  failedChecks: MasonCiResult["failedChecks"],
  detail = "required_check_failed",
  headSha = "sha-head-1",
): MasonCiResult {
  return { status: "failed", requiredChecksPassed: false, detail, headSha, failedChecks };
}

function escalatedDetail(ledger: Array<{ state: string; detail?: string }>): string | undefined {
  return ledger.filter((entry) => entry.state === "escalated").at(-1)?.detail;
}

const DORMANT: MasonClosedLoopConfig = { maxValidationCorrectionAttempts: 0, maxCiRemediationAttempts: 0 };

describe("Round 17 dormancy — budget 0 escalates before any repair adapter runs", () => {
  it("validation failure with budget 0: no plan, no correction, no records", async () => {
    const world = makeWorld();
    const { adapters, ledger } = makeLoopAdapters(world, {
      runValidation: vi.fn(async () => {
        const result = { ok: false, detail: "lint_error: src/lib/example.ts" };
        world.repair.noteValidationOutcome(result);
        return result;
      }),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, DORMANT);

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toBe("validation_retries_exhausted");
    expect(world.spies.planCorrection).not.toHaveBeenCalled();
    expect(world.spies.runCorrection).not.toHaveBeenCalled();
    expect(world.deps.authorCorrection).not.toHaveBeenCalled();
    expect(world.deps.commitFile).not.toHaveBeenCalled();
    expect(world.records).toEqual([]);
  });

  it("CI failure with budget 0: no decision, no remediation, no records", async () => {
    const world = makeWorld();
    const { adapters, ledger } = makeLoopAdapters(world, {
      readCiStatus: vi.fn(async () => ciFailed([{ name: "validate", conclusion: "failure", workflowRunId: "4242" }])),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, DORMANT);

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toBe("ci_retries_exhausted");
    expect(world.spies.decideRemediation).not.toHaveBeenCalled();
    expect(world.spies.runRemediation).not.toHaveBeenCalled();
    expect(world.deps.authorCorrection).not.toHaveBeenCalled();
    expect(world.deps.commitFile).not.toHaveBeenCalled();
    expect(world.records).toEqual([]);
  });

  it("production composition: budgets pinned at the shipped values in mason-action, stubs gone", () => {
    const masonAction = readFileSync("src/lib/workforce/mason-action.ts", "utf8");
    // Round 18 made the budgets live at the Founder's locked numbers
    // (Decision 2: 3 validation + 3 CI). This pin now guards the exact
    // shipped values, whatever a future round sets them to.
    expect(masonAction).toContain("{ maxValidationCorrectionAttempts: 3, maxCiRemediationAttempts: 3 }");
    expect(masonAction).not.toContain("self_repair_not_implemented");
    expect(masonAction).toContain("createMasonSelfRepair");
  });
});

describe("Round 17 CI remediation — capability under an injected budget", () => {
  it("own defect: one correction commit on the same branch, gate re-runs and passes", async () => {
    const world = makeWorld();
    const readCiStatus = vi
      .fn()
      .mockResolvedValueOnce(ciFailed([{ name: "validate", conclusion: "failure", workflowRunId: "4242" }]))
      .mockResolvedValue({ status: "passed", requiredChecksPassed: true, headSha: "sha-fix-1" } as MasonCiResult);
    const { adapters } = makeLoopAdapters(world, { readCiStatus });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 2,
    });

    expect(result.terminalState).toBe("merged");
    expect(result.report.ciAttempts).toBe(1);
    expect(result.report.states).toContain("remediation_running");
    expect(result.report.states).toContain("ci_passed");
    expect(world.commits).toEqual([
      { branch: "mason/fix", path: "src/lib/example.ts", message: expect.any(String) },
    ]);
    expect(world.records).toContainEqual(
      expect.objectContaining({
        kind: "ci",
        attempt: 1,
        classification: "own_defect",
        outcome: "committed",
        filesChanged: ["src/lib/example.ts"],
        commitSha: "sha-fix-1",
      }),
    );
  });

  it("no-progress: same fingerprint after a correction stops the loop, budget unspent", async () => {
    const world = makeWorld();
    const { adapters, ledger } = makeLoopAdapters(world, {
      // The evidence is bound to the CURRENT head: after the
      // correction lands, the same failure is reported on the new
      // head — same fingerprint, fresh evidence.
      readCiStatus: vi.fn(async () =>
        ciFailed(
          [{ name: "validate", conclusion: "failure", workflowRunId: "4242" }],
          "required_check_failed",
          world.getHeadNow(),
        ),
      ),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 3,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toMatch(/^no_progress:same_failure_after_correction:/);
    expect(world.deps.authorCorrection).toHaveBeenCalledTimes(1);
    expect(world.commits).toHaveLength(1);
    expect(world.records).toContainEqual(
      expect.objectContaining({ kind: "ci", classification: "no_progress", outcome: "declined" }),
    );
  });

  it("budget exhaustion: changing fingerprints burn exactly the budget, then escalate", async () => {
    const world = makeWorld();
    const failures: Array<MasonCiResult["failedChecks"]> = [
      [{ name: "validate", conclusion: "failure" }],
      [{ name: "lint", conclusion: "failure" }],
      [{ name: "build", conclusion: "failure" }],
    ];
    let readIndex = 0;
    const readCiStatus = vi.fn(async () => {
      const checks = failures[Math.min(readIndex, failures.length - 1)]!;
      readIndex += 1;
      return ciFailed(checks, "required_check_failed", world.getHeadNow());
    });
    const { adapters, ledger } = makeLoopAdapters(world, { readCiStatus });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 2,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toBe("ci_retries_exhausted");
    expect(world.deps.authorCorrection).toHaveBeenCalledTimes(2);
    expect(world.commits).toHaveLength(2);
    expect(result.report.ciAttempts).toBe(2);
  });

  it("pre-existing: same checks fail on the base branch — no repair, issue filed, escalate", async () => {
    const world = makeWorld({
      readBranchBuildResult: vi.fn(async () => ({ ok: true, data: baseRuns("failure") })),
    });
    const { adapters, ledger } = makeLoopAdapters(world, {
      readCiStatus: vi.fn(async () =>
        ciFailed([{ name: "validate", conclusion: "failure", workflowRunId: "4242" }]),
      ),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 2,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toBe("pre_existing_on_base:validate");
    expect(world.deps.authorCorrection).not.toHaveBeenCalled();
    expect(world.deps.commitFile).not.toHaveBeenCalled();
    expect(world.issues).toHaveLength(1);
    expect(world.issues[0]?.title).toContain("Pre-existing CI failure");
    expect(world.records).toContainEqual(
      expect.objectContaining({ kind: "ci", classification: "pre_existing", outcome: "declined" }),
    );
  });

  it("flaky: timed_out failure triggers the one re-run of the failed jobs, then passes", async () => {
    const world = makeWorld();
    const readCiStatus = vi
      .fn()
      .mockResolvedValueOnce(ciFailed([{ name: "validate", conclusion: "timed_out", workflowRunId: "4242" }]))
      .mockResolvedValue({ status: "passed", requiredChecksPassed: true, headSha: "sha-head-1" } as MasonCiResult);
    const { adapters } = makeLoopAdapters(world, { readCiStatus });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 2,
    });

    expect(result.terminalState).toBe("merged");
    expect(world.reruns).toEqual(["4242"]);
    expect(world.deps.commitFile).not.toHaveBeenCalled();
    expect(world.records).toContainEqual(
      expect.objectContaining({ kind: "ci", classification: "flaky", outcome: "rerun_triggered" }),
    );
  });

  it("flaky twice: the re-run is consumed once; the same failure is then treated as a real defect", async () => {
    const world = makeWorld();
    const flaky = ciFailed([{ name: "validate", conclusion: "timed_out", workflowRunId: "4242" }]);
    const readCiStatus = vi
      .fn()
      .mockResolvedValueOnce(flaky)
      .mockResolvedValueOnce(flaky)
      .mockResolvedValue({ status: "passed", requiredChecksPassed: true, headSha: "sha-fix-1" } as MasonCiResult);
    const { adapters } = makeLoopAdapters(world, { readCiStatus });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 3,
    });

    expect(result.terminalState).toBe("merged");
    expect(world.reruns).toEqual(["4242"]);
    expect(world.commits).toHaveLength(1);
    expect(world.records).toContainEqual(
      expect.objectContaining({ kind: "ci", classification: "own_defect", outcome: "committed" }),
    );
  });

  it("protected path: a correction diff into billing is refused and never committed", async () => {
    const world = makeWorld({
      authorCorrection: vi.fn(async () => [
        { path: "src/lib/billing/charge.ts", content: "export const x = 1;\n", message: null },
      ]),
    });
    const { adapters, ledger } = makeLoopAdapters(world, {
      readCiStatus: vi.fn(async () =>
        ciFailed([{ name: "validate", conclusion: "failure", workflowRunId: "4242" }]),
      ),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 2,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toMatch(/^protected_path_approval_required:/);
    expect(world.deps.commitFile).not.toHaveBeenCalled();
    expect(world.records).toContainEqual(
      expect.objectContaining({ kind: "ci", classification: "protected_path", outcome: "declined" }),
    );
  });

  it("no real changes: a committed correction that does not move the head escalates at the changes gate", async () => {
    const world = makeWorld({
      // The commit reports success but the branch head never moves —
      // the gate's evidence cannot change, so the loop must not cycle.
      readBranchHeadSha: vi.fn(async () => "sha-head-1"),
    });
    const { adapters, ledger } = makeLoopAdapters(world, {
      readCiStatus: vi.fn(async () =>
        ciFailed([{ name: "validate", conclusion: "failure", workflowRunId: "4242" }]),
      ),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 2,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toBe("remediation_no_real_changes");
  });

  it("environment: a CI failure with no failing-check evidence stops with the exact detail", async () => {
    const world = makeWorld();
    const { adapters, ledger } = makeLoopAdapters(world, {
      readCiStatus: vi.fn(async () =>
        ciFailed([], "ci_evidence_fetch_failed"),
      ),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 2,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toBe("evidence_unavailable:ci_evidence_fetch_failed");
    expect(world.deps.authorCorrection).not.toHaveBeenCalled();
    expect(world.deps.commitFile).not.toHaveBeenCalled();
  });
});

describe("Round 17 validation correction — capability under an injected budget", () => {
  function validationSequence(world: World, results: Array<{ ok: boolean; detail?: string }>) {
    let index = 0;
    return vi.fn(async () => {
      const result = results[Math.min(index, results.length - 1)]!;
      index += 1;
      world.repair.noteValidationOutcome(result);
      return result;
    });
  }

  it("own defect: correction commits, validation re-runs and passes", async () => {
    const world = makeWorld();
    const { adapters } = makeLoopAdapters(world, {
      runValidation: validationSequence(world, [
        { ok: false, detail: "lint_error: src/lib/example.ts" },
        { ok: true, detail: "clean" },
      ]),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 2,
      maxCiRemediationAttempts: 0,
    });

    expect(result.terminalState).toBe("merged");
    expect(result.report.validationAttempts).toBe(1);
    expect(result.report.states).toContain("correction_running");
    expect(result.report.states).toContain("validation_passed");
    expect(world.commits).toEqual([
      { branch: "mason/fix", path: "src/lib/example.ts", message: expect.any(String) },
    ]);
    expect(world.records).toContainEqual(
      expect.objectContaining({ kind: "validation", classification: "own_defect", outcome: "committed" }),
    );
  });

  it("no-progress: the same validation failure after a correction stops the loop", async () => {
    const world = makeWorld();
    const { adapters, ledger } = makeLoopAdapters(world, {
      runValidation: validationSequence(world, [{ ok: false, detail: "lint_error: src/lib/example.ts" }]),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 3,
      maxCiRemediationAttempts: 0,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toMatch(/^no_progress:same_validation_failure_after_correction:/);
    expect(world.deps.authorCorrection).toHaveBeenCalledTimes(1);
    expect(result.report.validationAttempts).toBe(2);
  });

  it("external evidence: this composition's deferral detail is classified environment and declined", async () => {
    const world = makeWorld();
    const { adapters, ledger } = makeLoopAdapters(world, {
      runValidation: validationSequence(world, [
        { ok: false, detail: "validation_requires_external_ci_evidence" },
      ]),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 2,
      maxCiRemediationAttempts: 0,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toBe(
      "validation_not_locally_correctable:validation_requires_external_ci_evidence",
    );
    expect(world.deps.commitFile).not.toHaveBeenCalled();
    expect(world.records).toContainEqual(
      expect.objectContaining({ kind: "validation", classification: "environment", outcome: "declined" }),
    );
  });
});

describe("Round 17 kill-switch regression — the Round 16 checkpoint fires before any repair", () => {
  it("remediation checkpoint engaged: decision and repair never run", async () => {
    const world = makeWorld();
    const { adapters, ledger } = makeLoopAdapters(world, {
      readCiStatus: vi.fn(async () =>
        ciFailed([{ name: "validate", conclusion: "failure", workflowRunId: "4242" }]),
      ),
      checkExecutionAllowed: vi.fn(async ({ checkpoint }) =>
        checkpoint === "remediation_attempt"
          ? { allowed: false, reason: "workforce_kill_switch_engaged" }
          : { allowed: true },
      ),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 0,
      maxCiRemediationAttempts: 2,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toBe("workforce_kill_switch_engaged");
    expect(world.spies.decideRemediation).not.toHaveBeenCalled();
    expect(world.deps.authorCorrection).not.toHaveBeenCalled();
    expect(world.deps.commitFile).not.toHaveBeenCalled();
  });

  it("correction checkpoint engaged: planning and repair never run", async () => {
    const world = makeWorld();
    const { adapters, ledger } = makeLoopAdapters(world, {
      runValidation: vi.fn(async () => {
        const failure = { ok: false, detail: "lint_error: src/lib/example.ts" };
        world.repair.noteValidationOutcome(failure);
        return failure;
      }),
      checkExecutionAllowed: vi.fn(async ({ checkpoint }) =>
        checkpoint === "correction_attempt"
          ? { allowed: false, reason: "workforce_kill_switch_engaged" }
          : { allowed: true },
      ),
    });

    const result = await runMasonClosedLoopExecution(baseInput(), adapters, {
      maxValidationCorrectionAttempts: 2,
      maxCiRemediationAttempts: 0,
    });

    expect(result.terminalState).toBe("escalated");
    expect(escalatedDetail(ledger)).toBe("workforce_kill_switch_engaged");
    expect(world.spies.planCorrection).not.toHaveBeenCalled();
    expect(world.deps.commitFile).not.toHaveBeenCalled();
  });
});

describe("Round 17 evidence plumbing — run ids and the branch-head read", () => {
  it("parses the workflow run id out of a check run details URL", () => {
    expect(
      parseGithubWorkflowRunId("https://github.com/AIOS-HQ/aios-platform/actions/runs/52672063176/job/163005467287"),
    ).toBe("52672063176");
    expect(parseGithubWorkflowRunId("https://github.com/AIOS-HQ/aios-platform/pull/77")).toBeNull();
    expect(parseGithubWorkflowRunId(null)).toBeNull();
    expect(parseGithubWorkflowRunId(undefined)).toBeNull();
  });
});

vi.mock("@/lib/integrations/token-refresh", () => ({
  getValidAccessToken: vi.fn(async () => "github-test-token"),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Round 17 GitHub clients — branch evidence read and the re-run write", () => {
  it("review_branch_build_result reads the named branch head's check runs, details_url included", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/branches/beta-integration")) {
        return jsonResponse({ commit: { sha: "base-sha" } });
      }
      if (url.includes("/commits/base-sha/check-runs")) {
        return jsonResponse({
          total_count: 1,
          check_runs: [
            {
              id: 9001,
              name: "validate",
              status: "completed",
              conclusion: "failure",
              head_sha: "base-sha",
              started_at: "2026-12-30T00:00:00.000Z",
              completed_at: "2026-12-30T00:02:00.000Z",
              details_url:
                "https://github.com/AIOS-HQ/aios-platform/actions/runs/52672063176/job/163005467287",
            },
          ],
        });
      }
      throw new Error(`unexpected:${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { runGithubRead } = await import("@/lib/integrations/clients/github");
    const result = await runGithubRead("founder-1", "review_branch_build_result", {
      repo: "AIOS-HQ/aios-platform",
      branch: "beta-integration",
    });

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ branch: "beta-integration", head_sha: "base-sha" });
    const runs = (result.data as { runs: Array<Record<string, unknown>> }).runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: 9001,
      name: "validate",
      conclusion: "failure",
      details_url:
        "https://github.com/AIOS-HQ/aios-platform/actions/runs/52672063176/job/163005467287",
    });
  });

  it("review_branch_build_result resolves the repository default branch when none is named", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/repos/AIOS-HQ/aios-platform")) {
        return jsonResponse({ default_branch: "main" });
      }
      if (url.includes("/branches/main")) {
        return jsonResponse({ commit: { sha: "main-sha" } });
      }
      if (url.includes("/commits/main-sha/check-runs")) {
        return jsonResponse({ total_count: 0, check_runs: [] });
      }
      throw new Error(`unexpected:${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { runGithubRead } = await import("@/lib/integrations/clients/github");
    const result = await runGithubRead("founder-1", "review_branch_build_result", {
      repo: "AIOS-HQ/aios-platform",
    });

    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ branch: "main", head_sha: "main-sha", runs: [] });
  });

  it("rerun_failed_jobs posts to the run's rerun-failed-jobs endpoint and validates the run id", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method });
      return jsonResponse({}, 201);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { runGithubWrite } = await import("@/lib/integrations/clients/github-write");
    const ok = await runGithubWrite("founder-1", "rerun_failed_jobs", {
      repo: "AIOS-HQ/aios-platform",
      run_id: "52672063176",
    });
    expect(ok).toEqual({ ok: true, data: { run_id: "52672063176", rerun: true } });
    expect(calls).toEqual([
      {
        url: "https://api.github.com/repos/AIOS-HQ/aios-platform/actions/runs/52672063176/rerun-failed-jobs",
        method: "POST",
      },
    ]);

    const bad = await runGithubWrite("founder-1", "rerun_failed_jobs", {
      repo: "AIOS-HQ/aios-platform",
      run_id: "not-a-run",
    });
    expect(bad).toEqual({ ok: false, error: "run_id_required" });
    expect(calls).toHaveLength(1);
  });
});
