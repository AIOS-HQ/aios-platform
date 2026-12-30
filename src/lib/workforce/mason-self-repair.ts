import "server-only";

import { createHash } from "crypto";

import type { MasonLiveFileChange } from "@/lib/harmony/code/mason-live-execution";
import { classifyMasonProtectedPaths } from "@/lib/harmony/code/mason-protected-paths";
import {
  normalizeCiObservedChecksFromGithubRuns,
  parseGithubWorkflowRunId,
  type CiObservedCheck,
} from "@/lib/workforce/mason-ci-watch";
import type {
  MasonCiResult,
  MasonClosedLoopInput,
} from "@/lib/workforce/mason-closed-loop";

/**
 * Mason self-repair — Round 17 (dormant).
 *
 * Until this round the closed loop's four correction/remediation adapters
 * in mason-action.ts were stubs returning `self_repair_not_implemented`,
 * so a validation or CI failure could only escalate. This module is the
 * real machinery the design (§1.3 of the full-autonomy design) specifies:
 *
 *  1. Diagnose from bound evidence — the failing checks on the PR's real
 *     head SHA, read through the GitHub read client.
 *  2. Classify before touching anything:
 *     - no-progress: a previous correction targeted this exact failure
 *       fingerprint and the evidence is unchanged → stop immediately;
 *     - environment/evidence: no usable failing evidence → stop and
 *       report the exact error, never guess;
 *     - pre-existing: the same checks fail on the base branch head →
 *       not this run's to fix; stop, report, file an issue;
 *     - flaky/infrastructure: every failing conclusion is a
 *       non-deterministic one (timed_out / cancelled / startup_failure)
 *       → re-run the failed jobs ONCE; if the same fingerprint fails
 *       again afterwards it is treated as a real failure;
 *     - own defect: everything else — the failure is attributable to
 *       this run's diff → author a correction.
 *  3. Author the correction through the authorship pipeline with the
 *     failure evidence in context, and land it as new commits on the
 *     SAME branch — never a new PR, never a force-push. A correction
 *     whose diff touches a protected path (auth, billing, payments,
 *     migrations, workflows, infra, env, approvals/autonomy, policies)
 *     is refused: it stops for Founder approval, even mid-run.
 *  4. The gate re-runs on the new head; the loop's own budget and
 *     kill-switch checkpoints govern how often this may happen.
 *
 * DORMANCY INVARIANT: this module changes no budget. The production
 * composition (mason-action) still passes correction budgets of 0, so
 * the closed loop escalates before any adapter here is invoked —
 * production behavior is byte-for-byte what it was with the stubs. The
 * adapters are exercised by tests that inject a raised budget locally.
 *
 * Every decision and attempt is reported through the injected
 * `recordAttempt` dep (the ledger in production), carrying the attempt
 * number, the classification, the files changed and the outcome — an
 * attempt that is not recorded did not happen, and a recording failure
 * never aborts the run (the same log-and-continue rule the ledger
 * itself follows).
 */

export type MasonRepairClassification =
  | "own_defect"
  | "pre_existing"
  | "flaky"
  | "environment"
  | "no_progress"
  | "protected_path";

export type MasonRepairAttemptOutcome =
  | "decided"
  | "committed"
  | "rerun_triggered"
  | "declined"
  | "no_changes"
  | "failed";

export type MasonRepairAttemptRecord = {
  kind: "validation" | "ci";
  attempt: number;
  classification: MasonRepairClassification;
  detail: string;
  failingChecks: string[];
  filesChanged: string[];
  commitSha: string | null;
  outcome: MasonRepairAttemptOutcome;
};

export type MasonSelfRepairTarget = {
  repository: string;
  branch: string | null;
  baseBranch: string | null;
  prNumber: number | null;
  headSha: string | null;
};

