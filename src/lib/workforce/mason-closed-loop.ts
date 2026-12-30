import type { MasonProductionRuntimeResult } from "@/lib/harmony/code/mason-production-runtime";
import { classifyMasonTransientError } from "@/lib/workforce/mason-transient-retry";

export type MasonClosedLoopState =
  | "objective_received"
  | "context_retrieved"
  | "planning"
  | "plan_ready"
  | "execution_started"
  | "approval_pending"
  | "validation_requested"
  | "validation_running"
  | "validation_failed"
  | "correction_planned"
  | "correction_running"
  | "validation_passed"
  | "commit_created"
  | "branch_pushed"
  | "pull_request_created"
  | "ci_pending"
  | "ci_failed"
  | "remediation_running"
  | "ci_passed"
  | "merge_blocked"
  | "merge_ready"
  | "merged"
  | "escalated"
  | "failed"
  | "completed";

export type MasonTerminalState = "merged" | "awaiting_founder_approval" | "escalated" | "failed" | "completed";

export type MasonClosedLoopStepRecord = {
  state: MasonClosedLoopState;
  at: string;
  detail?: string;
};

export type MasonClosedLoopConfig = {
  maxValidationCorrectionAttempts: number;
  maxCiRemediationAttempts: number;
};

export type MasonClosedLoopInput = {
  executionId: string;
  correlationId: string;
  companyId: string;
  actorId: string;
  objective: string;
  repository?: string | null;
  branch?: string | null;
  pullRequest?: number | null;
  expectedHeadSha?: string | null;
  /**
   * Verified founder-approval signal for a re-entry: when the reconstructed
   * snapshot is an `awaiting_founder_approval` pause and this is true, the
   * loop resumes the run from its pre-pause position instead of treating
   * the pause as a terminal state. Every other terminal snapshot still
   * short-circuits, and an unapproved re-entry is unchanged.
   */
  resumeApproved?: boolean;
};

export type MasonPlan = {
  summary: string;
};

export type MasonValidationResult = {
  ok: boolean;
  detail?: string;
};

export type MasonCiResult = {
  status: "pending" | "failed" | "passed";
  requiredChecksPassed?: boolean;
  detail?: string;
  headSha?: string | null;
  /**
   * The failing required checks behind a `failed` verdict (name,
   * conclusion, and the Actions workflow run id when the evidence
   * carries one). Optional evidence plumbing for the self-repair
   * adapters' diagnosis/classification (Round 17); the loop itself
   * only passes it through to decideRemediation.
   */
  failedChecks?: ReadonlyArray<{
    name: string;
    conclusion: string | null;
    workflowRunId?: string | null;
  }>;
};

export type MasonMergeGateResult = {
  ready: boolean;
  detail?: string;
  mergeable?: boolean | "unknown";
  reviewDecision?: "approved" | "changes_requested" | "commented" | "unknown";
  expectedHeadSha?: string | null;
  actualHeadSha?: string | null;
  prOpen?: boolean;
  vercelStatus?: string;
  vercelEvidenceTier?: string;
  vercelGitShaMatches?: boolean | null;
};

export type MasonFinalReport = {
  terminalState: MasonTerminalState;
  merged: boolean;
  ciPassed: boolean;
  unresolvedGate: boolean;
  validationAttempts: number;
  ciAttempts: number;
  states: MasonClosedLoopState[];
  artifact?: MasonCompletionArtifact;
};

export type MasonCompletionArtifact = {
  companyId: string;
  executionId: string;
  correlationId: string;
  objective: string;
  repository?: string | null;
  branch?: string | null;
  pullRequest?: number | null;
  finalHeadSha?: string | null;
  ciResult: "passed" | "failed" | "pending" | "unknown";
  validationResult: "passed" | "failed" | "unknown";
  remediationAttempts: number;
  mergeGateEvidence: string;
  mergeCommitSha?: string | null;
  juliusRetrievalResult?: string | null;
  juliusWritebackResult?: string | null;
  ledgerLinked: boolean;
  terminalState: MasonTerminalState;
  unresolvedBlockers: string[];
  startedAt: string;
  completedAt: string;
};

export type MasonClosedLoopResult = {
  executionId: string;
  correlationId: string;
  terminalState: MasonTerminalState;
  states: MasonClosedLoopStepRecord[];
  report: MasonFinalReport;
};

