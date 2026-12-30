/**
 * Mason daily digest (Round 20, design §3.4 + §1.6 + Decision 5).
 *
 * The digest is computed from RECORDS ONLY — `mason_execution_events`
 * ledger rows, pending `approval_payloads`, the autonomy global state
 * and the standing-directive state — never from Mason's own narrative
 * summary. It answers the four Oversight questions of §1.6 for a window
 * (default: the previous 24 h) plus the current open state:
 *
 *   - completed fixes, each with its §1.5 evidence links and the
 *     ledger-completeness flag (incomplete-evidence completions are
 *     marked, never hidden or counted as clean successes);
 *   - in-flight runs, with correction attempts used / remaining against
 *     the live budgets;
 *   - waiting on the Founder — runs parked at the merge gate and
 *     protected-path approval payloads pending. This is the Founder's
 *     to-do list; nothing else is mixed in;
 *   - escalations, carrying the exact adapter error text (the Round 14
 *     behaviour), the failure fingerprint when one is recorded, the
 *     attempts used, and what was NOT attempted when the records say so.
 *
 * The proactive section (§3.1–3.3) has no data source until Round 19
 * ships its watcher: the fields are modelled now and computed from any
 * ledger event types that already carry them; where no source exists
 * the sections come back empty — entries are never fabricated.
 *
 * `immediateNotices` is the Decision 5 subset that must NOT wait for
 * the digest: an escalation on a Founder work order, a parked
 * fingerprint, or a severe never-touch finding — selected from the
 * same records, by the same computation.
 *
 * Pure functions over injected rows: no I/O. The server-side assembly
 * lives in `mason-digest-data.ts`.
 */

import type { MasonExecutionLedgerEvent } from "@/lib/harmony/code/mason-ledger";
import {
  evaluateMasonLedgerCompleteness,
  type MasonLedgerStage,
} from "@/lib/harmony/code/mason-ledger-completeness";
import type { MasonTerminalState } from "@/lib/workforce/mason-closed-loop";

export interface MasonDigestBudgets {
  maxValidationCorrectionAttempts: number;
  maxCiRemediationAttempts: number;
}

/**
 * The live correction budgets (Founder Decision 2, locked Dec 29,
 * 2026: 3 validation + 3 CI). Mirrors the closed-loop config the
 * handler passes in `mason-action.ts` — the loop owns the values at
 * execution time; the digest only reports attempts against them.
 */
export const MASON_DIGEST_DEFAULT_BUDGETS: MasonDigestBudgets = {
  maxValidationCorrectionAttempts: 3,
  maxCiRemediationAttempts: 3,
};

/** A pending approval payload, normalised for the digest. */
export interface MasonDigestPendingApproval {
  approvalId: string;
  agent: string;
  action: string;
  createdAt: string;
  expiresAt: string;
}

/** The autonomy posture the digest is computed under (records, read live). */
export interface MasonDigestAutonomyState {
  mode: string;
  killSwitch: boolean;
  lockdown: boolean;
  standingDirectiveActive: boolean;
}

export interface MasonDigestInput {
  events: readonly MasonExecutionLedgerEvent[];
  pendingApprovals: readonly MasonDigestPendingApproval[];
  autonomy: MasonDigestAutonomyState;
  /** ISO instant the digest is generated at; the window ends here. */
  now: string;
  /** Window length in hours (default 24 — the daily digest). */
  windowHours?: number;
  budgets?: MasonDigestBudgets;
}

/** §1.5 evidence links, extracted from the run's own ledger rows. */
export interface MasonDigestEvidence {
  pullRequestUrl: string | null;
  pullRequestNumber: number | null;
  branch: string | null;
  headSha: string | null;
  previewUrl: string | null;
}

export interface MasonDigestCompletedFix {
  executionId: string;
  terminalState: "completed" | "merged";
  completedAt: string;
  evidence: MasonDigestEvidence;
  /** §1.5 verdict: false marks the completion evidence-incomplete. */
  evidenceComplete: boolean;
  missingStages: MasonLedgerStage[];
}