export type MasonSelfRepairDeps = {
  /** The run's current repair target; null until execution produced one. */
  resolveTarget: () => MasonSelfRepairTarget | null;
  /** The original engineering objective, given to authorship as context. */
  objective: string;
  /** Raw GitHub read of the PR's check runs (review_build_result). */
  readPrBuildResult: (
    target: MasonSelfRepairTarget,
  ) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>;
  /** Raw GitHub read of a branch head's check runs (review_branch_build_result). */
  readBranchBuildResult: (
    target: MasonSelfRepairTarget,
    branch: string | null,
  ) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>;
  /** Authorship with the failure evidence in context; null/[] = nothing authored. */
  authorCorrection: (input: {
    objective: string;
    failureSummary: string;
    attempt: number;
  }) => Promise<MasonLiveFileChange[] | null>;
  /** Commit one complete file content onto the target branch. */
  commitFile: (input: {
    branch: string;
    path: string;
    content: string;
    message: string;
  }) => Promise<{ ok: boolean; commitSha?: string | null; error?: string }>;
  /** Re-run a workflow run's failed jobs (the flaky path's one re-run). */
  rerunFailedJobs: (input: { runId: string }) => Promise<{ ok: boolean; error?: string }>;
  /** File the pre-existing-failure issue (bookkeeping; best effort). */
  fileIssue: (input: {
    title: string;
    body: string;
  }) => Promise<{ ok: boolean; number?: number | null; error?: string }>;
  /** The target branch's current head SHA, read fresh. */
  readBranchHeadSha: (target: MasonSelfRepairTarget) => Promise<string | null>;
  /** Ledger/audit sink for decisions and attempts; must not throw fatally. */
  recordAttempt: (record: MasonRepairAttemptRecord) => Promise<void>;
};

type FailingCheck = {
  name: string;
  conclusion: string | null;
  workflowRunId: string | null;
};

type PendingCiDecision = {
  attempt: number;
  mode: "correct" | "rerun";
  classification: MasonRepairClassification;
  fingerprint: string;
  failingChecks: FailingCheck[];
  headBefore: string | null;
};

type PendingValidationPlan = {
  attempt: number;
  fingerprint: string;
  classification: MasonRepairClassification;
};

const FLAKY_CONCLUSIONS: ReadonlySet<string> = new Set([
  "timed_out",
  "cancelled",
  "startup_failure",
]);

function shortFingerprint(fingerprint: string): string {
  return createHash("sha256").update(fingerprint).digest("hex").slice(0, 12);
}

function ciFingerprint(failing: readonly FailingCheck[], fallbackDetail?: string | null): string {
  if (failing.length) {
    return failing
      .map((check) => `${check.name}:${check.conclusion ?? "null"}`)
      .sort()
      .join("|");
  }
  return fallbackDetail ?? "ci_failed";
}

function failingFromObserved(observed: readonly CiObservedCheck[]): FailingCheck[] {
  return observed
    .filter((check) => check.status === "completed" && check.conclusion !== "success")
    .map((check) => ({
      name: check.name,
      conclusion: check.conclusion,
      workflowRunId: parseGithubWorkflowRunId(check.detailsUrl),
    }));
}

export type MasonSelfRepair = {
  planCorrection: (
    input: MasonClosedLoopInput & { attempt: number },
  ) => Promise<{ detail?: string; proceed?: boolean }>;
  runCorrection: (
    input: MasonClosedLoopInput & { attempt: number },
  ) => Promise<{ ok: boolean; detail?: string }>;
  decideRemediation: (
    input: MasonClosedLoopInput & { attempt: number; ci: MasonCiResult },
  ) => Promise<{ run: boolean; detail?: string }>;
  runRemediation: (
    input: MasonClosedLoopInput & { attempt: number },
  ) => Promise<{ ok: boolean; detail?: string }>;
  hasRemediationChanges: (
    input: MasonClosedLoopInput & { attempt: number },
  ) => Promise<boolean>;
  /**
   * Composition glue: the composition's runValidation adapter reports
   * each validation outcome here so planCorrection can diagnose the
   * failure it is asked to correct (the loop's planCorrection input
   * carries no validation result of its own).
   */
  noteValidationOutcome: (result: { ok: boolean; detail?: string }) => void;
};

