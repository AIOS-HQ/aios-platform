import { describe, expect, it } from "vitest";
import type { MasonExecutionLedgerEvent } from "@/lib/harmony/code/mason-ledger";
import {
  computeMasonDigest,
  type MasonDigestInput,
  type MasonDigestPendingApproval,
} from "@/lib/harmony/autonomy/mason-digest";

/**
 * Round 20 — the Mason daily digest (design §3.4).
 *
 * The digest is computed from records only, so these tests feed it
 * crafted ledger rows and approval payloads and pin the bucketing:
 * window filtering, completed vs in-flight vs waiting vs escalated,
 * §1.5 evidence extraction and completeness flagging, Decision 5
 * immediate-notice selection, and the proactive sections staying
 * honestly empty until Round 19 gives them a source.
 */

const NOW = "2026-12-30T12:00:00.000Z";
const IN_WINDOW = "2026-12-30T08:00:00.000Z";
const OUT_OF_WINDOW = "2026-12-28T08:00:00.000Z";

let seq = 0;
function ledgerEvent(partial: Partial<MasonExecutionLedgerEvent>): MasonExecutionLedgerEvent {
  seq += 1;
  return {
    id: `evt-${seq}`,
    execution_id: "exec-1",
    user_id: "founder-1",
    company_id: "co-1",
    agent: "mason",
    event_type: "execution_started",
    runtime_state: null,
    operation_type: null,
    connector_id: null,
    target_resource: null,
    approval_id: null,
    pull_request_number: null,
    pull_request_url: null,
    preview_url: null,
    validation_ref: null,
    rollback_ref: null,
    result_status: "ok",
    failure_classification: null,
    summary: "",
    metadata: {},
    idempotency_key: `key-${seq}`,
    created_at: IN_WINDOW,
    ...partial,
  } as MasonExecutionLedgerEvent;
}

function loopEvent(
  executionId: string,
  state: string,
  at: string,
  detail?: string,
): MasonExecutionLedgerEvent {
  return ledgerEvent({
    execution_id: executionId,
    event_type:
      state === "completed"
        ? "execution_completed"
        : state === "failed" || state === "escalated" || state === "ci_failed"
          ? "execution_failed"
          : state === "execution_started"
            ? "execution_started"
            : "connector_operation_completed",
    runtime_state: state,
    operation_type: "mason_closed_loop",
    result_status:
      state === "failed" || state === "escalated" || state === "ci_failed"
        ? "failed"
        : state === "approval_pending" || state === "merge_blocked" || state === "ci_pending"
          ? "blocked"
          : "ok",
    summary: detail ?? state,
    metadata: { state },
    created_at: at,
  });
}

function snapshotEvent(
  executionId: string,
  at: string,
  snapshot: { currentState: string; validationAttempts: number; ciAttempts: number },
): MasonExecutionLedgerEvent {
  return ledgerEvent({
    execution_id: executionId,
    event_type: "reporting_completed",
    runtime_state: snapshot.currentState,
    operation_type: "mason_closed_loop_snapshot",
    summary: "mason_closed_loop_snapshot_saved",
    metadata: { ...snapshot, completedStates: [], unresolvedGate: false },
    created_at: at,
  });
}

function completedRun(executionId: string, at: string): MasonExecutionLedgerEvent[] {
  return [
    ledgerEvent({ execution_id: executionId, event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: at }),
    ledgerEvent({ execution_id: executionId, event_type: "policy_evaluated", runtime_state: "ready", operation_type: "autonomy_policy", created_at: at }),
    loopEvent(executionId, "execution_started", at),
    loopEvent(executionId, "ci_passed", at),
    loopEvent(executionId, "completed", at),
  ];
}

function digestInput(partial: Partial<MasonDigestInput>): MasonDigestInput {
  return {
    events: [],
    pendingApprovals: [],
    autonomy: { mode: "bounded", killSwitch: false, lockdown: false, standingDirectiveActive: true },
    now: NOW,
    ...partial,
  };
}

