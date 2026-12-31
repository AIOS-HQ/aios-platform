"use server";

import { createMasonNativeRuntimePlan } from "@/lib/harmony/code/mason";
import {
  createMasonEngineeringTaskContract,
  type MasonRequestedOutcome,
  type MasonRequesterAuthorization,
} from "@/lib/harmony/code/mason-engineering-task";
import { createMasonExecutionIdentity } from "@/lib/harmony/code/mason-execution-identity";
import {
  isMasonWorkingBranch,
  masonBranchWallRefusal,
} from "@/lib/harmony/code/mason-branch-wall";
import {
  appendMasonLedgerEvent,
  buildMasonClosedLoopIdempotencyKey,
  buildMasonLedgerIdempotencyKey,
  listMasonExecutionTimeline,
} from "@/lib/harmony/code/mason-ledger";
import {
  evaluateMasonLedgerCompleteness,
  type MasonLedgerCompleteness,
} from "@/lib/harmony/code/mason-ledger-completeness";
import {
  runMasonProductionRuntime,
  type MasonProductionRuntimeResult,
} from "@/lib/harmony/code/mason-production-runtime";
import type { MasonLiveFileChange } from "@/lib/harmony/code/mason-live-execution";
import { getCanonicalVercelDeploymentStatus } from "@/lib/integrations/clients/vercel";
import { runGithubRead } from "@/lib/integrations/clients/github";
import { runConnectorCapability } from "@/lib/integrations/connector-runtime";
import { isRealProviderConfigured } from "@/lib/ai/provider";
import {
  authorMasonFileChanges,
  parseBaseBranchFromObjective,
  type MasonAuthorshipProposal,
} from "@/lib/workforce/mason-authorship";
import { retrieveMasonExecutionContext } from "@/lib/julius/mason-retrieval";
import {
  getAggregateGithubCheckSatisfaction,
  getGithubCheckAliasesForRequirements,
} from "@/lib/harmony/code/mason-validation-policy";
import {
  boundedCiPoll,
  CI_REGISTRATION_GRACE_MS,
  classifyCiEvidenceBinding,
  createCiWatchState,
  normalizeCiObservedChecksFromGithubRuns,
  parseGithubWorkflowRunId,
  type CiWatchSample,
} from "@/lib/workforce/mason-ci-watch";
import { createMasonSelfRepair } from "@/lib/workforce/mason-self-repair";
import { recordMasonEngineeringLearning } from "@/lib/workforce/mason-learning";
import {
  assertMasonExecutionAllowed,
  recordMasonExecutionHalt,
} from "@/lib/workforce/autonomy";
import {
  runMasonClosedLoopExecution,
  type MasonCiResult,
  type MasonClosedLoopAdapters,
  type MasonClosedLoopState,
} from "@/lib/workforce/mason-closed-loop";