export interface MasonDigestInFlightRun {
  executionId: string;
  currentState: string;
  validationAttemptsUsed: number;
  validationAttemptsRemaining: number;
  ciAttemptsUsed: number;
  ciAttemptsRemaining: number;
  lastEventAt: string | null;
}

export type MasonDigestWaitingItem =
  | {
      kind: "merge_gate";
      executionId: string;
      since: string | null;
      evidence: MasonDigestEvidence;
    }
  | {
      kind: "approval";
      executionId: string | null;
      approvalId: string | null;
      action: string | null;
      createdAt: string;
      expiresAt: string | null;
    };

export interface MasonDigestEscalation {
  executionId: string;
  terminalState: "escalated" | "failed";
  /** The exact adapter/loop error text recorded on the terminal event. */
  errorText: string;
  fingerprint: string | null;
  validationAttempts: number;
  ciAttempts: number;
  /** What Mason did NOT attempt, when the records state it (§1.6.4). */
  notAttempted: string | null;
  at: string;
}

/** Round 19 proactive shapes — modelled now, sourced when the watcher ships. */
export interface MasonDigestQueuedIssue {
  fingerprint: string;
  reason: string;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
}

export interface MasonDigestParkedFingerprint {
  fingerprint: string;
  attempts: number;
  parkedAt: string;
  executionIds: string[];
}

export interface MasonDigestProactiveSection {
  queuedIssues: MasonDigestQueuedIssue[];
  parkedFingerprints: MasonDigestParkedFingerprint[];
}

export type MasonDigestNoticeKind =
  | "founder_work_order_escalation"
  | "parked_fingerprint"
  | "severe_never_touch_finding";

export interface MasonDigestImmediateNotice {
  kind: MasonDigestNoticeKind;
  executionId: string | null;
  fingerprint: string | null;
  detail: string;
  at: string;
}

export interface MasonDigest {
  generatedAt: string;
  window: { start: string; end: string; hours: number };
  autonomy: MasonDigestAutonomyState;
  completed: MasonDigestCompletedFix[];
  inFlight: MasonDigestInFlightRun[];
  waitingOnFounder: MasonDigestWaitingItem[];
  escalations: MasonDigestEscalation[];
  proactive: MasonDigestProactiveSection;
  immediateNotices: MasonDigestImmediateNotice[];
  counts: {
    completed: number;
    inFlight: number;
    waitingOnFounder: number;
    escalations: number;
    queuedIssues: number;
    parkedFingerprints: number;
    immediateNotices: number;
  };
}

const CI_STATES: ReadonlySet<string> = new Set(["ci_pending", "ci_passed", "ci_failed"]);