export type MasonClosedLoopSnapshot = {
  companyId: string;
  correlationId: string;
  executionId: string;
  terminalState: MasonTerminalState;
  currentState: MasonClosedLoopState;
  completedStates: MasonClosedLoopState[];
  irreversible: {
    commitCreated: boolean;
    branchPushed: boolean;
    pullRequestCreated: boolean;
    merged: boolean;
  };
  unresolvedGate: boolean;
  validationAttempts: number;
  ciAttempts: number;
  ciPollAttempts?: number;
  ciExpectedHeadSha?: string | null;
  updatedAt: string;
};

export type MasonClosedLoopAdapters = {
  retrieveContext: (input: MasonClosedLoopInput) => Promise<{ found: boolean; status: string }>;
  createPlan: (input: MasonClosedLoopInput) => Promise<MasonPlan>;
  runExecution: (input: MasonClosedLoopInput & { plan: MasonPlan }) => Promise<MasonProductionRuntimeResult | { ok: boolean; detail?: string }>;
  runValidation: (input: MasonClosedLoopInput) => Promise<MasonValidationResult>;
  planCorrection: (input: MasonClosedLoopInput & { attempt: number }) => Promise<{ detail?: string; proceed?: boolean }>;
  runCorrection: (input: MasonClosedLoopInput & { attempt: number }) => Promise<{ ok: boolean; detail?: string }>;
  createCommit: (input: MasonClosedLoopInput) => Promise<{ commitSha: string }>;
  pushBranch: (input: MasonClosedLoopInput) => Promise<{ branch: string }>;
  createPullRequest: (input: MasonClosedLoopInput) => Promise<{ prNumber: number }>;
  readCiStatus: (input: MasonClosedLoopInput & { attempt: number; ciPollStartedAt?: number }) => Promise<MasonCiResult>;
  decideRemediation: (input: MasonClosedLoopInput & { attempt: number; ci: MasonCiResult }) => Promise<{ run: boolean; detail?: string }>;
  runRemediation: (input: MasonClosedLoopInput & { attempt: number }) => Promise<{ ok: boolean; detail?: string }>;
  hasRemediationChanges?: (input: MasonClosedLoopInput & { attempt: number }) => Promise<boolean>;
  refreshPrHeadSha?: (input: MasonClosedLoopInput) => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
  evaluateMergeGate: (input: MasonClosedLoopInput & { ci: MasonCiResult }) => Promise<MasonMergeGateResult>;
  performMerge: (input: MasonClosedLoopInput & { expectedHeadSha?: string | null }) => Promise<{ mergedSha: string; merged?: boolean }>;
  /**
   * Kill-switch gate (Round 16): consulted at `execution_started` and
   * before every correction / remediation attempt, so a switch thrown
   * mid-run stops the run at the next attempt instead of only blocking
   * the next work order. Optional: compositions that do not supply it
   * keep the pre-Round-16 behavior; the production composition
   * (mason-action) always supplies it, backed by the shared workforce
   * kill-switch assertion. A refusal ends the run with the refusal
   * reason recorded as the terminal step's ledger detail.
   */
  checkExecutionAllowed?: (input: MasonClosedLoopInput & { checkpoint: "execution_started" | "correction_attempt" | "remediation_attempt" | "execution_retry"; attempt: number }) => Promise<{ allowed: boolean; reason?: string }>;
  /**
   * Transient execution retry record (Round 18, design §1.3): the loop
   * reports the retry's phases here so the composition can write them to
   * the execution ledger. Optional: compositions that do not supply it
   * still retry (the behavior is the loop's), they just record nothing
   * extra. Implementations must not throw — the loop also guards the
   * call, so a lost record can never abort a governed run.
   */
  recordTransientRetry?: (input: MasonClosedLoopInput & { attempt: number; kind: string; phase: "attempt" | "succeeded" | "failed" }) => Promise<void>;
  writeJulius: (input: MasonClosedLoopInput & { terminalState: MasonTerminalState; report: MasonFinalReport }) => Promise<void>;
  appendLedger: (input: MasonClosedLoopInput & { state: MasonClosedLoopState; detail?: string }) => Promise<void>;
  buildFinalReport: (input: MasonClosedLoopInput & { terminalState: MasonTerminalState; states: MasonClosedLoopStepRecord[]; validationAttempts: number; ciAttempts: number; ciPassed: boolean; merged: boolean; unresolvedGate: boolean }) => Promise<MasonFinalReport>;
  loadSnapshot: (executionId: string) => Promise<MasonClosedLoopSnapshot | null>;
  saveSnapshot: (snapshot: MasonClosedLoopSnapshot) => Promise<void>;
};