describe("Round 20 — Mason daily digest", () => {
  it("buckets a completed run in the window with its evidence links and a clean completeness verdict", () => {
    const events = [
      ...completedRun("exec-done", IN_WINDOW),
      ledgerEvent({
        execution_id: "exec-done",
        event_type: "connector_operation_completed",
        operation_type: "github.pull_request",
        pull_request_number: 581,
        pull_request_url: "https://github.com/AIOS-HQ/aios-platform/pull/581",
        preview_url: "https://preview.example.test/pr-581",
        metadata: { branch: "mason/fix-digest", expectedHeadSha: "abc123def456" },
        created_at: IN_WINDOW,
      }),
    ];
    const digest = computeMasonDigest(digestInput({ events }));
    expect(digest.window).toMatchObject({ start: "2026-12-29T12:00:00.000Z", end: NOW, hours: 24 });
    expect(digest.counts.completed).toBe(1);
    expect(digest.completed[0]).toMatchObject({
      executionId: "exec-done",
      terminalState: "completed",
      completedAt: IN_WINDOW,
      evidenceComplete: true,
      missingStages: [],
      evidence: {
        pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/581",
        pullRequestNumber: 581,
        branch: "mason/fix-digest",
        headSha: "abc123def456",
        previewUrl: "https://preview.example.test/pr-581",
      },
    });
    expect(digest.inFlight).toHaveLength(0);
    expect(digest.escalations).toHaveLength(0);
  });

  it("excludes completions older than the window, and honours a custom window", () => {
    const events = completedRun("exec-old", OUT_OF_WINDOW);
    expect(computeMasonDigest(digestInput({ events })).completed).toHaveLength(0);

    const recent = completedRun("exec-recent", "2026-12-30T10:00:00.000Z");
    expect(computeMasonDigest(digestInput({ events: recent })).completed).toHaveLength(1);
    expect(
      computeMasonDigest(digestInput({ events: recent, windowHours: 1 })).completed,
    ).toHaveLength(0);
  });

  it("flags an evidence-incomplete completion instead of counting it as a clean success", () => {
    const events = completedRun("exec-gaps", IN_WINDOW).filter(
      (event) => event.event_type !== "policy_evaluated",
    );
    const digest = computeMasonDigest(digestInput({ events }));
    expect(digest.completed).toHaveLength(1);
    expect(digest.completed[0].evidenceComplete).toBe(false);
    expect(digest.completed[0].missingStages).toContain("policy");
  });

  it("reports an in-flight run with correction attempts used and remaining from the live budgets", () => {
    const events = [
      ledgerEvent({ execution_id: "exec-flying", event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: IN_WINDOW }),
      loopEvent("exec-flying", "execution_started", IN_WINDOW),
      loopEvent("exec-flying", "correction_running", IN_WINDOW),
      snapshotEvent("exec-flying", IN_WINDOW, {
        currentState: "correction_running",
        validationAttempts: 1,
        ciAttempts: 3,
      }),
    ];
    const digest = computeMasonDigest(digestInput({ events }));
    expect(digest.inFlight).toHaveLength(1);
    expect(digest.inFlight[0]).toMatchObject({
      executionId: "exec-flying",
      currentState: "correction_running",
      validationAttemptsUsed: 1,
      validationAttemptsRemaining: 2,
      ciAttemptsUsed: 3,
      ciAttemptsRemaining: 0,
    });
    expect(digest.waitingOnFounder).toHaveLength(0);
  });

  it("puts a merge-gate run on the Founder's waiting list, not in flight", () => {
    const events = [
      ledgerEvent({ execution_id: "exec-gate", event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: IN_WINDOW }),
      loopEvent("exec-gate", "execution_started", IN_WINDOW),
      loopEvent("exec-gate", "ci_passed", IN_WINDOW),
      loopEvent("exec-gate", "merge_blocked", IN_WINDOW, "founder_merge_authorization_required"),
    ];
    const digest = computeMasonDigest(digestInput({ events }));
    expect(digest.inFlight).toHaveLength(0);
    expect(digest.waitingOnFounder).toHaveLength(1);
    expect(digest.waitingOnFounder[0]).toMatchObject({ kind: "merge_gate", executionId: "exec-gate" });
  });

  it("lists pending Mason approval payloads once, linked to their run, and ignores other agents", () => {
    const events = [
      ledgerEvent({ execution_id: "exec-paused", event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: IN_WINDOW }),
      loopEvent("exec-paused", "execution_started", IN_WINDOW),
      ledgerEvent({
        execution_id: "exec-paused",
        event_type: "reporting_completed",
        runtime_state: "approval_pending",
        operation_type: "mason_closed_loop",
        result_status: "blocked",
        summary: "approval_pending",
        metadata: { state: "approval_pending" },
        approval_id: "appr-1",
        created_at: IN_WINDOW,
      }),
      // A second paused run whose payload is no longer pending in the
      // records: still the Founder's business, surfaced from the ledger.
      loopEvent("exec-paused-orphan", "execution_started", IN_WINDOW),
      loopEvent("exec-paused-orphan", "approval_pending", IN_WINDOW),
    ];
    const pendingApprovals: MasonDigestPendingApproval[] = [
      { approvalId: "appr-1", agent: "mason", action: "commit_file", createdAt: IN_WINDOW, expiresAt: "2026-12-31T08:00:00.000Z" },
      { approvalId: "appr-2", agent: "catalyst", action: "publish_post", createdAt: IN_WINDOW, expiresAt: "2026-12-31T08:00:00.000Z" },
    ];
    const digest = computeMasonDigest(digestInput({ events, pendingApprovals }));
    const approvals = digest.waitingOnFounder.filter((item) => item.kind === "approval");
    expect(approvals).toHaveLength(2);
    expect(approvals).toContainEqual(
      expect.objectContaining({ kind: "approval", approvalId: "appr-1", executionId: "exec-paused", action: "commit_file" }),
    );
    expect(approvals).toContainEqual(
      expect.objectContaining({ kind: "approval", approvalId: null, executionId: "exec-paused-orphan" }),
    );
    expect(digest.inFlight).toHaveLength(0);
  });

  it("carries the exact error text, fingerprint and not-attempted reason on escalations, and selects them for immediate notice", () => {
    const events = [
      ledgerEvent({ execution_id: "exec-esc", event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: IN_WINDOW }),
      loopEvent("exec-esc", "execution_started", IN_WINDOW),
      loopEvent("exec-esc", "correction_running", IN_WINDOW),
      loopEvent("exec-esc", "escalated", IN_WINDOW, "no_progress:same_validation_failure_after_correction:abcdef012345"),
      ledgerEvent({ execution_id: "exec-pre", event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: IN_WINDOW }),
      loopEvent("exec-pre", "execution_started", IN_WINDOW),
      loopEvent("exec-pre", "escalated", IN_WINDOW, "pre_existing_on_base:Typecheck"),
      loopEvent("exec-ext", "execution_started", IN_WINDOW),
      loopEvent("exec-ext", "failed", IN_WINDOW, "validation_not_locally_correctable:ci_evidence_unavailable"),
    ];
    const digest = computeMasonDigest(digestInput({ events }));
    expect(digest.escalations).toHaveLength(3);
    const byId = new Map(digest.escalations.map((e) => [e.executionId, e]));
    expect(byId.get("exec-esc")).toMatchObject({
      errorText: "no_progress:same_validation_failure_after_correction:abcdef012345",
      fingerprint: "abcdef012345",
      validationAttempts: 1,
      notAttempted: null,
    });
    expect(byId.get("exec-pre")?.notAttempted).toContain("pre-existing on the base branch");
    expect(byId.get("exec-ext")?.notAttempted).toContain("not attempted");

    const notices = digest.immediateNotices.filter(
      (notice) => notice.kind === "founder_work_order_escalation",
    );
    expect(notices).toHaveLength(3);
    expect(notices.map((n) => n.executionId)).toEqual(
      expect.arrayContaining(["exec-esc", "exec-pre", "exec-ext"]),
    );
  });

  it("keeps out-of-window escalations out of the digest and out of the immediate notices", () => {
    const events = [
      loopEvent("exec-old-esc", "execution_started", OUT_OF_WINDOW),
      loopEvent("exec-old-esc", "escalated", OUT_OF_WINDOW, "validation_retries_exhausted"),
    ];
    const digest = computeMasonDigest(digestInput({ events }));
    expect(digest.escalations).toHaveLength(0);
    expect(digest.immediateNotices).toHaveLength(0);
  });

  it("surfaces a severe never-touch finding recorded in the ledger as an immediate notice", () => {
    const events = [
      ledgerEvent({
        execution_id: "exec-watch",
        event_type: "execution_failed",
        result_status: "failed",
        failure_classification: "never_touch_finding",
        summary: "Failing check guards a safety rule — not weakened.",
        created_at: IN_WINDOW,
      }),
    ];
    const digest = computeMasonDigest(digestInput({ events }));
    expect(digest.immediateNotices).toContainEqual(
      expect.objectContaining({
        kind: "severe_never_touch_finding",
        executionId: "exec-watch",
        detail: "Failing check guards a safety rule — not weakened.",
      }),
    );
  });

  it("computes the proactive section from Round 19 event types when they exist in the records", () => {
    const events = [
      ledgerEvent({
        execution_id: "exec-proactive-1",
        event_type: "proactive_issue_queued" as MasonExecutionLedgerEvent["event_type"],
        summary: "Recurring ledger constraint error",
        metadata: { fingerprint: "fp-queued-1", reason: "first_of_its_kind" },
        created_at: IN_WINDOW,
      }),
      ledgerEvent({
        execution_id: "exec-proactive-2",
        event_type: "fingerprint_parked" as MasonExecutionLedgerEvent["event_type"],
        summary: "Parked by the fails-twice rule",
        metadata: { fingerprint: "fp-parked-1", attempts: 2 },
        created_at: IN_WINDOW,
      }),
    ];
    const digest = computeMasonDigest(digestInput({ events }));
    expect(digest.proactive.queuedIssues).toEqual([
      expect.objectContaining({ fingerprint: "fp-queued-1", reason: "first_of_its_kind", occurrences: 1 }),
    ]);
    expect(digest.proactive.parkedFingerprints).toEqual([
      expect.objectContaining({ fingerprint: "fp-parked-1", attempts: 2, executionIds: ["exec-proactive-2"] }),
    ]);
    expect(digest.immediateNotices).toContainEqual(
      expect.objectContaining({ kind: "parked_fingerprint", fingerprint: "fp-parked-1" }),
    );
  });

  it("returns the honest empty digest when there are no records at all", () => {
    const digest = computeMasonDigest(digestInput({}));
    expect(digest.completed).toEqual([]);
    expect(digest.inFlight).toEqual([]);
    expect(digest.waitingOnFounder).toEqual([]);
    expect(digest.escalations).toEqual([]);
    expect(digest.proactive).toEqual({ queuedIssues: [], parkedFingerprints: [] });
    expect(digest.immediateNotices).toEqual([]);
    expect(digest.counts).toEqual({
      completed: 0,
      inFlight: 0,
      waitingOnFounder: 0,
      escalations: 0,
      queuedIssues: 0,
      parkedFingerprints: 0,
      immediateNotices: 0,
    });
    expect(digest.autonomy.standingDirectiveActive).toBe(true);
  });
});