function closedLoopStates(events: readonly MasonExecutionLedgerEvent[]): Set<string> {
  const states = new Set<string>();
  for (const event of events) {
    if (event.operation_type === "mason_closed_loop" && typeof event.metadata?.state === "string") {
      states.add(event.metadata.state);
    }
  }
  return states;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asAttempts(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Evidence links from the run's rows: the last recorded value wins. */
function extractEvidence(events: readonly MasonExecutionLedgerEvent[]): MasonDigestEvidence {
  const evidence: MasonDigestEvidence = {
    pullRequestUrl: null,
    pullRequestNumber: null,
    branch: null,
    headSha: null,
    previewUrl: null,
  };
  const ordered = [...events].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const event of ordered) {
    if (event.pull_request_url) evidence.pullRequestUrl = event.pull_request_url;
    if (typeof event.pull_request_number === "number") {
      evidence.pullRequestNumber = event.pull_request_number;
    }
    if (event.preview_url) evidence.previewUrl = event.preview_url;
    const branch = asString(event.metadata?.branch);
    if (branch) evidence.branch = branch;
    const headSha =
      asString(event.metadata?.expectedHeadSha) ?? asString(event.metadata?.observedHeadSha);
    if (headSha) evidence.headSha = headSha;
  }
  return evidence;
}

/**
 * The failure fingerprint, when one is recorded: a structured
 * `metadata.failure.fingerprint`, or the short fingerprint the
 * self-repair no-progress rule embeds in its detail string
 * (`no_progress:<rule>:<12-hex>`). Anything else is not a fingerprint
 * and is reported as absent rather than guessed.
 */
/**
 * Exported for Round 19: the proactive watcher's proven-shape registry
 * keys itself by exactly the fingerprints this extractor recovers from
 * the records, so a shape is "proven" under the same fingerprint the
 * digest would print for the failure. The computation here is unchanged.
 */
export function extractMasonFailureFingerprint(
  errorText: string,
  metadata: Record<string, unknown> | undefined,
): string | null {
  const failure = metadata?.failure;
  if (failure && typeof failure === "object") {
    const fingerprint = asString((failure as Record<string, unknown>).fingerprint);
    if (fingerprint) return fingerprint;
  }
  const noProgress = errorText.match(/no_progress:[^:]+:([0-9a-f]{12})\b/);
  return noProgress ? noProgress[1] : null;
}

/**
 * What was NOT attempted, derived only from the classification markers
 * the self-repair adapters actually record (§1.6.4). Unknown details
 * yield null — the digest never invents a reason.
 */
function deriveNotAttempted(errorText: string): string | null {
  if (errorText.startsWith("pre_existing_on_base:")) {
    return "Fix not attempted in this run — the failure is pre-existing on the base branch.";
  }
  if (errorText.startsWith("validation_not_locally_correctable:")) {
    return "Local correction not attempted — the failure is not locally correctable (external or evidence-related).";
  }
  if (errorText.startsWith("evidence_unavailable:")) {
    return "Remediation not attempted — the CI evidence could not be fetched or bound.";
  }
  return null;
}

interface RunDigestFacts {
  executionId: string;
  events: MasonExecutionLedgerEvent[];
  states: Set<string>;
  terminalState: MasonTerminalState | null;
  finished: boolean;
  evidenceComplete: boolean | null;
  missingStages: MasonLedgerStage[];
  evidence: MasonDigestEvidence;
  validationAttempts: number;
  ciAttempts: number;
  currentState: string;
  terminalAt: string | null;
  terminalEvent: MasonExecutionLedgerEvent | null;
  lastEventAt: string | null;
  waitingKind: "merge_gate" | "approval" | null;
  waitingSince: string | null;
  approvalId: string | null;
}

function terminalLoopState(terminalState: MasonTerminalState | null): string | null {
  switch (terminalState) {
    case "awaiting_founder_approval":
      return "approval_pending";
    case "escalated":
      return "escalated";
    case "failed":
      return "failed";
    case "merged":
      return "merged";
    case "completed":
      return "completed";
    default:
      return null;
  }
}

function deriveRunFacts(
  executionId: string,
  group: MasonExecutionLedgerEvent[],
): RunDigestFacts {
  const states = closedLoopStates(group);
  // Terminal-state derivation mirrors the handler's snapshot
  // reconstruction priority (failed → escalated → approval pause →
  // merged → completed), exactly as summarizeMasonLedgerRuns does.
  const terminalState: MasonTerminalState | null = states.has("failed")
    ? "failed"
    : states.has("escalated")
      ? "escalated"
      : states.has("approval_pending")
        ? "awaiting_founder_approval"
        : states.has("merged")
          ? "merged"
          : states.has("completed")
            ? "completed"
            : null;

  const completeness = evaluateMasonLedgerCompleteness(group, {
    runtimeInvoked:
      states.has("execution_started") || group.some((e) => e.event_type === "policy_evaluated"),
    reachedCi: [...CI_STATES].some((state) => states.has(state)),
  });
  const finished = completeness.terminalRecordPresent;

  const snapshots = group
    .filter((event) => event.operation_type === "mason_closed_loop_snapshot")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const latestSnapshot = snapshots.at(-1);
  // Attempts: the latest snapshot's counters, falling back to counting
  // the correction/remediation states themselves (the same fallback
  // the handler's snapshot reconstruction uses).
  const validationAttempts =
    asAttempts(latestSnapshot?.metadata?.validationAttempts) ||
    group.filter(
      (e) => e.operation_type === "mason_closed_loop" && e.metadata?.state === "correction_running",
    ).length;
  const ciAttempts =
    asAttempts(latestSnapshot?.metadata?.ciAttempts) ||
    group.filter(
      (e) => e.operation_type === "mason_closed_loop" && e.metadata?.state === "remediation_running",
    ).length;

  const loopEvents = group
    .filter((event) => event.operation_type === "mason_closed_loop")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const currentState =
    asString(latestSnapshot?.metadata?.currentState) ??
    (loopEvents.length > 0 ? asString(loopEvents.at(-1)?.metadata?.state) : null) ??
    "objective_received";

  const loopState = terminalLoopState(terminalState);
  const terminalEvent =
    (loopState
      ? [...loopEvents].reverse().find((event) => event.metadata?.state === loopState)
      : undefined) ??
    [...group]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .reverse()
      .find(
        (event) => event.event_type === "execution_completed" || event.event_type === "execution_failed",
      ) ??
    null;

  const waitingEvent = (state: string) =>
    [...loopEvents].reverse().find((event) => event.metadata?.state === state) ?? null;
  const mergeGateEvent = states.has("merge_blocked") ? waitingEvent("merge_blocked") : null;
  const approvalEvent = states.has("approval_pending") ? waitingEvent("approval_pending") : null;
  const waitingKind: RunDigestFacts["waitingKind"] = !finished
    ? mergeGateEvent
      ? "merge_gate"
      : approvalEvent
        ? "approval"
        : null
    : null;

  return {
    executionId,
    events: group,
    states,
    terminalState,
    finished,
    evidenceComplete: finished ? completeness.complete : null,
    missingStages: completeness.missing,
    evidence: extractEvidence(group),
    validationAttempts,
    ciAttempts,
    currentState,
    terminalAt: terminalEvent?.created_at ?? null,
    terminalEvent,
    lastEventAt: group.reduce<string | null>(
      (latest, event) => (latest === null || event.created_at > latest ? event.created_at : latest),
      null,
    ),
    waitingKind,
    waitingSince: (mergeGateEvent ?? approvalEvent)?.created_at ?? null,
    approvalId:
      approvalEvent?.approval_id ??
      [...group].reverse().find((event) => event.approval_id)?.approval_id ??
      null,
  };
}

/**
 * The proactive section (§3.1–3.3). Round 19's watcher will record
 * queued issues and parked fingerprints as ledger events; until those
 * event types exist in the records, both lists are empty by
 * construction. The event-type strings are compared as plain strings
 * because the ledger's event-type union does not carry them yet.
 */
function deriveProactiveSection(
  events: readonly MasonExecutionLedgerEvent[],
): MasonDigestProactiveSection {
  const queued = new Map<string, MasonDigestQueuedIssue>();
  const parked = new Map<string, MasonDigestParkedFingerprint>();

  for (const event of events) {
    const eventType: string = event.event_type;
    if (eventType === "proactive_issue_queued") {
      const fingerprint = asString(event.metadata?.fingerprint);
      if (!fingerprint) continue;
      const existing = queued.get(fingerprint);
      if (existing) {
        existing.occurrences += 1;
        if (event.created_at < existing.firstSeenAt) existing.firstSeenAt = event.created_at;
        if (event.created_at > existing.lastSeenAt) existing.lastSeenAt = event.created_at;
      } else {
        queued.set(fingerprint, {
          fingerprint,
          reason: asString(event.metadata?.reason) ?? event.summary,
          firstSeenAt: event.created_at,
          lastSeenAt: event.created_at,
          occurrences: 1,
        });
      }
    } else if (eventType === "fingerprint_parked") {
      const fingerprint = asString(event.metadata?.fingerprint);
      if (!fingerprint) continue;
      const existing = parked.get(fingerprint);
      if (existing) {
        if (!existing.executionIds.includes(event.execution_id)) {
          existing.executionIds.push(event.execution_id);
        }
        if (event.created_at > existing.parkedAt) existing.parkedAt = event.created_at;
      } else {
        parked.set(fingerprint, {
          fingerprint,
          attempts: asAttempts(event.metadata?.attempts),
          parkedAt: event.created_at,
          executionIds: [event.execution_id],
        });
      }
    }
  }

  return {
    queuedIssues: [...queued.values()].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt)),
    parkedFingerprints: [...parked.values()].sort((a, b) => b.parkedAt.localeCompare(a.parkedAt)),
  };
}