export function createMasonSelfRepair(deps: MasonSelfRepairDeps): MasonSelfRepair {
  // Per-execution repair state. A handler invocation serves one
  // execution, so this closure state never leaks across runs; an
  // approval-resumed run starts a fresh segment with fresh state (the
  // loop's snapshot restores the attempt counters from the ledger).
  let lastValidationFailureDetail: string | null = null;
  let lastValidationCorrectionFingerprint: string | null = null;
  let lastCiCorrectionFingerprint: string | null = null;
  let pendingValidation: PendingValidationPlan | null = null;
  let pendingCi: PendingCiDecision | null = null;
  let lastRemediation: {
    mode: "correct" | "rerun";
    headBefore: string | null;
    executed: boolean;
  } | null = null;
  const rerunFingerprints = new Set<string>();
  const preExistingIssueFiledFor = new Set<string>();

  const record = async (entry: MasonRepairAttemptRecord): Promise<void> => {
    try {
      await deps.recordAttempt(entry);
    } catch {
      // A failed audit write must never abort a governed run — the same
      // log-and-continue rule the ledger appends themselves follow.
    }
  };

  /**
   * The shared correction engine for both gates: author with the
   * failure evidence in context, refuse protected diffs, commit each
   * file onto the same branch. Returns the adapter-shaped result plus
   * what actually landed, for the caller's attempt record.
   */
  async function executeCorrection(input: {
    kind: "validation" | "ci";
    attempt: number;
    classification: MasonRepairClassification;
    fingerprint: string;
    failingChecks: string[];
    failureSummary: string;
  }): Promise<{
    ok: boolean;
    detail: string;
    filesChanged: string[];
    commitSha: string | null;
    outcome: MasonRepairAttemptOutcome;
    classification: MasonRepairClassification;
  }> {
    const target = deps.resolveTarget();
    if (!target?.branch) {
      return {
        ok: false,
        detail: "correction_target_unavailable",
        filesChanged: [],
        commitSha: null,
        outcome: "failed",
        classification: input.classification,
      };
    }

    const files = await deps.authorCorrection({
      objective: deps.objective,
      failureSummary: input.failureSummary,
      attempt: input.attempt,
    });
    if (!files?.length) {
      return {
        ok: false,
        detail: "correction_no_changes_authored",
        filesChanged: [],
        commitSha: null,
        outcome: "no_changes",
        classification: input.classification,
      };
    }

    // Protected-path check on the correction diff (§1.2/§1.3): a
    // correction that wanders into a protected path pauses for Founder
    // approval — it is never committed by self-repair, even mid-run.
    const protectedHits = classifyMasonProtectedPaths(files.map((file) => file.path));
    if (protectedHits.length) {
      const paths = protectedHits.map((hit) => hit.path);
      return {
        ok: false,
        detail: `protected_path_approval_required:${paths.join(",")}`,
        filesChanged: [],
        commitSha: null,
        outcome: "declined",
        classification: "protected_path",
      };
    }

    const committed: string[] = [];
    let lastSha: string | null = null;
    for (const file of files) {
      const result = await deps.commitFile({
        branch: target.branch,
        path: file.path,
        content: file.content,
        message:
          file.message ??
          `Mason self-repair (${input.kind} attempt ${input.attempt}): correct ${input.failingChecks.join(", ") || "gate failure"}`,
      });
      if (!result.ok) {
        return {
          ok: false,
          detail: `correction_commit_failed:${file.path}:${result.error ?? "unknown"}`,
          filesChanged: committed,
          commitSha: lastSha,
          outcome: "failed",
          classification: input.classification,
        };
      }
      committed.push(file.path);
      lastSha = result.commitSha ?? lastSha;
    }

    return {
      ok: true,
      detail: `correction_committed:${committed.join(",")}`,
      filesChanged: committed,
      commitSha: lastSha,
      outcome: "committed",
      classification: input.classification,
    };
  }

  return {
    noteValidationOutcome(result) {
      if (!result.ok) {
        lastValidationFailureDetail = result.detail ?? "validation_failed";
      }
    },

    async planCorrection({ attempt }) {
      const fingerprint = lastValidationFailureDetail ?? "validation_failed";

      // No-progress: the previous correction targeted this exact
      // failure and the gate's evidence is unchanged — stop instead of
      // burning the remaining budget on an identical retry.
      if (lastValidationCorrectionFingerprint && lastValidationCorrectionFingerprint === fingerprint) {
        const detail = `no_progress:same_validation_failure_after_correction:${shortFingerprint(fingerprint)}`;
        await record({
          kind: "validation",
          attempt,
          classification: "no_progress",
          detail,
          failingChecks: [fingerprint],
          filesChanged: [],
          commitSha: null,
          outcome: "declined",
        });
        return { detail, proceed: false };
      }

      // A failure that defers to external evidence (this composition's
      // validation IS the CI gate) or reports its evidence unavailable
      // has no local correction: classify it as environment and stop
      // with the exact reason rather than inventing a fix.
      if (/external|evidence|unavailable/i.test(fingerprint)) {
        const detail = `validation_not_locally_correctable:${fingerprint}`;
        await record({
          kind: "validation",
          attempt,
          classification: "environment",
          detail,
          failingChecks: [fingerprint],
          filesChanged: [],
          commitSha: null,
          outcome: "declined",
        });
        return { detail, proceed: false };
      }

      pendingValidation = { attempt, fingerprint, classification: "own_defect" };
      const detail = `own_defect_correction_plan:${fingerprint}`;
      await record({
        kind: "validation",
        attempt,
        classification: "own_defect",
        detail,
        failingChecks: [fingerprint],
        filesChanged: [],
        commitSha: null,
        outcome: "decided",
      });
      return { detail, proceed: true };
    },

    async runCorrection({ attempt }) {
      const pending =
        pendingValidation && pendingValidation.attempt === attempt
          ? pendingValidation
          : {
              attempt,
              fingerprint: lastValidationFailureDetail ?? "validation_failed",
              classification: "own_defect" as MasonRepairClassification,
            };
      const result = await executeCorrection({
        kind: "validation",
        attempt,
        classification: pending.classification,
        fingerprint: pending.fingerprint,
        failingChecks: [pending.fingerprint],
        failureSummary: `Validation failed: ${pending.fingerprint}`,
      });
      if (result.outcome === "committed" || result.filesChanged.length) {
        // The correction targeted this fingerprint; if the gate fails
        // with the same evidence next attempt, planCorrection stops
        // the loop under the no-progress rule.
        lastValidationCorrectionFingerprint = pending.fingerprint;
      }
      await record({
        kind: "validation",
        attempt,
        classification: result.classification,
        detail: result.detail,
        failingChecks: [pending.fingerprint],
        filesChanged: result.filesChanged,
        commitSha: result.commitSha,
        outcome: result.outcome,
      });
      return { ok: result.ok, detail: result.detail };
    },

    async decideRemediation({ attempt, ci }) {
      // ── Diagnose from bound evidence ──────────────────────────────
      // Prefer the failing checks the CI stage itself classified (they
      // are bound to the PR's head SHA by the watch); fall back to a
      // fresh read through the GitHub read client when the result
      // carries none.
      let failing: FailingCheck[] = (ci.failedChecks ?? []).map((check) => ({
        name: check.name,
        conclusion: check.conclusion,
        workflowRunId: check.workflowRunId ?? null,
      }));
      if (!failing.length) {
        const target = deps.resolveTarget();
        if (target?.prNumber) {
          const read = await deps.readPrBuildResult(target);
          if (read.ok) {
            const observed = normalizeCiObservedChecksFromGithubRuns(read.data, {
              repository: target.repository,
              prNumber: target.prNumber,
              branch: target.branch ?? "",
            });
            failing = failingFromObserved(observed);
          }
        }
      }
      const fingerprint = ciFingerprint(failing, ci.detail);
      const names = failing.map((check) => check.name);

      // ── No-progress ───────────────────────────────────────────────
      // A previous correction commit targeted this exact fingerprint
      // and the failing evidence is unchanged: the correction did not
      // change the failure, so stop now instead of retrying it.
      if (lastCiCorrectionFingerprint && lastCiCorrectionFingerprint === fingerprint) {
        const detail = `no_progress:same_failure_after_correction:${shortFingerprint(fingerprint)}`;
        await record({
          kind: "ci",
          attempt,
          classification: "no_progress",
          detail,
          failingChecks: names,
          filesChanged: [],
          commitSha: null,
          outcome: "declined",
        });
        return { run: false, detail };
      }

      // ── Environment / evidence ────────────────────────────────────
      // No usable failing evidence: never guess at a correction. Stop
      // and report the exact CI detail the gate produced.
      if (!failing.length) {
        const detail = `evidence_unavailable:${ci.detail ?? "ci_failed"}`;
        await record({
          kind: "ci",
          attempt,
          classification: "environment",
          detail,
          failingChecks: [],
          filesChanged: [],
          commitSha: null,
          outcome: "declined",
        });
        return { run: false, detail };
      }

      const target = deps.resolveTarget();

      // ── Pre-existing ──────────────────────────────────────────────
      // The same checks fail on the base branch head without this
      // run's change: not this run's to fix. Stop, report, and file
      // an issue so the failure becomes its own work order.
      if (target) {
        const baseRead = await deps.readBranchBuildResult(target, target.baseBranch);
        if (baseRead.ok) {
          const baseObserved = normalizeCiObservedChecksFromGithubRuns(baseRead.data, {
            repository: target.repository,
            prNumber: target.prNumber ?? 0,
            branch: target.baseBranch ?? "",
          });
          const baseFailingNames = new Set(failingFromObserved(baseObserved).map((check) => check.name));
          if (names.every((name) => baseFailingNames.has(name))) {
            const detail = `pre_existing_on_base:${names.join(",")}`;
            if (!preExistingIssueFiledFor.has(fingerprint)) {
              preExistingIssueFiledFor.add(fingerprint);
              const issue = await deps.fileIssue({
                title: `Pre-existing CI failure on ${target.baseBranch ?? "the base branch"}: ${names.join(", ")}`,
                body: [
                  `Mason classified a CI failure as pre-existing during a governed run and did not attempt to fix it inside that run.`,
                  ``,
                  `Repository: ${target.repository}`,
                  `Base branch: ${target.baseBranch ?? "(repository default)"}`,
                  `Failing checks on the base branch head: ${names.join(", ")}`,
                  target.prNumber ? `Observed while working on PR #${target.prNumber} (branch ${target.branch ?? "?"}).` : ``,
                  ``,
                  `Failure fingerprint: ${shortFingerprint(fingerprint)}`,
                ].join("\n"),
              }).catch(() => ({ ok: false }));
              void issue;
            }
            await record({
              kind: "ci",
              attempt,
              classification: "pre_existing",
              detail,
              failingChecks: names,
              filesChanged: [],
              commitSha: null,
              outcome: "declined",
            });
            return { run: false, detail };
          }
        }
        // A failed base read proves nothing either way; it never
        // blocks repair of the run's own failure. Diagnosis continues.
      }

      // ── Flaky / infrastructure ────────────────────────────────────
      // Every failing conclusion is non-deterministic and this
      // fingerprint has not consumed its one re-run yet.
      const allFlaky = failing.every((check) => FLAKY_CONCLUSIONS.has(check.conclusion ?? ""));
      if (allFlaky && !rerunFingerprints.has(fingerprint)) {
        const headBefore = target ? await deps.readBranchHeadSha(target) : null;
        pendingCi = {
          attempt,
          mode: "rerun",
          classification: "flaky",
          fingerprint,
          failingChecks: failing,
          headBefore,
        };
        const detail = `flaky_rerun:${names.join(",")}`;
        await record({
          kind: "ci",
          attempt,
          classification: "flaky",
          detail,
          failingChecks: names,
          filesChanged: [],
          commitSha: null,
          outcome: "decided",
        });
        return { run: true, detail };
      }

      // ── Own defect ────────────────────────────────────────────────
      // Not pre-existing, not flaky, evidence bound: the failure is
      // attributable to this run's diff. (A fingerprint that already
      // consumed its flaky re-run and failed the same way lands here
      // too — the design's "treat as a real failure".)
      const headBefore = target ? await deps.readBranchHeadSha(target) : null;
      pendingCi = {
        attempt,
        mode: "correct",
        classification: "own_defect",
        fingerprint,
        failingChecks: failing,
        headBefore,
      };
      const detail = `own_defect_correction:${names.join(",")}`;
      await record({
        kind: "ci",
        attempt,
        classification: "own_defect",
        detail,
        failingChecks: names,
        filesChanged: [],
        commitSha: null,
        outcome: "decided",
      });
      return { run: true, detail };
    },

    async runRemediation({ attempt }) {
      const pending = pendingCi && pendingCi.attempt === attempt ? pendingCi : null;
      if (!pending) {
        return { ok: false, detail: "remediation_decision_missing" };
      }
      const names = pending.failingChecks.map((check) => check.name);

      if (pending.mode === "rerun") {
        const runIds = [
          ...new Set(
            pending.failingChecks
              .map((check) => check.workflowRunId)
              .filter((id): id is string => Boolean(id)),
          ),
        ];
        if (!runIds.length) {
          await record({
            kind: "ci",
            attempt,
            classification: "flaky",
            detail: "rerun_target_unavailable",
            failingChecks: names,
            filesChanged: [],
            commitSha: null,
            outcome: "failed",
          });
          return { ok: false, detail: "rerun_target_unavailable" };
        }
        // The one re-run is consumed by triggering it, pass or fail.
        rerunFingerprints.add(pending.fingerprint);
        for (const runId of runIds) {
          const rerun = await deps.rerunFailedJobs({ runId });
          if (!rerun.ok) {
            const detail = `rerun_failed:${runId}:${rerun.error ?? "unknown"}`;
            await record({
              kind: "ci",
              attempt,
              classification: "flaky",
              detail,
              failingChecks: names,
              filesChanged: [],
              commitSha: null,
              outcome: "failed",
            });
            return { ok: false, detail };
          }
        }
        lastRemediation = { mode: "rerun", headBefore: pending.headBefore, executed: true };
        const detail = `flaky_rerun_triggered:${names.join(",")}`;
        await record({
          kind: "ci",
          attempt,
          classification: "flaky",
          detail,
          failingChecks: names,
          filesChanged: [],
          commitSha: null,
          outcome: "rerun_triggered",
        });
        return { ok: true, detail };
      }

      const result = await executeCorrection({
        kind: "ci",
        attempt,
        classification: pending.classification,
        fingerprint: pending.fingerprint,
        failingChecks: names,
        failureSummary: `CI failed on the pull request. Failing checks: ${pending.failingChecks
          .map((check) => `${check.name} (${check.conclusion ?? "no conclusion"})`)
          .join(", ")}.`,
      });
      if (result.outcome === "committed" || result.filesChanged.length) {
        lastCiCorrectionFingerprint = pending.fingerprint;
      }
      lastRemediation = {
        mode: "correct",
        headBefore: pending.headBefore,
        executed: result.outcome === "committed",
      };
      await record({
        kind: "ci",
        attempt,
        classification: result.classification,
        detail: result.detail,
        failingChecks: names,
        filesChanged: result.filesChanged,
        commitSha: result.commitSha,
        outcome: result.outcome,
      });
      return { ok: result.ok, detail: result.detail };
    },

    async hasRemediationChanges() {
      if (!lastRemediation?.executed) return false;
      // A triggered re-run IS the remediation action: the loop
      // re-watches CI on the fresh evidence the re-run produces.
      if (lastRemediation.mode === "rerun") return true;
      const target = deps.resolveTarget();
      if (!target) return false;
      const headNow = await deps.readBranchHeadSha(target);
      return Boolean(lastRemediation.headBefore && headNow && headNow !== lastRemediation.headBefore);
    },
  };
}