const LEGAL_TRANSITIONS: Record<MasonClosedLoopState, readonly MasonClosedLoopState[]> = {
  objective_received: ["context_retrieved", "failed"],
  context_retrieved: ["planning", "failed"],
  planning: ["plan_ready", "failed"],
  plan_ready: ["execution_started", "failed"],
  execution_started: ["approval_pending", "validation_requested", "validation_running", "failed"],
  approval_pending: ["completed"],
  validation_requested: ["commit_created", "branch_pushed", "pull_request_created", "ci_pending", "completed", "failed"],
  validation_running: ["validation_passed", "validation_failed", "failed"],
  validation_failed: ["correction_planned", "escalated", "failed"],
  correction_planned: ["correction_running", "escalated", "failed"],
  correction_running: ["validation_running", "escalated", "failed"],
  validation_passed: ["commit_created", "failed"],
  commit_created: ["branch_pushed", "pull_request_created", "ci_pending", "completed", "failed"],
  branch_pushed: ["pull_request_created", "ci_pending", "completed", "failed"],
  pull_request_created: ["ci_pending", "completed", "failed"],
  ci_pending: ["ci_failed", "ci_passed", "merge_blocked", "failed"],
  ci_failed: ["remediation_running", "escalated", "failed"],
  remediation_running: ["ci_pending", "escalated", "failed"],
  ci_passed: ["merge_ready", "merge_blocked", "failed"],
  merge_blocked: ["escalated", "failed", "ci_failed"],
  merge_ready: ["merged", "failed"],
  merged: ["completed"],
  escalated: ["completed"],
  failed: ["completed"],
  completed: [],
};

function nowIso() {
  return new Date().toISOString();
}

export function assertLegalTransition(from: MasonClosedLoopState, to: MasonClosedLoopState): void {
  const legal = LEGAL_TRANSITIONS[from] ?? [];
  if (!legal.includes(to)) {
    throw new Error(`invalid_transition:${from}->${to}`);
  }
}