export function computeMasonDigest(input: MasonDigestInput): MasonDigest {
  const windowHours = input.windowHours ?? 24;
  const budgets = input.budgets ?? MASON_DIGEST_DEFAULT_BUDGETS;
  const endMs = Date.parse(input.now);
  const startMs = endMs - windowHours * 3_600_000;
  const inWindow = (iso: string | null): boolean => {
    if (iso === null) return false;
    const at = Date.parse(iso);
    return Number.isFinite(at) && at >= startMs && at <= endMs;
  };

  const byExecution = new Map<string, MasonExecutionLedgerEvent[]>();
  for (const event of input.events) {
    const group = byExecution.get(event.execution_id);
    if (group) group.push(event);
    else byExecution.set(event.execution_id, [event]);
  }
  const runs = [...byExecution.entries()].map(([executionId, group]) =>
    deriveRunFacts(executionId, group),
  );

  // Completed fixes (§3.4 / §1.6.3): terminal success in the window,
  // evidence links inline, incomplete evidence flagged — not hidden.
  const completed: MasonDigestCompletedFix[] = runs
    .filter(
      (run) =>
        run.finished &&
        (run.terminalState === "completed" || run.terminalState === "merged") &&
        inWindow(run.terminalAt),
    )
    .map((run) => ({
      executionId: run.executionId,
      terminalState: run.terminalState as "completed" | "merged",
      completedAt: run.terminalAt as string,
      evidence: run.evidence,
      evidenceComplete: run.evidenceComplete === true,
      missingStages: run.missingStages,
    }))
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt));

  // Waiting on the Founder (§1.6.2): the merge gate and approval
  // payloads — the Founder's to-do list, nothing else mixed in.
  const waitingOnFounder: MasonDigestWaitingItem[] = [];
  const payloadCoveredExecutions = new Set<string>();
  for (const run of runs) {
    if (run.waitingKind === "merge_gate") {
      waitingOnFounder.push({
        kind: "merge_gate",
        executionId: run.executionId,
        since: run.waitingSince,
        evidence: run.evidence,
      });
    }
  }
  const runByApprovalId = new Map<string, RunDigestFacts>();
  for (const run of runs) {
    if (run.approvalId) runByApprovalId.set(run.approvalId, run);
  }
  for (const approval of input.pendingApprovals) {
    if (approval.agent !== "mason") continue;
    const run = runByApprovalId.get(approval.approvalId) ?? null;
    if (run) payloadCoveredExecutions.add(run.executionId);
    waitingOnFounder.push({
      kind: "approval",
      executionId: run?.executionId ?? null,
      approvalId: approval.approvalId,
      action: approval.action,
      createdAt: approval.createdAt,
      expiresAt: approval.expiresAt,
    });
  }
  // A run paused on an approval whose payload is no longer pending in
  // the records still belongs on the list — surfaced from the ledger
  // rather than dropped.
  for (const run of runs) {
    if (
      run.waitingKind === "approval" &&
      !payloadCoveredExecutions.has(run.executionId) &&
      run.waitingSince !== null
    ) {
      waitingOnFounder.push({
        kind: "approval",
        executionId: run.executionId,
        approvalId: run.approvalId,
        action: null,
        createdAt: run.waitingSince,
        expiresAt: null,
      });
    }
  }

  // In flight (§1.6.1): open runs that are neither finished nor parked
  // on the Founder, with correction attempts used / remaining.
  const inFlight: MasonDigestInFlightRun[] = runs
    .filter((run) => !run.finished && run.waitingKind === null)
    .map((run) => ({
      executionId: run.executionId,
      currentState: run.currentState,
      validationAttemptsUsed: run.validationAttempts,
      validationAttemptsRemaining: Math.max(
        0,
        budgets.maxValidationCorrectionAttempts - run.validationAttempts,
      ),
      ciAttemptsUsed: run.ciAttempts,
      ciAttemptsRemaining: Math.max(0, budgets.maxCiRemediationAttempts - run.ciAttempts),
      lastEventAt: run.lastEventAt,
    }))
    .sort((a, b) => (b.lastEventAt ?? "").localeCompare(a.lastEventAt ?? ""));

  // Escalations (§1.6.4): terminal escalated/failed runs in the window,
  // with the exact recorded error text.
  const escalations: MasonDigestEscalation[] = runs
    .filter(
      (run) =>
        run.finished &&
        (run.terminalState === "escalated" || run.terminalState === "failed") &&
        inWindow(run.terminalAt),
    )
    .map((run) => {
      const errorText = run.terminalEvent?.summary ?? run.terminalState ?? "escalated";
      return {
        executionId: run.executionId,
        terminalState: run.terminalState as "escalated" | "failed",
        errorText,
        fingerprint: run.terminalEvent
          ? extractMasonFailureFingerprint(errorText, run.terminalEvent.metadata)
          : null,
        validationAttempts: run.validationAttempts,
        ciAttempts: run.ciAttempts,
        notAttempted: deriveNotAttempted(errorText),
        at: run.terminalAt as string,
      };
    })
    .sort((a, b) => b.at.localeCompare(a.at));

  const proactive = deriveProactiveSection(input.events);

  // Immediate notices (Decision 5): only what must not wait for the
  // digest — an escalation on a Founder work order, a parked
  // fingerprint, or a severe never-touch finding recorded as such.
  const immediateNotices: MasonDigestImmediateNotice[] = [];
  for (const escalation of escalations) {
    immediateNotices.push({
      kind: "founder_work_order_escalation",
      executionId: escalation.executionId,
      fingerprint: escalation.fingerprint,
      detail: escalation.errorText,
      at: escalation.at,
    });
  }
  for (const parkedItem of proactive.parkedFingerprints) {
    immediateNotices.push({
      kind: "parked_fingerprint",
      executionId: parkedItem.executionIds[0] ?? null,
      fingerprint: parkedItem.fingerprint,
      detail: `Fingerprint parked after ${parkedItem.attempts} failed attempts — no further automatic attempts until the Founder clears it.`,
      at: parkedItem.parkedAt,
    });
  }
  for (const event of input.events) {
    if (
      event.failure_classification !== null &&
      /never[_-]touch/i.test(event.failure_classification) &&
      inWindow(event.created_at)
    ) {
      immediateNotices.push({
        kind: "severe_never_touch_finding",
        executionId: event.execution_id,
        fingerprint: extractMasonFailureFingerprint(event.summary, event.metadata),
        detail: event.summary,
        at: event.created_at,
      });
    }
  }
  immediateNotices.sort((a, b) => b.at.localeCompare(a.at));

  return {
    generatedAt: input.now,
    window: {
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      hours: windowHours,
    },
    autonomy: input.autonomy,
    completed,
    inFlight,
    waitingOnFounder,
    escalations,
    proactive,
    immediateNotices,
    counts: {
      completed: completed.length,
      inFlight: inFlight.length,
      waitingOnFounder: waitingOnFounder.length,
      escalations: escalations.length,
      queuedIssues: proactive.queuedIssues.length,
      parkedFingerprints: proactive.parkedFingerprints.length,
      immediateNotices: immediateNotices.length,
    },
  };
}
