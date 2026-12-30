/**
 * Mason execution-ledger completeness (Round 18, design §1.5).
 *
 * Round 15 made the ledger log-and-continue: a failed audit write no
 * longer kills a run. The compensating control is this check — the
 * expected event sequence for a run (intake → policy → execution → CI →
 * terminal record) is verified against `mason_execution_events`, and a
 * run with gaps is flagged evidence-incomplete, never silently counted
 * as a clean success. The handler runs it as part of final-report
 * assembly; Oversight derives the same verdicts from the same records
 * via `summarizeMasonLedgerRuns`, so the flag the Founder sees is the
 * flag the run was reported with.
 *
 * Pure functions over ledger rows: no I/O, no fabrication — a stage is
 * present only when a real event evidences it.
 */

import type { MasonExecutionLedgerEvent } from "@/lib/harmony/code/mason-ledger";
import type { MasonTerminalState } from "@/lib/workforce/mason-closed-loop";

export type MasonLedgerStage = "intake" | "policy" | "execution" | "ci" | "terminal";

export interface MasonLedgerCompleteness {
  complete: boolean;
  missing: MasonLedgerStage[];
  terminalRecordPresent: boolean;
}

const CI_STATES: ReadonlySet<string> = new Set(["ci_pending", "ci_passed", "ci_failed"]);

/** The closed-loop states a run's ledger rows evidence (metadata.state). */
function closedLoopStates(events: readonly MasonExecutionLedgerEvent[]): Set<string> {
  const states = new Set<string>();
  for (const event of events) {
    if (event.operation_type === "mason_closed_loop" && typeof event.metadata?.state === "string") {
      states.add(event.metadata.state);
    }
  }
  return states;
}

function hasTerminalRecord(
  events: readonly MasonExecutionLedgerEvent[],
  states: ReadonlySet<string>,
): boolean {
  if (states.has("completed")) return true;
  return events.some(
    (event) =>
      event.runtime_state === "completed" ||
      event.event_type === "execution_completed" ||
      event.event_type === "execution_failed",
  );
}

/**
 * Verify one run's ledger against the stages its execution should have
 * produced. `runtimeInvoked` gates the policy/execution expectations (a
 * run the runtime never ran — a snapshot restore, a pre-dispatch halt —
 * owes no policy or execution record); `reachedCi` gates the CI stage.
 * The intake and terminal records are always owed by a run that entered
 * the closed loop.
 */
export function evaluateMasonLedgerCompleteness(
  events: readonly MasonExecutionLedgerEvent[],
  expectations: { runtimeInvoked: boolean; reachedCi: boolean },
): MasonLedgerCompleteness {
  const states = closedLoopStates(events);

  const hasIntake =
    states.has("objective_received") ||
    events.some(
      (event) => event.event_type === "intake_received" || event.runtime_state === "objective_received",
    );
  const hasPolicy = events.some((event) => event.event_type === "policy_evaluated");
  const hasExecution =
    states.has("execution_started") || events.some((event) => event.runtime_state === "execution_started");
  const hasCi =
    [...CI_STATES].some((state) => states.has(state)) ||
    events.some((event) => event.runtime_state !== null && CI_STATES.has(event.runtime_state));
  const terminalRecordPresent = hasTerminalRecord(events, states);

  const missing: MasonLedgerStage[] = [];
  if (!hasIntake) missing.push("intake");
  if (expectations.runtimeInvoked && !hasPolicy) missing.push("policy");
  if (expectations.runtimeInvoked && !hasExecution) missing.push("execution");
  if (expectations.reachedCi && !hasCi) missing.push("ci");
  if (!terminalRecordPresent) missing.push("terminal");

  return { complete: missing.length === 0, missing, terminalRecordPresent };
}

export interface MasonRunSummary {
  executionId: string;
  terminalState: MasonTerminalState | null;
  /** Parked where only the Founder can move it: an approval pause or the merge gate. */
  waitingOnFounder: boolean;
  /** A terminal ledger record exists — the run's loop pass has ended. */
  finished: boolean;
  /** Null while the run is unfinished: completeness is judged only at the end. */
  evidenceComplete: boolean | null;
  missing: MasonLedgerStage[];
  validationAttempts: number;
  ciAttempts: number;
  lastEventAt: string | null;
}

export interface MasonLedgerRunSummary {
  runs: MasonRunSummary[];
  running: number;
  waitingOnFounder: number;
  finished: number;
  evidenceIncomplete: number;
}

/**
 * Derive per-run Oversight summaries from raw ledger rows (design §1.6:
 * computed from records, never from Mason's narrative). Terminal-state
 * derivation mirrors the handler's snapshot reconstruction priority
 * (failed → escalated → approval pause → merged → completed).
 */
export function summarizeMasonLedgerRuns(
  events: readonly MasonExecutionLedgerEvent[],
  limit = 5,
): MasonLedgerRunSummary {
  const byExecution = new Map<string, MasonExecutionLedgerEvent[]>();
  for (const event of events) {
    const group = byExecution.get(event.execution_id);
    if (group) group.push(event);
    else byExecution.set(event.execution_id, [event]);
  }

  const summaries: MasonRunSummary[] = [];
  for (const [executionId, group] of byExecution) {
    const states = closedLoopStates(group);
    const completeness = evaluateMasonLedgerCompleteness(group, {
      runtimeInvoked: states.has("execution_started") || group.some((e) => e.event_type === "policy_evaluated"),
      reachedCi: [...CI_STATES].some((state) => states.has(state)),
    });
    const finished = completeness.terminalRecordPresent;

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

    const snapshots = group
      .filter((event) => event.operation_type === "mason_closed_loop_snapshot")
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    const latestSnapshot = snapshots.at(-1);
    const attempts = (value: unknown): number =>
      typeof value === "number" && Number.isFinite(value) ? value : 0;

    summaries.push({
      executionId,
      terminalState,
      waitingOnFounder: states.has("approval_pending") || states.has("merge_blocked"),
      finished,
      evidenceComplete: finished ? completeness.complete : null,
      missing: completeness.missing,
      validationAttempts: attempts(latestSnapshot?.metadata?.validationAttempts),
      ciAttempts: attempts(latestSnapshot?.metadata?.ciAttempts),
      lastEventAt: group.reduce<string | null>(
        (latest, event) => (latest === null || event.created_at > latest ? event.created_at : latest),
        null,
      ),
    });
  }

  summaries.sort((a, b) => (b.lastEventAt ?? "").localeCompare(a.lastEventAt ?? ""));

  return {
    runs: summaries.slice(0, limit),
    running: summaries.filter((run) => !run.finished).length,
    waitingOnFounder: summaries.filter((run) => run.waitingOnFounder).length,
    finished: summaries.filter((run) => run.finished).length,
    evidenceIncomplete: summaries.filter((run) => run.evidenceComplete === false).length,
  };
}