export async function runMasonClosedLoopExecution(
  input: MasonClosedLoopInput,
  adapters: MasonClosedLoopAdapters,
  config: MasonClosedLoopConfig,
): Promise<MasonClosedLoopResult> {
  const startedAt = nowIso();
  const existing = await adapters.loadSnapshot(input.executionId);
  // An awaiting_founder_approval snapshot is a designed pause (its only
  // legal exit is `completed`), not a terminus: with a verified approval
  // signal the run resumes below instead of short-circuiting. Merged,
  // completed, failed and escalated snapshots are genuinely terminal and
  // short-circuit with or without the signal — the irreversible-repeat
  // protection this guard exists for.
  const resumeApprovedPause =
    input.resumeApproved === true && existing?.terminalState === "awaiting_founder_approval";
  if (existing && !resumeApprovedPause && ["merged", "awaiting_founder_approval", "completed", "failed", "escalated"].includes(existing.terminalState)) {
    const terminalState = existing.terminalState;
    const states = existing.completedStates.map((state) => ({ state, at: nowIso() }));
    const report = await adapters.buildFinalReport({
      ...input,
      terminalState,
      states,
      validationAttempts: existing.validationAttempts,
      ciAttempts: existing.ciAttempts,
      ciPassed: existing.completedStates.includes("ci_passed"),
      merged: existing.irreversible.merged,
      unresolvedGate: existing.unresolvedGate || existing.completedStates.includes("merge_blocked"),
    });
    report.artifact = {
      companyId: input.companyId,
      executionId: input.executionId,
      correlationId: input.correlationId,
      objective: input.objective,
      repository: input.repository ?? null,
      branch: input.branch ?? null,
      pullRequest: input.pullRequest ?? null,
      finalHeadSha: existing.ciExpectedHeadSha ?? null,
      ciResult: existing.completedStates.includes("ci_passed") ? "passed" : existing.completedStates.includes("ci_failed") ? "failed" : existing.completedStates.includes("ci_pending") ? "pending" : "unknown",
      validationResult: existing.completedStates.includes("validation_passed") ? "passed" : existing.completedStates.includes("validation_failed") ? "failed" : "unknown",
      remediationAttempts: existing.ciAttempts,
      mergeGateEvidence: existing.completedStates.includes("merge_ready") ? "merge_ready" : "merge_blocked_or_unknown",
      mergeCommitSha: null,
      juliusRetrievalResult: null,
      juliusWritebackResult: null,
      ledgerLinked: true,
      terminalState,
      unresolvedBlockers: existing.unresolvedGate ? ["unresolved_gate"] : [],
      startedAt,
      completedAt: nowIso(),
    };
    return { executionId: input.executionId, correlationId: input.correlationId, terminalState, states, report };
  }

  const states: MasonClosedLoopStepRecord[] = [];
  // On an approved resume the run continues from the pre-pause position:
  // `current` restarts at execution_started (objective_received would make
  // the first post-resume transition throw invalid_transition), and `done`
  // keeps the first run's progress minus the pause states themselves, so
  // approval_pending/completed can be transitioned into again legally.
  let current: MasonClosedLoopState = resumeApprovedPause ? "execution_started" : "objective_received";
  let validationAttempts = existing?.validationAttempts ?? 0;
  let ciAttempts = existing?.ciAttempts ?? 0;
  let ciPollAttempts = existing?.ciPollAttempts ?? 0;
  let expectedHeadSha = existing?.ciExpectedHeadSha ?? null;
  let ciPassed = false;
  let merged = existing?.irreversible.merged ?? false;
  let unresolvedGate = false;

  const done = new Set<MasonClosedLoopState>(
    resumeApprovedPause
      ? (existing?.completedStates ?? []).filter((state) => state !== "approval_pending" && state !== "completed")
      : (existing?.completedStates ?? []),
  );

  const transition = async (to: MasonClosedLoopState, detail?: string, force = false) => {
    if (force || !done.has(to)) {
      assertLegalTransition(current, to);
      current = to;
      done.add(to);
      const entry: MasonClosedLoopStepRecord = { state: to, at: nowIso(), detail };
      states.push(entry);
      await adapters.appendLedger({ ...input, state: to, detail });
      await adapters.saveSnapshot({
        companyId: input.companyId,
        correlationId: input.correlationId,
        executionId: input.executionId,
        terminalState: (to === "completed"
          ? merged
            ? "merged"
            : done.has("escalated")
              ? "escalated"
              : done.has("approval_pending")
                ? "awaiting_founder_approval"
              : done.has("failed")
                ? "failed"
                : "completed"
          : (existing?.terminalState ?? "completed")) as MasonTerminalState,
        currentState: to,
        completedStates: Array.from(done),
        irreversible: {
          commitCreated: done.has("commit_created"),
          branchPushed: done.has("branch_pushed"),
          pullRequestCreated: done.has("pull_request_created"),
          merged,
        },
        unresolvedGate,
        validationAttempts,
        ciAttempts,
        ciPollAttempts,
        ciExpectedHeadSha: expectedHeadSha,
        updatedAt: nowIso(),
      });
    }
  };

  states.push({ state: "objective_received", at: nowIso() });
  if (!done.has("objective_received")) {
    done.add("objective_received");
    await adapters.appendLedger({ ...input, state: "objective_received" });
  }

  await transition("context_retrieved", (await adapters.retrieveContext(input)).status);
  await transition("planning");
  const plan = await adapters.createPlan(input);
  await transition("plan_ready", plan.summary);
  await transition("execution_started");
  if (adapters.checkExecutionAllowed) {
    const gate = await adapters.checkExecutionAllowed({ ...input, checkpoint: "execution_started", attempt: 0 });
    if (!gate.allowed) {
      const reason = gate.reason ?? "workforce_kill_switch_engaged";
      await transition("failed", reason);
      await transition("completed");
      const report = await adapters.buildFinalReport({
        ...input,
        terminalState: "failed",
        states,
        validationAttempts,
        ciAttempts,
        ciPassed,
        merged,
        unresolvedGate: true,
      });
      await adapters.writeJulius({ ...input, terminalState: "failed", report });
      return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "failed", states, report };
    }
  }
  // Transient execution retry (Round 18, design §1.3): if the runtime
  // invocation itself throws — an adapter/transport failure of the
  // Dec 29 class, not a returned verdict — it is retried exactly once
  // when the error classifies as transient (network, 5xx, rate limit,
  // timeout). A policy refusal or protected-path block never classifies
  // transient, and a returned blocked/failed result is a verdict, not
  // an operation failure: neither is retried. The retry passes the
  // kill-switch checkpoint like any execution step, and its phases are
  // recorded through the composition's ledger adapter. A second throw
  // stands as the run's failure, exactly as a first throw does today.
  let runtimeExecution: Awaited<ReturnType<MasonClosedLoopAdapters["runExecution"]>>;
  try {
    runtimeExecution = await adapters.runExecution({ ...input, plan });
  } catch (error) {
    const classification = classifyMasonTransientError(error);
    if (!classification.transient) throw error;
    if (adapters.checkExecutionAllowed) {
      const gate = await adapters.checkExecutionAllowed({ ...input, checkpoint: "execution_retry", attempt: 1 });
      if (!gate.allowed) {
        const reason = gate.reason ?? "workforce_kill_switch_engaged";
        await transition("failed", reason);
        await transition("completed");
        const report = await adapters.buildFinalReport({
          ...input,
          terminalState: "failed",
          states,
          validationAttempts,
          ciAttempts,
          ciPassed,
          merged,
          unresolvedGate: true,
        });
        await adapters.writeJulius({ ...input, terminalState: "failed", report });
        return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "failed", states, report };
      }
    }
    if (adapters.recordTransientRetry) {
      await adapters
        .recordTransientRetry({ ...input, attempt: 1, kind: classification.kind, phase: "attempt" })
        .catch(() => undefined);
    }
    try {
      runtimeExecution = await adapters.runExecution({ ...input, plan });
    } catch (retryError) {
      if (adapters.recordTransientRetry) {
        await adapters
          .recordTransientRetry({ ...input, attempt: 1, kind: classification.kind, phase: "failed" })
          .catch(() => undefined);
      }
      throw retryError;
    }
    if (adapters.recordTransientRetry) {
      await adapters
        .recordTransientRetry({ ...input, attempt: 1, kind: classification.kind, phase: "succeeded" })
        .catch(() => undefined);
    }
  }
  const productionExecution = "status" in runtimeExecution ? runtimeExecution : null;

  if (productionExecution?.status === "blocked") {
    await transition("approval_pending", productionExecution.summary);
    await transition("completed");
    const report = await adapters.buildFinalReport({
      ...input,
      terminalState: "awaiting_founder_approval",
      states,
      validationAttempts,
      ciAttempts,
      ciPassed,
      merged,
      unresolvedGate: true,
    });
    await adapters.writeJulius({ ...input, terminalState: "awaiting_founder_approval", report });
    return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "awaiting_founder_approval", states, report };
  }

  if (productionExecution?.status === "failed") {
    await transition("failed", productionExecution.summary);
    await transition("completed");
    const report = await adapters.buildFinalReport({
      ...input,
      terminalState: "failed",
      states,
      validationAttempts,
      ciAttempts,
      ciPassed,
      merged,
      unresolvedGate: true,
    });
    await adapters.writeJulius({ ...input, terminalState: "failed", report });
    return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "failed", states, report };
  }

  if (productionExecution?.validationMode === "external_ci") {
    await transition("validation_requested", "validation_deferred_to_exact_head_ci");
    expectedHeadSha = productionExecution.commitSha;
    if (productionExecution.commitSha) {
      await transition("commit_created", productionExecution.commitSha);
    }
    if (productionExecution.branch) {
      await transition("branch_pushed", productionExecution.branch);
    }
    if (productionExecution.pullRequestNumber) {
      await transition("pull_request_created", String(productionExecution.pullRequestNumber));
    } else {
      await transition("completed", "runtime_completed_without_pull_request");
      const report = await adapters.buildFinalReport({
        ...input,
        terminalState: "completed",
        states,
        validationAttempts,
        ciAttempts,
        ciPassed: false,
        merged: false,
        unresolvedGate: false,
      });
      await adapters.writeJulius({ ...input, terminalState: "completed", report });
      return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "completed", states, report };
    }
  }

  let validated = productionExecution?.validationMode === "external_ci";
  while (!validated) {
    await transition("validation_running");
    const validation = await adapters.runValidation(input);
    if (validation.ok) {
      if (done.has("correction_running")) {
        await transition("validation_running", `post_correction_attempt_${validationAttempts}`, true);
      }
      validated = true;
      await transition("validation_passed", validation.detail);
      break;
    }

    await transition("validation_failed", validation.detail);
    if (validationAttempts >= config.maxValidationCorrectionAttempts) {
      await transition("escalated", "validation_retries_exhausted");
      await transition("completed");
      const report = await adapters.buildFinalReport({
        ...input,
        terminalState: "escalated",
        states,
        validationAttempts,
        ciAttempts,
        ciPassed,
        merged,
        unresolvedGate: true,
      });
      await adapters.writeJulius({ ...input, terminalState: "escalated", report });
      return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
    }

    validationAttempts += 1;
    if (adapters.checkExecutionAllowed) {
      const gate = await adapters.checkExecutionAllowed({ ...input, checkpoint: "correction_attempt", attempt: validationAttempts });
      if (!gate.allowed) {
        const reason = gate.reason ?? "workforce_kill_switch_engaged";
        await transition("escalated", reason);
        await transition("completed");
        const report = await adapters.buildFinalReport({
          ...input,
          terminalState: "escalated",
          states,
          validationAttempts,
          ciAttempts,
          ciPassed,
          merged,
          unresolvedGate: true,
        });
        await adapters.writeJulius({ ...input, terminalState: "escalated", report });
        return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
      }
    }
    await transition("correction_planned", `attempt_${validationAttempts}`);
    const correctionPlan = await adapters.planCorrection({ ...input, attempt: validationAttempts });
    if (correctionPlan.proceed === false) {
      // The planner diagnosed the failure as not correctable here
      // (no-progress, pre-existing, or evidence that is not local to
      // this gate): stop with its reason instead of running a
      // correction that cannot change the outcome (Round 17).
      await transition("escalated", correctionPlan.detail ?? "correction_declined");
      await transition("completed");
      const report = await adapters.buildFinalReport({
        ...input,
        terminalState: "escalated",
        states,
        validationAttempts,
        ciAttempts,
        ciPassed,
        merged,
        unresolvedGate: true,
      });
      await adapters.writeJulius({ ...input, terminalState: "escalated", report });
      return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
    }
    await transition("correction_running", `attempt_${validationAttempts}`);
    const correctionResult = await adapters.runCorrection({ ...input, attempt: validationAttempts });
    if (!correctionResult.ok) {
      // The correction itself failed or was refused (nothing authored,
      // a protected-path diff, a failed commit): re-validating would
      // re-fail on unchanged evidence, so escalate with its reason.
      await transition("escalated", correctionResult.detail ?? "correction_failed");
      await transition("completed");
      const report = await adapters.buildFinalReport({
        ...input,
        terminalState: "escalated",
        states,
        validationAttempts,
        ciAttempts,
        ciPassed,
        merged,
        unresolvedGate: true,
      });
      await adapters.writeJulius({ ...input, terminalState: "escalated", report });
      return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
    }
  }

  if (!productionExecution && !done.has("commit_created")) {
    const commit = await adapters.createCommit(input);
    await transition("commit_created", commit.commitSha);
  }

  if (!productionExecution && !done.has("branch_pushed")) {
    const pushed = await adapters.pushBranch(input);
    await transition("branch_pushed", pushed.branch);
  }

  if (!productionExecution && !done.has("pull_request_created")) {
    const pr = await adapters.createPullRequest(input);
    await transition("pull_request_created", String(pr.prNumber));
  }

  let ci: MasonCiResult = { status: "pending" };
  while (true) {
    await transition("ci_pending");
    // Real time, bounded: CI needs minutes to register and run (the repo's
    // validate job took ~2 minutes in the Dec 29 live run). The previous
    // composition — 5 attempts × 10 ms with a no-op sleep — sampled for
    // effectively zero seconds and converted "not registered yet" into a
    // failure verdict. The stage start is handed to the adapter so its
    // classification can treat absence as pending inside the registration
    // grace window (CI_REGISTRATION_GRACE_MS, shorter than this window)
    // and fail closed after it.
    const maxPollAttempts = 24;
    const pollDelayMs = 15_000;
    const backoffFactor = 1;
    const timeoutMs = 300_000;
    const startedAt = Date.now();
    let pollAttempt = 0;

    while (true) {
      pollAttempt += 1;
      ciPollAttempts += 1;
      try {
        ci = await adapters.readCiStatus({ ...input, attempt: ciAttempts + 1, ciPollStartedAt: startedAt });
      } catch {
        ci = { status: "failed", requiredChecksPassed: false, detail: "ci_evidence_fetch_failed" };
      }

      const actualHead = (ci as MasonCiResult & { headSha?: string | null }).headSha ?? null;
      if (expectedHeadSha && actualHead && expectedHeadSha !== actualHead) {
        ci = { status: "failed", requiredChecksPassed: false, detail: "stale_head_sha" };
      }

      if (ci.status === "pending") {
        const timedOut = Date.now() - startedAt >= timeoutMs;
        if (pollAttempt >= maxPollAttempts || timedOut) {
          await transition("merge_blocked", "ci_pending");
          ci = { status: "failed", requiredChecksPassed: false, detail: "ci_poll_timeout" };
          break;
        }
        if (adapters.sleep) {
          await adapters.sleep(pollDelayMs * Math.max(1, backoffFactor ** (pollAttempt - 1)));
        }
        continue;
      }
      break;
    }

    if (ci.status === "pending") {
      await transition("merge_blocked", "ci_pending");
      unresolvedGate = true;
      break;
    }

    if (ci.status === "failed") {
      await transition("ci_failed", ci.detail);
      if (ciAttempts >= config.maxCiRemediationAttempts) {
        await transition("escalated", "ci_retries_exhausted");
        await transition("completed");
        const report = await adapters.buildFinalReport({
          ...input,
          terminalState: "escalated",
          states,
          validationAttempts,
          ciAttempts,
          ciPassed,
          merged,
          unresolvedGate: true,
        });
        await adapters.writeJulius({ ...input, terminalState: "escalated", report });
        return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
      }

      ciAttempts += 1;
      if (adapters.checkExecutionAllowed) {
        const gate = await adapters.checkExecutionAllowed({ ...input, checkpoint: "remediation_attempt", attempt: ciAttempts });
        if (!gate.allowed) {
          const reason = gate.reason ?? "workforce_kill_switch_engaged";
          await transition("escalated", reason);
          await transition("completed");
          const report = await adapters.buildFinalReport({
            ...input,
            terminalState: "escalated",
            states,
            validationAttempts,
            ciAttempts,
            ciPassed,
            merged,
            unresolvedGate: true,
          });
          await adapters.writeJulius({ ...input, terminalState: "escalated", report });
          return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
        }
      }
      const remediationDecision = await adapters.decideRemediation({ ...input, attempt: ciAttempts, ci });
      if (!remediationDecision.run) {
        await transition("escalated", remediationDecision.detail ?? "ci_remediation_denied");
        await transition("completed");
        const report = await adapters.buildFinalReport({
          ...input,
          terminalState: "escalated",
          states,
          validationAttempts,
          ciAttempts,
          ciPassed,
          merged,
          unresolvedGate: true,
        });
        await adapters.writeJulius({ ...input, terminalState: "escalated", report });
        return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
      }

      await transition("remediation_running", remediationDecision.detail ?? `attempt_${ciAttempts}`);
      const remediationResult = await adapters.runRemediation({ ...input, attempt: ciAttempts });
      if (!remediationResult.ok) {
        // The remediation itself failed or was refused (nothing
        // authored, a protected-path diff, a failed commit, a failed
        // re-run): escalate with its reason instead of masking it
        // behind the no-changes verdict below (Round 17).
        await transition("escalated", remediationResult.detail ?? "remediation_failed");
        await transition("completed");
        const report = await adapters.buildFinalReport({
          ...input,
          terminalState: "escalated",
          states,
          validationAttempts,
          ciAttempts,
          ciPassed,
          merged,
          unresolvedGate: true,
        });
        await adapters.writeJulius({ ...input, terminalState: "escalated", report });
        return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
      }
      if (adapters.hasRemediationChanges) {
        const hasChanges = await adapters.hasRemediationChanges({ ...input, attempt: ciAttempts });
        if (!hasChanges) {
          await transition("escalated", "remediation_no_real_changes");
          await transition("completed");
          const report = await adapters.buildFinalReport({
            ...input,
            terminalState: "escalated",
            states,
            validationAttempts,
            ciAttempts,
            ciPassed,
            merged,
            unresolvedGate: true,
          });
          await adapters.writeJulius({ ...input, terminalState: "escalated", report });
          return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
        }
      }
      if (adapters.refreshPrHeadSha) {
        expectedHeadSha = await adapters.refreshPrHeadSha(input);
      }
      continue;
    }

    if (ci.status === "passed") {
      if (done.has("remediation_running")) {
        await transition("ci_pending", `post_remediation_attempt_${ciAttempts}`, true);
      }
      ciPassed = Boolean(ci.requiredChecksPassed ?? true);
      await transition("ci_passed", ci.detail);
      break;
    }
  }

  if (!ciPassed) {
    await transition("merge_blocked", "required_checks_not_passed");
    await transition("escalated", "merge_gate_blocked");
    await transition("completed");
    const report = await adapters.buildFinalReport({
      ...input,
      terminalState: "escalated",
      states,
      validationAttempts,
      ciAttempts,
      ciPassed,
      merged,
      unresolvedGate: true,
    });
    await adapters.writeJulius({ ...input, terminalState: "escalated", report });
    return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
  }

  const gate = await adapters.evaluateMergeGate({ ...input, ci });
  if (!gate.ready) {
    await transition("merge_blocked", gate.detail ?? "merge_gate_not_ready");
    await transition("escalated", "merge_gate_blocked");
    await transition("completed");
    const report = await adapters.buildFinalReport({
      ...input,
      terminalState: "escalated",
      states,
      validationAttempts,
      ciAttempts,
      ciPassed,
      merged,
      unresolvedGate: true,
    });
    await adapters.writeJulius({ ...input, terminalState: "escalated", report });
    return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "escalated", states, report };
  }

  await transition("merge_ready", gate.detail);
  const mergeResult = await adapters.performMerge({ ...input, expectedHeadSha });
  merged = Boolean(mergeResult.mergedSha);

  if (!merged) {
    await transition("failed", "merge_evidence_missing");
    await transition("completed");
    const report = await adapters.buildFinalReport({
      ...input,
      terminalState: "failed",
      states,
      validationAttempts,
      ciAttempts,
      ciPassed,
      merged,
      unresolvedGate: true,
    });
    await adapters.writeJulius({ ...input, terminalState: "failed", report });
    return { executionId: input.executionId, correlationId: input.correlationId, terminalState: "failed", states, report };
  }

  await transition("merged", mergeResult.mergedSha);
  await transition("completed");

  const report = await adapters.buildFinalReport({
    ...input,
    terminalState: "merged",
    states,
    validationAttempts,
    ciAttempts,
    ciPassed,
    merged,
    unresolvedGate,
  });
  report.artifact = {
    companyId: input.companyId,
    executionId: input.executionId,
    correlationId: input.correlationId,
    objective: input.objective,
    repository: input.repository ?? null,
    branch: input.branch ?? null,
    pullRequest: input.pullRequest ?? null,
    finalHeadSha: expectedHeadSha,
    ciResult: ciPassed ? "passed" : "failed",
    validationResult: "passed",
    remediationAttempts: ciAttempts,
    mergeGateEvidence: "all_required_gates_passed",
    mergeCommitSha: mergeResult.mergedSha,
    juliusRetrievalResult: null,
    juliusWritebackResult: null,
    ledgerLinked: true,
    terminalState: "merged",
    unresolvedBlockers: unresolvedGate ? ["unresolved_gate"] : [],
    startedAt,
    completedAt: nowIso(),
  };
  await adapters.writeJulius({ ...input, terminalState: "merged", report });

  return {
    executionId: input.executionId,
    correlationId: input.correlationId,
    terminalState: "merged",
    states,
    report,
  };
}