function parseRepo(repo: string): { owner: string; name: string } | null {
  const normalized = repo.trim().replace(/^https?:\/\/github\.com\//i, "");
  const [owner, name] = normalized.split("/");
  return owner && name ? { owner, name } : null;
}

function mapCiWatchToMasonCiResult(sample: CiWatchSample): MasonCiResult {
  if (sample.status === "passed") {
    return { status: "passed", requiredChecksPassed: true, detail: sample.detail, headSha: sample.headSha ?? null };
  }
  if (sample.status === "pending") {
    return { status: "pending", requiredChecksPassed: false, detail: sample.detail, headSha: sample.headSha ?? null };
  }
  if (sample.status === "timeout") {
    return { status: "failed", requiredChecksPassed: false, detail: "ci_poll_timeout", headSha: sample.headSha ?? null };
  }
  return {
    status: "failed",
    requiredChecksPassed: false,
    detail: sample.detail ?? "required_checks_not_passed",
    headSha: sample.headSha ?? null,
    // The failing required checks, carried through for the self-repair
    // adapters' diagnosis/classification (Round 17): names, conclusions,
    // and the Actions workflow run ids parsed from the check runs'
    // details URLs (the flaky path's re-run targets).
    failedChecks: (sample.checkClassifications ?? [])
      .filter((entry) => entry.status === "failed")
      .map((entry) => ({
        name: entry.name,
        conclusion: entry.observed?.conclusion ?? null,
        workflowRunId: parseGithubWorkflowRunId(entry.observed?.detailsUrl),
      })),
  };
}

function isNextRequestScopeError(error: unknown): boolean {
  return error instanceof Error && (error.message.includes("outside a request scope") || error.message.includes("next-dynamic-api-wrong-context"));
}

function requesterRole(authorization: MasonRequesterAuthorization): "founder" | "subscriber" {
  return authorization.verified && (authorization.role === "founder" || authorization.role === "admin")
    ? "founder"
    : "subscriber";
}

export interface MasonEngineeringMessageInput {
  userId: string;
  message: string;
  requesterAuthorization?: MasonRequesterAuthorization;
  founderApproved?: boolean;
  companyId?: string | null;
  repository?: string | null;
  correlationId?: string | null;
  causationId?: string | null;
  requestedOutcome?: MasonRequestedOutcome;
  repositoryEvidenceReferences?: string[];
  baseBranch?: string | null;
  branchName?: string | null;
  fileChanges?: MasonLiveFileChange[];
  issueTitle?: string | null;
  issueBody?: string | null;
  issueLabels?: string[];
}

export async function handleMasonEngineeringMessage(input: MasonEngineeringMessageInput) {
  const companyId = input.companyId ?? "aios";
  const repository = input.repository ?? process.env.HARMONY_DEFAULT_GITHUB_REPO ?? process.env.GITHUB_DEFAULT_REPO ?? "AIOS-HQ/aios-platform";
  const authorization = input.requesterAuthorization ?? {
    role: "system",
    verified: false,
    source: "trusted_runtime",
  } satisfies MasonRequesterAuthorization;
  const role = requesterRole(authorization);
  const approved = Boolean(
    authorization.verified &&
      (authorization.role === "founder" || authorization.role === "admin") &&
      (authorization.source === "approved_payload" || input.founderApproved === true),
  );

  // Authorship: when the caller expressed no explicit execution request
  // (no outcome, no file changes — the historical default for every product
  // path), let Mason author a concrete proposal with the configured
  // provider. Explicit caller input always wins; the approval-resumption
  // path re-supplies outcome + fileChanges and never re-authors. The
  // proposal still flows through the task contract's risk classification
  // and the production runtime's founder-approval gate unchanged.
  let authored: MasonAuthorshipProposal | null = null;
  const callerSpecifiedExecution =
    input.requestedOutcome !== undefined || (input.fileChanges?.length ?? 0) > 0;
  if (!callerSpecifiedExecution && authorization.verified && isRealProviderConfigured()) {
    authored = await authorMasonFileChanges({
      objective: input.message,
      repository,
    }).catch(() => null);
  }

  const identity = createMasonExecutionIdentity({
    userId: input.userId,
    companyId,
    actorId: input.userId,
    source: authorization.source === "approved_payload" ? "approved_payload" : authorization.source === "server_session" ? "founder_session" : "harmony",
    repository,
    objective: input.message,
    branch: input.branchName ?? authored?.branchName,
    correlationId: input.correlationId,
    causationId: input.causationId,
  });
  const task = createMasonEngineeringTaskContract({
    objective: input.message,
    repository,
    executionIdentity: identity,
    requestedOutcome: input.requestedOutcome ?? authored?.requestedOutcome,
    repositoryEvidenceReferences: input.repositoryEvidenceReferences,
    // Base-branch provenance, in precedence order: explicit caller input,
    // then the authored proposal, then a deterministic parse of the
    // objective's own words, then null — null flows to the GitHub client,
    // which resolves the repository's real default branch. Nothing in this
    // chain may invent a base the work order did not name.
    baseBranch: input.baseBranch ?? authored?.baseBranch ?? parseBaseBranchFromObjective(input.message),
    branchName: input.branchName ?? authored?.branchName,
    fileChanges: input.fileChanges ?? authored?.fileChanges,
    issueTitle: input.issueTitle ?? authored?.issueTitle,
    issueBody: input.issueBody ?? authored?.issueBody,
    issueLabels: input.issueLabels ?? authored?.issueLabels,
  });

  // Kill-switch checkpoint 1 of 5 (Round 16): the handler entry. Every
  // product surface that reaches Mason — operator chat, per-agent chat,
  // OS surfaces, the worker dispatch branch, the approval-resume spine —
  // funnels through this handler, so the workforce kill switch is
  // consulted here before retrieval or any execution machinery runs.
  // (Authorship above is read-only planning, which the design permits to
  // run while halted; nothing has written anything yet.) A refusal is a
  // pre-dispatch refusal: it is recorded in the ledger and the autonomy
  // audit, and it reports runtimeInvoked: false so an approval resume
  // that lands here stays pending and retryable — never flipped.
  const executionGate = await assertMasonExecutionAllowed(input.userId);
  if (!executionGate.allowed) {
    await recordMasonExecutionHalt({
      userId: input.userId,
      companyId,
      action: input.message,
      gate: executionGate,
    });
    try {
      await appendMasonLedgerEvent({
        executionId: identity.executionId,
        userId: input.userId,
        companyId,
        eventType: "execution_cancelled",
        runtimeState: "objective_received",
        operationType: "kill_switch_gate",
        resultStatus: "blocked",
        failureClassification: executionGate.reason,
        summary: `Mason execution halted before dispatch: ${executionGate.reason}.`,
        metadata: { state: "objective_received", correlationId: identity.correlationId, taskVersion: task.version },
        idempotencyKey: buildMasonLedgerIdempotencyKey(identity.executionId, "kill_switch_halt", executionGate.reason),
      });
    } catch (error) {
      if (!isNextRequestScopeError(error)) throw error;
    }
    return {
      status: "blocked" as const,
      summary: `Mason execution halted by the workforce kill switch: ${executionGate.reason}. Nothing was executed.`,
      pullRequestUrl: null,
      previewUrl: null,
      diagnostics: {
        executionId: identity.executionId,
        correlationId: identity.correlationId,
        retrievalStatus: "not_run" as const,
        retrievalEntries: 0,
        // Pre-dispatch exit: the production runtime was never invoked.
        runtimeInvoked: false,
        killSwitchReason: executionGate.reason,
      },
    };
  }

  const mayReadEngineeringMemory = authorization.verified && authorization.role !== "system";
  const retrieval = mayReadEngineeringMemory
    ? await retrieveMasonExecutionContext({
        context: {
          company_id: companyId,
          user_id: input.userId,
          actor_id: "mason",
          execution_id: identity.executionId,
          correlation_id: identity.correlationId,
          causation_id: identity.causationId,
          worker_id: "mason",
          source_type: "mason_runtime",
          source_id: `mason-action:${identity.executionId}`,
          approval_id: null,
          trace: { path: "workforce.mason-action", taskVersion: task.version },
        },
        engineeringQuery: input.message,
      })
    : {
        status: "degraded" as const,
        context: {
          company_id: companyId,
          user_id: input.userId,
          actor_id: "mason",
          execution_id: identity.executionId,
          correlation_id: identity.correlationId,
          causation_id: identity.causationId,
          worker_id: "mason" as const,
          source_type: "mason_runtime" as const,
          source_id: `mason-action:${identity.executionId}`,
          timestamp: new Date().toISOString(),
          trace: { path: "workforce.mason-action", taskVersion: task.version },
        },
        entries: [],
        degraded: true,
        error: "verified_founder_context_required",
      };

  if (retrieval.status === "failed") {
    return {
      status: "blocked" as const,
      summary: `Julius retrieval failed before Mason planning: ${retrieval.error}`,
      pullRequestUrl: null,
      previewUrl: null,
      diagnostics: {
        executionId: identity.executionId,
        correlationId: identity.correlationId,
        retrievalStatus: retrieval.status,
        retrievalEntries: retrieval.entries.length,
        retrievalError: retrieval.error,
        // Pre-runtime exit: the production runtime was never invoked.
        runtimeInvoked: false,
      },
    };
  }

  const runtimePlan = createMasonNativeRuntimePlan({
    objective: task.objective,
    repository: task.repository,
    architectureNotes: ["The typed Engineering Task Contract and existing governance spine are authoritative."],
  });
  const engineeringFoundation = runtimePlan.executionPlan.engineeringFoundation;

  let productionResult: MasonProductionRuntimeResult | null = null;
  // Set by the closed loop's kill-switch adapter when a mid-run check
  // refuses: the handler composes an honest halt result from it below
  // (the snapshot-restore message would misdescribe a kill-switch halt).
  // A holder object, not a bare let: the adapter assigns it inside a
  // closure, which TS control-flow narrowing cannot see.
  const killSwitchHaltRef: { value: { reason: string; checkpoint: string } | null } = { value: null };
  const runtimeInput = {
    companyId,
    userId: input.userId,
    objective: task.objective,
    repository: task.repository,
    requesterRole: role,
    requestedOutcome: task.requestedOutcome,
    founderApproved: approved,
    baseBranch: task.runtimeRequest.baseBranch,
    branchName: task.runtimeRequest.branchName,
    fileChanges: task.runtimeRequest.fileChanges,
    openPullRequest: task.runtimeRequest.openPullRequest,
    issueTitle: task.runtimeRequest.issueTitle,
    issueBody: task.runtimeRequest.issueBody,
    issueLabels: task.runtimeRequest.issueLabels,
    executionIdentity: identity,
    taskContract: task,
    runtimePlan,
  } as const;

  // The PR's current head SHA, read fresh through the same check-runs
  // surface the CI watch consumes. Shared by the loop's
  // refreshPrHeadSha adapter and the self-repair deps below.
  const readCurrentPrHeadSha = async (): Promise<string | null> => {
    const repoRef = parseRepo(repository);
    if (!repoRef) return null;
    const currentPrNumber = productionResult?.pullRequestNumber;
    const currentBranch = productionResult?.branch;
    if (!currentPrNumber) return null;
    if (!currentBranch) return null;
    const checks = await runGithubRead(input.userId, "review_build_result", {
      repo: `${repoRef.owner}/${repoRef.name}`,
      prNumber: currentPrNumber,
      branch: currentBranch,
    });
    if (!checks.ok) return null;
    const observedChecks = normalizeCiObservedChecksFromGithubRuns(checks.data, {
      repository,
      prNumber: currentPrNumber,
      branch: currentBranch,
    });
    return observedChecks[0]?.headSha ?? null;
  };

  // Self-repair (Round 17, made live by Round 18): the real
  // correction/remediation machinery behind the loop's four adapters.
  // The loop config below passes the Founder's locked budgets (3
  // validation corrections + 3 CI remediations, Decision 2), so a
  // failing gate now flows: diagnose from the bound check-run evidence
  // → classify (no-progress / environment / pre-existing / flaky / own
  // defect) → authorship correction committed onto the same branch
  // (protected-path diffs refused) → the loop re-watches the gate on
  // the new head. The no-progress rule stops a cycle sooner than the
  // budget when a correction does not change the failure.
  const selfRepair = createMasonSelfRepair({
    objective: task.objective,
    resolveTarget: () => {
      if (!productionResult?.pullRequestNumber && !productionResult?.branch) return null;
      return {
        repository,
        branch: productionResult?.branch ?? task.runtimeRequest.branchName,
        baseBranch: task.runtimeRequest.baseBranch,
        prNumber: productionResult?.pullRequestNumber ?? null,
        headSha: productionResult?.commitSha ?? null,
      };
    },
    readPrBuildResult: async (target) => {
      const repoRef = parseRepo(repository);
      if (!repoRef || !target.prNumber) return { ok: false, error: "missing_pull_request_identity" };
      return runGithubRead(input.userId, "review_build_result", {
        repo: `${repoRef.owner}/${repoRef.name}`,
        prNumber: target.prNumber,
        branch: target.branch ?? "",
      });
    },
    readBranchBuildResult: async (_target, branch) => {
      const repoRef = parseRepo(repository);
      if (!repoRef) return { ok: false, error: "repository_unavailable" };
      return runGithubRead(input.userId, "review_branch_build_result", {
        repo: `${repoRef.owner}/${repoRef.name}`,
        branch: branch ?? undefined,
      });
    },
    authorCorrection: async ({ failureSummary, attempt }) => {
      // Corrections are authored by the same authorship pipeline as
      // the original change, with the failure evidence in context.
      // Without a real provider there is nothing to author with —
      // report that honestly instead of fabricating a fix.
      if (!isRealProviderConfigured()) return null;
      const proposal = await authorMasonFileChanges({
        objective: [
          task.objective,
          "",
          `A previous attempt (attempt ${attempt}) failed its gate with this evidence: ${failureSummary}`,
          "Author a minimal correction: the complete new content of every file that must change to fix this failure, and nothing else.",
        ].join("\n"),
        repository,
      }).catch(() => null);
      return proposal && proposal.fileChanges.length ? proposal.fileChanges : null;
    },
    commitFile: async ({ branch, path, content, message }) => {
      // Structural branch wall (Divergence Round, audit D-1): the closed
      // loop's repair commits go through this adapter, not the runtime
      // executor, so the wall is enforced here too — a correction may
      // only ever land on the run's own mason/* branch.
      if (!isMasonWorkingBranch(branch)) {
        return { ok: false, commitSha: null, error: masonBranchWallRefusal(branch) };
      }
      const result = await runConnectorCapability(
        input.userId,
        "github",
        "commit_file_to_branch",
        { repo: repository, branch, path, content, message },
        { approved: true },
      );
      return {
        ok: result.ok,
        commitSha: typeof result.data?.commitSha === "string" ? result.data.commitSha : null,
        error: result.ok ? undefined : result.message,
      };
    },
    rerunFailedJobs: async ({ runId }) => {
      const result = await runConnectorCapability(
        input.userId,
        "github",
        "rerun_failed_jobs",
        { repo: repository, run_id: runId },
        { approved: true },
      );
      return { ok: result.ok, error: result.ok ? undefined : result.message };
    },
    fileIssue: async ({ title, body }) => {
      const result = await runConnectorCapability(
        input.userId,
        "github",
        "create_issue",
        { repo: repository, repository, title, body, labels: ["mason", "pre-existing-failure"] },
        { approved: true },
      );
      return {
        ok: result.ok,
        number: typeof result.data?.number === "number" ? result.data.number : null,
        error: result.ok ? undefined : result.message,
      };
    },
    readBranchHeadSha: async () => readCurrentPrHeadSha(),
    recordAttempt: async (record) => {
      try {
        const appended = await appendMasonLedgerEvent({
          executionId: identity.executionId,
          userId: input.userId,
          companyId,
          eventType: "self_repair_attempt",
          runtimeState: record.kind === "ci" ? "remediation_running" : "correction_running",
          operationType: "mason_self_repair",
          resultStatus:
            record.outcome === "committed" || record.outcome === "rerun_triggered" || record.outcome === "decided"
              ? "ok"
              : record.outcome === "failed"
                ? "failed"
                : "blocked",
          failureClassification:
            record.outcome === "declined" || record.outcome === "no_changes" ? record.classification : null,
          summary: `${record.kind} repair attempt ${record.attempt} [${record.classification}/${record.outcome}]: ${record.detail}`,
          metadata: {
            attempt: record.attempt,
            kind: record.kind,
            classification: record.classification,
            outcome: record.outcome,
            failingChecks: record.failingChecks,
            filesChanged: record.filesChanged,
            commitSha: record.commitSha,
            correlationId: identity.correlationId,
            taskVersion: task.version,
          },
          idempotencyKey: buildMasonLedgerIdempotencyKey(
            identity.executionId,
            "self_repair",
            record.kind,
            String(record.attempt),
            record.outcome,
            record.detail,
          ),
        });
        if (!appended) {
          // Log-and-continue, mirroring the loop's appendLedger
          // adapter: a lost audit row must never abort a governed run.
          console.error(
            `[mason-action] self-repair ledger append failed for ${record.kind} attempt ${record.attempt} (execution ${identity.executionId}); continuing`,
          );
        }
      } catch (error) {
        if (!isNextRequestScopeError(error)) {
          console.error(
            `[mason-action] self-repair ledger append threw for ${record.kind} attempt ${record.attempt} (execution ${identity.executionId}); continuing`,
            error,
          );
        }
      }
    },
  });

  const adapters: MasonClosedLoopAdapters = {
    // Kill-switch checkpoint 4 of 5 (Round 16): inside the closed loop,
    // at execution_started and before every correction/remediation
    // attempt — a switch thrown while a run is in flight stops it at the
    // next attempt, not at the next work order. The loop records the
    // refusal reason as its terminal ledger detail; this adapter also
    // captures it for the handler's summary and writes the autonomy
    // audit row.
    checkExecutionAllowed: async ({ checkpoint }) => {
      const gate = await assertMasonExecutionAllowed(input.userId);
      if (gate.allowed) return { allowed: true };
      killSwitchHaltRef.value = { reason: gate.reason, checkpoint };
      await recordMasonExecutionHalt({
        userId: input.userId,
        companyId,
        action: input.message,
        gate,
      });
      return { allowed: false, reason: gate.reason };
    },
    // Transient execution retry record (Round 18): the loop reports
    // the retry's phases; each becomes a ledger event in its own key
    // namespace (the closed-loop key builder cannot discriminate these
    // events — its only discriminator is an attempt counter embedded in
    // the detail). Log-and-continue, like every audit write here.
    recordTransientRetry: async ({ attempt, kind, phase }) => {
      try {
        const appended = await appendMasonLedgerEvent({
          executionId: identity.executionId,
          userId: input.userId,
          companyId,
          eventType: phase === "failed" ? "connector_operation_failed" : "connector_operation_completed",
          runtimeState: "execution_started",
          operationType: "mason_transient_retry",
          resultStatus: phase === "failed" ? "failed" : "ok",
          failureClassification: phase === "succeeded" ? null : kind,
          summary:
            phase === "attempt"
              ? `Execution operation failed transiently (${kind}); retrying once.`
              : phase === "succeeded"
                ? `Transient execution retry succeeded (${kind}).`
                : `Transient execution retry failed (${kind}); the failure stands.`,
          metadata: { state: "execution_started", correlationId: identity.correlationId, taskVersion: task.version },
          idempotencyKey: buildMasonLedgerIdempotencyKey(
            identity.executionId,
            "transient_retry",
            `attempt_${attempt}`,
            kind,
            phase,
          ),
        });
        if (!appended) {
          console.error(
            `[mason-action] transient retry ledger append failed (${phase}) for execution ${identity.executionId}; continuing`,
          );
        }
      } catch (error) {
        if (!isNextRequestScopeError(error)) {
          console.error(
            `[mason-action] transient retry ledger append threw (${phase}) for execution ${identity.executionId}; continuing`,
            error,
          );
        }
      }
    },
    retrieveContext: async () => ({ found: retrieval.status === "found", status: retrieval.status }),
    createPlan: async () => ({
      summary: [
        `Grounded plan ${engineeringFoundation.groundedPlan.status}.`,
        `Context ${engineeringFoundation.contextPackage.contextId}.`,
        engineeringFoundation.groundedPlan.chosenSolution,
      ].join(" "),
    }),
    runExecution: async () => {
      productionResult = await runMasonProductionRuntime(runtimeInput);
      return productionResult;
    },
    runValidation: async () => {
      // This composition defers validation to the external CI gate;
      // the outcome is still reported to the self-repair planner so a
      // correction decision diagnoses the real failure detail.
      const result = { ok: false, detail: "validation_requires_external_ci_evidence" } as const;
      selfRepair.noteValidationOutcome(result);
      return result;
    },
    planCorrection: selfRepair.planCorrection,
    runCorrection: selfRepair.runCorrection,
    createCommit: async () => { throw new Error("commit_must_come_from_production_runtime"); },
    pushBranch: async () => { throw new Error("push_must_come_from_production_runtime"); },
    createPullRequest: async () => { throw new Error("pull_request_must_come_from_production_runtime"); },
    readCiStatus: async ({ attempt, ciPollStartedAt }) => {
      const repoRef = parseRepo(repository);
      if (!repoRef || !productionResult?.pullRequestNumber) {
        return { status: "pending", requiredChecksPassed: false, detail: "missing_pull_request_identity", headSha: null };
      }

      const currentProductionResult = productionResult;
      const currentPrNumber = currentProductionResult.pullRequestNumber;
      if (!currentPrNumber) {
        return { status: "pending", requiredChecksPassed: false, detail: "missing_pull_request_identity", headSha: null };
      }
      const currentBranch = currentProductionResult.branch;
      const expectedHeadSha = currentProductionResult.commitSha ?? null;
      if (!currentBranch) {
        return { status: "pending", requiredChecksPassed: false, detail: "missing_pull_request_identity", headSha: null };
      }

      const requiredChecks = getGithubCheckAliasesForRequirements(task.validationRequirements);
      const binding = {
        repository,
        prNumber: currentPrNumber,
        branch: currentBranch,
        expectedHeadSha,
        requiredValidationIds: task.validationRequirements,
        requiredChecks,
        requiredCheckAliases: requiredChecks,
        // The repo's aggregate "validate" job is the observed evidence for
        // the default requirements it executes as steps (see the policy).
        aggregateCheckSatisfaction: getAggregateGithubCheckSatisfaction(task.validationRequirements),
        // Absence is pending only inside the registration grace window
        // anchored at the loop's CI-stage start; a caller that supplies no
        // stage start (single-shot reads) keeps the fail-closed default.
        missingChecksPendingUntilMs: ciPollStartedAt ? ciPollStartedAt + CI_REGISTRATION_GRACE_MS : null,
      };

      const watchState = createCiWatchState({
        expectedHeadSha,
        pollAttempts: Math.max(0, attempt - 1),
      });

      const watched = await boundedCiPoll(
        { maxPollAttempts: 1, pollDelayMs: 0, backoffFactor: 1, timeoutMs: 60_000, pendingExhaustionStrategy: "return_latest_pending" },
        watchState,
        async () => {
          const ci = await runGithubRead(input.userId, "review_build_result", {
            repo: `${repoRef.owner}/${repoRef.name}`,
            prNumber: currentPrNumber,
            branch: currentBranch,
          });

          if (!ci.ok) {
            return {
              status: "evidence_fetch_failed",
              requiredChecksPassed: false,
              detail: "ci_evidence_fetch_failed",
              repository,
              prNumber: currentPrNumber,
              branch: currentBranch || null,
              headSha: expectedHeadSha,
              observedAt: new Date().toISOString(),
            };
          }

          const observedChecks = normalizeCiObservedChecksFromGithubRuns(ci.data, {
            repository,
            prNumber: currentPrNumber,
            branch: currentBranch,
          });

          return classifyCiEvidenceBinding(
            {
              status: "pending",
              requiredChecksPassed: false,
              repository,
              prNumber: currentPrNumber,
              branch: currentBranch || null,
              headSha: expectedHeadSha,
              observedAt: new Date().toISOString(),
            },
            binding,
            observedChecks,
          );
        },
        async () => undefined,
      );

      return mapCiWatchToMasonCiResult(watched.final);
    },
    decideRemediation: selfRepair.decideRemediation,
    runRemediation: selfRepair.runRemediation,
    hasRemediationChanges: selfRepair.hasRemediationChanges,
    refreshPrHeadSha: async () => readCurrentPrHeadSha(),
    // Real sleep: the closed loop's CI poll composes its bounded window
    // (~5 minutes) from these delays. A no-op here collapsed that window
    // to ~0 seconds and made "CI has not registered yet" indistinguishable
    // from failure (Dec 29, 2026). Only the CI poll consumes this adapter.
    sleep: async (ms) => {
      if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
    },
    evaluateMergeGate: async ({ ci, expectedHeadSha }) => {
      if (!productionResult?.pullRequestNumber) return { ready: false, detail: "missing_pull_request_identity" };
      if (ci.status !== "passed" || !ci.requiredChecksPassed) return { ready: false, detail: ci.detail ?? "required_checks_not_passed" };
      if (!ci.headSha || (expectedHeadSha && ci.headSha !== expectedHeadSha)) {
        return { ready: false, detail: "stale_or_missing_head_sha", expectedHeadSha, actualHeadSha: ci.headSha ?? null };
      }
      const deployment = await getCanonicalVercelDeploymentStatus(input.userId, {
        repo: repository,
        branch: productionResult.branch ?? task.runtimeRequest.branchName,
        environment: "preview",
        requestedGitSha: ci.headSha,
        previewUrl: productionResult.previewUrl,
      });
      if (deployment.status !== "healthy" || deployment.gitShaMatches !== true) {
        return { ready: false, detail: `vercel_${deployment.status}`, vercelStatus: deployment.status, vercelEvidenceTier: deployment.evidenceTier, vercelGitShaMatches: deployment.gitShaMatches };
      }
      return {
        ready: false,
        detail: "founder_merge_authorization_required",
        expectedHeadSha: expectedHeadSha ?? ci.headSha,
        actualHeadSha: ci.headSha,
        mergeable: "unknown",
        reviewDecision: "unknown",
        prOpen: true,
        vercelStatus: deployment.status,
        vercelEvidenceTier: deployment.evidenceTier,
        vercelGitShaMatches: deployment.gitShaMatches,
      };
    },
    performMerge: async () => { throw new Error("mason_has_no_merge_authority"); },
    writeJulius: async ({ terminalState, report }) => {
      const successful = terminalState === "completed" && productionResult?.status === "completed";
      const category = successful ? "engineering_completion" : terminalState === "failed" ? "failure_lesson" : "approved_blocker";
      await recordMasonEngineeringLearning({
        userId: input.userId,
        companyId,
        executionId: identity.executionId,
        successful,
        summary: productionResult?.summary ?? report.terminalState,
        julius: {
          context: {
          company_id: companyId,
          user_id: input.userId,
          actor_id: "mason",
          execution_id: identity.executionId,
          correlation_id: identity.correlationId,
          causation_id: identity.causationId,
          worker_id: "mason",
          source_type: "mason_runtime",
          source_id: `mason-runtime:${identity.executionId}`,
          approval_id: null,
          trace: { retrievalStatus: retrieval.status, terminalState },
        },
          category,
          verification: "verified",
          policy: { approved, requiresApproval: task.approvalRequirements.required, approvalId: null },
          outcome: {
            status: successful ? "completed" : terminalState === "failed" ? "failed" : "blocked",
            summary: productionResult?.summary ?? report.terminalState,
            details: null,
          },
          source: { source_type: "mason_runtime", source_id: `mason-runtime:${identity.executionId}` },
          trace: { retrievalStatus: retrieval.status, retrievalEntries: retrieval.entries.length },
        },
      });
    },
    appendLedger: async ({ state, detail }) => {
      const eventType = state === "execution_started" ? "execution_started" : state === "approval_pending" ? "reporting_completed" : state === "validation_requested" || state === "validation_running" ? "validation_started" : state === "validation_passed" ? "validation_completed" : state === "completed" ? "execution_completed" : state === "failed" || state === "escalated" || state === "ci_failed" ? "execution_failed" : state === "objective_received" ? "intake_received" : "connector_operation_completed";
      let appended = null;
      try {
        appended = await appendMasonLedgerEvent({
          executionId: identity.executionId,
          userId: input.userId,
          companyId,
          eventType,
          runtimeState: state,
          operationType: "mason_closed_loop",
          resultStatus: state === "failed" || state === "escalated" || state === "ci_failed" ? "failed" : state === "approval_pending" || state === "merge_blocked" || state === "ci_pending" ? "blocked" : "ok",
          summary: detail ?? state,
          metadata: { state, correlationId: identity.correlationId, taskVersion: task.version },
          idempotencyKey: buildMasonClosedLoopIdempotencyKey(identity.executionId, state, detail),
        });
      } catch (error) {
        if (isNextRequestScopeError(error)) return;
        throw error;
      }
      if (!appended) {
        // A failed audit write must never abort a governed run: the
        // approval gate is the safety boundary, not the ledger. The
        // underlying insert error is already logged by
        // appendMasonLedgerEvent ("[mason-ledger] append …"); log the
        // affected state here at error level so the loss stays visible
        // in the server logs, and continue — mirroring the saveSnapshot
        // adapter's tolerance below. (Dec 29, 2026: a plan_ready append
        // failure threw ledger_append_failed:plan_ready and killed the
        // run before its approval payload existed.)
        console.error(
          `[mason-action] ledger append failed for state ${state} (execution ${identity.executionId}); continuing without the audit row`,
        );
      }
    },
    buildFinalReport: async ({ terminalState, states, validationAttempts, ciAttempts, ciPassed, merged, unresolvedGate }) => ({
      terminalState,
      merged,
      ciPassed,
      unresolvedGate,
      validationAttempts,
      ciAttempts,
      states: states.map((state) => state.state),
    }),
    loadSnapshot: async (executionId) => {
      let timeline;
      try {
        timeline = await listMasonExecutionTimeline({ executionId, companyId, userId: input.userId });
      } catch (error) {
        if (isNextRequestScopeError(error)) return null;
        throw error;
      }
      if (!timeline.length) return null;
      const mapped = timeline
        .filter((event) => event.operation_type === "mason_closed_loop" && typeof event.metadata?.state === "string")
        .reverse()
        .map((event) => event.metadata.state as MasonClosedLoopState);
      return {
        companyId,
        correlationId: identity.correlationId,
        executionId,
        terminalState: mapped.includes("failed") ? "failed" : mapped.includes("escalated") ? "escalated" : mapped.includes("approval_pending") ? "awaiting_founder_approval" : "completed",
        currentState: mapped.at(-1) ?? "objective_received",
        completedStates: mapped,
        irreversible: { commitCreated: mapped.includes("commit_created"), branchPushed: mapped.includes("branch_pushed"), pullRequestCreated: mapped.includes("pull_request_created"), merged: false },
        unresolvedGate: mapped.includes("merge_blocked"),
        validationAttempts: mapped.filter((state) => state === "correction_running").length,
        ciAttempts: mapped.filter((state) => state === "remediation_running").length,
        updatedAt: timeline[0].created_at,
      };
    },
    saveSnapshot: async ({ currentState, completedStates, validationAttempts, ciAttempts, unresolvedGate, updatedAt }) => {
      try {
        await appendMasonLedgerEvent({
          executionId: identity.executionId,
          userId: input.userId,
          companyId,
          eventType: "reporting_completed",
          runtimeState: currentState,
          operationType: "mason_closed_loop_snapshot",
          resultStatus: unresolvedGate ? "blocked" : "ok",
          summary: "mason_closed_loop_snapshot_saved",
          metadata: { currentState, completedStates, validationAttempts, ciAttempts, unresolvedGate, updatedAt, correlationId: identity.correlationId },
          idempotencyKey: buildMasonLedgerIdempotencyKey(
            identity.executionId,
            "closed_loop_snapshot",
            currentState,
            String(validationAttempts),
            String(ciAttempts),
          ),
        });
      } catch (error) {
        if (!isNextRequestScopeError(error)) throw error;
      }
    },
  };

  const loop = await runMasonClosedLoopExecution(
    {
      executionId: identity.executionId,
      correlationId: identity.correlationId,
      companyId,
      actorId: identity.actorId,
      objective: task.objective,
      repository,
      branch: task.runtimeRequest.branchName,
      // Only a verified founder approval (approved_payload source or an
      // explicit founderApproved signal) may resume an approval pause in
      // the closed loop; any other re-entry keeps the terminal guard.
      resumeApproved: approved,
    },
    adapters,
    // Round 18: the Founder's locked correction budgets (Decision 2) —
    // 3 validation corrections and 3 CI remediations, live since the
    // autonomy raise. The no-progress rule inside the self-repair
    // adapters still stops a cycle sooner when a correction does not
    // change the failure's fingerprint.
    { maxValidationCorrectionAttempts: 3, maxCiRemediationAttempts: 3 },
  );

  // Ledger completeness check (Round 18, design §1.5): the compensating
  // control for the ledger's log-and-continue writes. The expected
  // sequence for this run (intake → policy → execution → CI → terminal
  // record) is verified against the actual ledger rows; a gap flags the
  // run evidence-incomplete in the diagnostics — and therefore in
  // Oversight, which derives the same verdict from the same records —
  // instead of letting it pass silently as a clean success. The verdict
  // itself is written back as a reporting event AFTER the read, so the
  // check never sees its own record.
  let ledgerCompleteness: MasonLedgerCompleteness | null = null;
  try {
    const timeline = await listMasonExecutionTimeline({
      executionId: identity.executionId,
      companyId,
      userId: input.userId,
    });
    ledgerCompleteness = evaluateMasonLedgerCompleteness(timeline, {
      runtimeInvoked: productionResult !== null,
      reachedCi: loop.states.some(
        (entry) => entry.state === "ci_pending" || entry.state === "ci_passed" || entry.state === "ci_failed",
      ),
    });
  } catch (error) {
    if (isNextRequestScopeError(error)) {
      // Outside a request scope the timeline cannot be read (the worker
      // composition): no verdict is fabricated — the field stays null
      // and Oversight's derivation from the records still applies.
      ledgerCompleteness = null;
    } else {
      // A failed read means the evidence cannot be verified: flag the
      // run incomplete rather than passing it silently.
      console.error(
        `[mason-action] ledger completeness read failed for execution ${identity.executionId}; flagging evidence incomplete`,
        error,
      );
      ledgerCompleteness = { complete: false, missing: ["terminal"], terminalRecordPresent: false };
    }
  }
  if (ledgerCompleteness) {
    try {
      await appendMasonLedgerEvent({
        executionId: identity.executionId,
        userId: input.userId,
        companyId,
        eventType: "reporting_completed",
        runtimeState: null,
        operationType: "mason_ledger_completeness",
        resultStatus: ledgerCompleteness.complete ? "ok" : "blocked",
        failureClassification: ledgerCompleteness.complete ? null : "ledger_evidence_incomplete",
        summary: ledgerCompleteness.complete
          ? "Ledger completeness check passed: the run's expected event sequence is fully recorded."
          : `Ledger completeness check: evidence incomplete — missing ${ledgerCompleteness.missing.join(", ")}.`,
        metadata: {
          evidenceComplete: ledgerCompleteness.complete,
          missingLedgerStages: ledgerCompleteness.missing,
          terminalState: loop.terminalState,
          correlationId: identity.correlationId,
          taskVersion: task.version,
        },
        idempotencyKey: buildMasonLedgerIdempotencyKey(
          identity.executionId,
          "ledger_completeness",
          ledgerCompleteness.complete ? "complete" : "incomplete",
        ),
      });
    } catch (error) {
      if (!isNextRequestScopeError(error)) {
        console.error(
          `[mason-action] ledger completeness append threw for execution ${identity.executionId}; continuing`,
          error,
        );
      }
    }
  }
  const evidenceIncompleteNote =
    ledgerCompleteness && !ledgerCompleteness.complete
      ? ` Ledger completeness: evidence incomplete — missing ${ledgerCompleteness.missing.join(", ")}. This run is flagged evidence-incomplete in Oversight and is not counted as a clean success.`
      : "";

  const diagnostics = {
    executionId: identity.executionId,
    correlationId: identity.correlationId,
    causationId: identity.causationId,
    retrievalStatus: retrieval.status,
    retrievalEntries: retrieval.entries.length,
    taskVersion: task.version,
    authorship: authored
      ? { outcome: authored.requestedOutcome, files: authored.fileChanges.map((change) => change.path) }
      : null,
    riskClassification: task.riskClassification,
    protectedResources: task.protectedResources.map((resource) => ({ kind: resource.kind, path: resource.path })),
    closedLoopTerminalState: loop.terminalState,
    ledgerCompleteness,
    contextPackageId: engineeringFoundation.contextPackage.contextId,
    ...(killSwitchHaltRef.value ? { killSwitchReason: killSwitchHaltRef.value.reason } : {}),
  };

  const result = productionResult as MasonProductionRuntimeResult | null;
  // Whether the production runtime genuinely ran. The approval-resume
  // spine reads this to separate "dispatched" from "completed": a result
  // recorded from a real dispatch flips its approval payload even when
  // the composed headline status is blocked, while a run that never
  // invoked the runtime must stay pending and retryable (Dec 29, 2026).
  const runtimeDiagnostics = { ...diagnostics, runtimeInvoked: result !== null };
  const killSwitchHalt = killSwitchHaltRef.value;
  if (!result && killSwitchHalt) {
    // The closed loop halted at a kill-switch checkpoint before the
    // production runtime ran (execution_started, or a correction /
    // remediation attempt in a composition where the runtime had not
    // produced a result). Name the halt honestly instead of falling
    // through to the snapshot-restore message below, which describes a
    // different situation. runtimeInvoked stays false: pre-dispatch.
    return {
      status: "blocked" as const,
      summary: `Mason execution halted by the workforce kill switch: ${killSwitchHalt.reason} (checkpoint: ${killSwitchHalt.checkpoint}). The production runtime was not invoked. (Julius retrieval: ${retrieval.status}${retrieval.status === "found" ? `, entries=${retrieval.entries.length}` : ""})${evidenceIncompleteNote}`,
      pullRequestUrl: null,
      previewUrl: null,
      diagnostics: runtimeDiagnostics,
    };
  }
  if (!result) {
    // The closed loop short-circuited on a restored terminal snapshot and
    // never invoked the production runtime (a genuinely finished execution
    // re-entered, or an approval pause re-entered without a verified
    // approval). Surface that as a readable blocked outcome naming the
    // snapshot state — recorded as blocked by callers such as the
    // approval-resume spine — instead of an opaque throw.
    return {
      status: "blocked" as const,
      summary: `Mason production runtime was not invoked: the closed loop restored a ${loop.terminalState} snapshot for this execution and skipped execution. (Julius retrieval: ${retrieval.status}${retrieval.status === "found" ? `, entries=${retrieval.entries.length}` : ""})${evidenceIncompleteNote}`,
      pullRequestUrl: null,
      previewUrl: null,
      diagnostics: runtimeDiagnostics,
    };
  }
  // Compose the public status from BOTH stages, the way writeJulius
  // already composes its success flag: the production runtime completing
  // its operations (branch, commit, PR, reporting) is not the RUN
  // completing. When the closed loop terminated escalated or failed after
  // the runtime finished — CI gate never passed, merge gate blocked — the
  // run is blocked, not completed, and the summary names the loop state so
  // the audit trail cannot overstate the run (Dec 29, 2026: the spine
  // recorded "completed" for a run whose ledger ended escalated).
  if (result.status === "completed" && (loop.terminalState === "escalated" || loop.terminalState === "failed")) {
    return {
      ...result,
      status: "blocked" as const,
      summary: `${result.summary} The closed loop terminated ${loop.terminalState} after the runtime completed its operations, so this run is recorded as blocked rather than completed. (Julius retrieval: ${retrieval.status}${retrieval.status === "found" ? `, entries=${retrieval.entries.length}` : ""})${evidenceIncompleteNote}`,
      diagnostics: runtimeDiagnostics,
    };
  }
  return {
    ...result,
    summary: `${result.summary} (Julius retrieval: ${retrieval.status}${retrieval.status === "found" ? `, entries=${retrieval.entries.length}` : ""})${evidenceIncompleteNote}`,
    diagnostics: runtimeDiagnostics,
  };
}
