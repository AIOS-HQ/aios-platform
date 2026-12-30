import { describe, expect, it } from "vitest";
import type { MasonExecutionLedgerEvent } from "@/lib/harmony/code/mason-ledger";
import {
  computeMasonDigest,
  extractMasonFailureFingerprint,
  type MasonDigestInput,
} from "@/lib/harmony/autonomy/mason-digest";
import {
  buildFingerprintClearedPayload,
  buildFingerprintParkedPayloads,
  buildProactiveDispatchPayload,
  buildProactiveNeverTouchPayload,
  buildProactiveQueuedPayload,
  classifyProactiveSighting,
  compareWorkPriority,
  countProactiveDispatches,
  deriveProactiveIssueStates,
  deriveProvenShapes,
  normalizeProactiveSignature,
  planProactiveDispatches,
  proactiveFingerprint,
  proactiveIssueExecutionId,
  PROACTIVE_PLATFORM_REPOSITORY,
  type ProactiveIssueState,
  type ProactiveLedgerPayload,
  type ProactiveSighting,
} from "@/lib/harmony/autonomy/mason-proactive";

/**
 * Round 19 — the Mason proactive loop (design §3, Theatre C).
 *
 * The watcher core is pure over records, so these tests feed it
 * crafted ledger rows and sightings and pin the conservative v1
 * posture: the proven-shape registry starts empty and is earned only
 * by green, evidence-complete landings; every §3.2 bucket rule fires
 * in order; a fingerprint parks after exactly two failed attempts and
 * stays parked until a Founder clear; the daily cap queues rather
 * than drops; Founder work always outranks proactive work; and the
 * records the watcher writes are exactly the records the Round 20
 * digest consumes (asserted by running the real digest over them).
 */

const T1 = "2026-12-30T08:00:00.000Z";
const T2 = "2026-12-30T09:00:00.000Z";
const T3 = "2026-12-30T10:00:00.000Z";
const T4 = "2026-12-30T11:00:00.000Z";
const NOW = "2026-12-30T12:00:00.000Z";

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
    created_at: T1,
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

/** A run that recorded a failure fingerprint, then landed green with
 * complete evidence — the only thing that proves a shape. */
function landedRunWithFingerprint(
  executionId: string,
  at: string,
  fingerprint: string,
): MasonExecutionLedgerEvent[] {
  return [
    ledgerEvent({ execution_id: executionId, event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: at }),
    ledgerEvent({ execution_id: executionId, event_type: "policy_evaluated", runtime_state: "ready", operation_type: "autonomy_policy", created_at: at }),
    loopEvent(executionId, "execution_started", at),
    ledgerEvent({
      execution_id: executionId,
      event_type: "connector_operation_failed",
      operation_type: "mason_closed_loop",
      result_status: "failed",
      summary: `CI failed: ${fingerprint}`,
      metadata: { state: "ci_failed", failure: { fingerprint } },
      created_at: at,
    }),
    loopEvent(executionId, "ci_passed", at),
    loopEvent(executionId, "completed", at),
  ];
}

/** A run that reached the merge gate: CI green, gate marker recorded,
 * terminal escalated-by-design — a landed fix, not a failure. */
function mergeGateRunWithFingerprint(
  executionId: string,
  at: string,
  fingerprint: string,
): MasonExecutionLedgerEvent[] {
  return [
    ledgerEvent({ execution_id: executionId, event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: at }),
    ledgerEvent({ execution_id: executionId, event_type: "policy_evaluated", runtime_state: "ready", operation_type: "autonomy_policy", created_at: at }),
    loopEvent(executionId, "execution_started", at),
    ledgerEvent({
      execution_id: executionId,
      event_type: "connector_operation_failed",
      operation_type: "mason_closed_loop",
      result_status: "failed",
      summary: `CI failed: ${fingerprint}`,
      metadata: { state: "ci_failed", failure: { fingerprint } },
      created_at: at,
    }),
    loopEvent(executionId, "ci_passed", at),
    loopEvent(executionId, "merge_blocked", at, "founder_merge_authorization_required"),
    loopEvent(executionId, "escalated", at, "founder_merge_authorization_required"),
  ];
}

function failedRun(executionId: string, at: string): MasonExecutionLedgerEvent[] {
  return [
    ledgerEvent({ execution_id: executionId, event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: at }),
    loopEvent(executionId, "execution_started", at),
    loopEvent(executionId, "escalated", at, "budget_exhausted: required checks still failing"),
  ];
}

function inFlightRun(executionId: string, at: string): MasonExecutionLedgerEvent[] {
  return [
    ledgerEvent({ execution_id: executionId, event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: at }),
    loopEvent(executionId, "execution_started", at),
  ];
}

function payloadEvent(
  fingerprint: string,
  payload: ProactiveLedgerPayload,
  at: string,
): MasonExecutionLedgerEvent {
  return ledgerEvent({
    execution_id: payload.executionIdOverride ?? proactiveIssueExecutionId(fingerprint),
    event_type: payload.eventType,
    operation_type: "mason_proactive_watch",
    result_status: payload.resultStatus,
    failure_classification: payload.failureClassification,
    summary: payload.summary,
    metadata: payload.metadata,
    created_at: at,
  });
}

function sighting(partial: Partial<ProactiveSighting>): ProactiveSighting {
  return {
    source: "ledger",
    signature: "plan-ready-constraint",
    location: PROACTIVE_PLATFORM_REPOSITORY,
    title: "Recurring failure",
    detail: "detail",
    evidenceRef: "ev-1",
    risk: "low",
    diagnosable: true,
    fixKind: "code",
    repository: PROACTIVE_PLATFORM_REPOSITORY,
    expectedPaths: ["src/lib/harmony/example.ts"],
    customerVisibleBehavior: false,
    requiresSignatureAct: false,
    touchesCredentialMaterial: false,
    airbidScope: false,
    endpointRemediation: false,
    guardCheck: false,
    ...partial,
  };
}

const NO_PROOF: ReadonlySet<string> = new Set();

describe("Round 19 — fingerprints and normalisation", () => {
  it("produces the same fingerprint across instance noise (uuids, timestamps, case, whitespace)", () => {
    const a = proactiveFingerprint(
      "Constraint 23505 violated for run 3f47c2d0-1111-4222-8333-444455556666 at 2026-12-29T03:34:39Z",
      "AIOS-HQ/aios-platform",
    );
    const b = proactiveFingerprint(
      "constraint 23505 violated for run 9b47c2d0-aaaa-4bbb-8ccc-ddddeeeeffff at 2026-12-30T10:11:12Z",
      "aios-hq/aios-platform",
    );
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-z0-9-]+@[a-z0-9-]+#[0-9a-f]{12}$/);
  });

  it("separates fingerprints by location and by signature", () => {
    const base = proactiveFingerprint("ci_timeout", "AIOS-HQ/aios-platform");
    expect(proactiveFingerprint("ci_timeout", "AIOS-HQ/other-repo")).not.toBe(base);
    expect(proactiveFingerprint("ci_failure", "AIOS-HQ/aios-platform")).not.toBe(base);
  });

  it("passes the platform's existing fingerprint currency through normalisation", () => {
    expect(normalizeProactiveSignature("Build:failure|Test:failure")).toBe(
      "build:failure|test:failure",
    );
    expect(normalizeProactiveSignature("  a1b2c3d4e5f6  ")).toBe("a1b2c3d4e5f6");
  });

  it("keys the registry by the digest's own fingerprint extraction", () => {
    // The digest recovers fingerprints from structured metadata or the
    // no-progress detail pattern; the registry must use the same rule.
    expect(
      extractMasonFailureFingerprint("anything", { failure: { fingerprint: "sig-structured" } }),
    ).toBe("sig-structured");
    expect(
      extractMasonFailureFingerprint("no_progress:same_failure_after_correction:a1b2c3d4e5f6", {}),
    ).toBe("a1b2c3d4e5f6");
    const events = landedRunWithFingerprint("exec-proof", T1, "sig-structured");
    const registry = deriveProvenShapes(events);
    expect(registry.has(proactiveFingerprint("sig-structured", PROACTIVE_PLATFORM_REPOSITORY))).toBe(
      true,
    );
  });
});

describe("Round 19 — proven-shape registry", () => {
  it("starts empty: no records, no shapes", () => {
    expect(deriveProvenShapes([]).size).toBe(0);
  });

  it("is not earned by a run that only failed with the fingerprint", () => {
    const events = [
      ledgerEvent({ execution_id: "exec-fail", event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: T1 }),
      loopEvent("exec-fail", "execution_started", T1),
      ledgerEvent({
        execution_id: "exec-fail",
        event_type: "connector_operation_failed",
        operation_type: "mason_closed_loop",
        result_status: "failed",
        summary: "CI failed",
        metadata: { state: "ci_failed", failure: { fingerprint: "sig-x" } },
        created_at: T1,
      }),
      loopEvent("exec-fail", "escalated", T1, "budget_exhausted"),
    ];
    expect(deriveProvenShapes(events).size).toBe(0);
  });

  it("is earned by a green, evidence-complete landing that recorded the fingerprint", () => {
    const registry = deriveProvenShapes(landedRunWithFingerprint("exec-proof", T1, "sig-x"));
    const shape = registry.get(proactiveFingerprint("sig-x", PROACTIVE_PLATFORM_REPOSITORY));
    expect(shape).toMatchObject({ signature: "sig-x", provenByExecutionIds: ["exec-proof"] });
  });

  it("is earned by a run that landed at the merge gate (CI green, gate marker)", () => {
    const registry = deriveProvenShapes(mergeGateRunWithFingerprint("exec-gate", T1, "sig-gate"));
    expect(registry.has(proactiveFingerprint("sig-gate", PROACTIVE_PLATFORM_REPOSITORY))).toBe(true);
  });

  it("is NOT earned by an evidence-incomplete completion", () => {
    const events = landedRunWithFingerprint("exec-gaps", T1, "sig-gaps").filter(
      (event) => event.event_type !== "policy_evaluated",
    );
    expect(deriveProvenShapes(events).size).toBe(0);
  });
});

describe("Round 19 — triage buckets (§3.2)", () => {
  it("queues a first-of-its-kind issue when the registry is empty (v1 day one)", () => {
    const triage = classifyProactiveSighting(sighting({}), NO_PROOF);
    expect(triage.bucket).toBe("queue");
    expect(triage.reason).toContain("First of its kind");
  });

  it("never touches signature acts, credential material, the AirBid fence, or endpoint remediation", () => {
    expect(classifyProactiveSighting(sighting({ requiresSignatureAct: true }), NO_PROOF).bucket).toBe("never_touch");
    expect(classifyProactiveSighting(sighting({ touchesCredentialMaterial: true }), NO_PROOF).bucket).toBe("never_touch");
    expect(classifyProactiveSighting(sighting({ airbidScope: true }), NO_PROOF).bucket).toBe("never_touch");
    expect(classifyProactiveSighting(sighting({ endpointRemediation: true }), NO_PROOF).bucket).toBe("never_touch");
  });

  it("never-touch outranks even a proven shape", () => {
    const fp = proactiveFingerprint("plan-ready-constraint", PROACTIVE_PLATFORM_REPOSITORY);
    const triage = classifyProactiveSighting(
      sighting({ touchesCredentialMaterial: true }),
      new Set([fp]),
    );
    expect(triage.bucket).toBe("never_touch");
  });

  it("queues a failing guard check with the escalation in its reason — never never-touch, never fix-now", () => {
    const fp = proactiveFingerprint("plan-ready-constraint", PROACTIVE_PLATFORM_REPOSITORY);
    const triage = classifyProactiveSighting(sighting({ guardCheck: true }), new Set([fp]));
    expect(triage.bucket).toBe("queue");
    expect(triage.reason).toContain("ESCALATED guard check");
    expect(triage.reason).toContain("never weakened");
  });

  it("queues protected-path fixes even with a proven shape", () => {
    const fp = proactiveFingerprint("plan-ready-constraint", PROACTIVE_PLATFORM_REPOSITORY);
    const triage = classifyProactiveSighting(
      sighting({ expectedPaths: ["src/lib/auth/session.ts"] }),
      new Set([fp]),
    );
    expect(triage.bucket).toBe("queue");
    expect(triage.reason).toContain("protected paths");
  });

  it("queues high risk, unknown risk, undiagnosable, customer-visible, non-code, wrong-repo, and unknown-paths issues", () => {
    const fp = proactiveFingerprint("plan-ready-constraint", PROACTIVE_PLATFORM_REPOSITORY);
    const proven = new Set([fp]);
    expect(classifyProactiveSighting(sighting({ risk: "high" }), proven).bucket).toBe("queue");
    expect(classifyProactiveSighting(sighting({ risk: "unknown" }), proven).bucket).toBe("queue");
    expect(classifyProactiveSighting(sighting({ diagnosable: false }), proven).bucket).toBe("queue");
    expect(classifyProactiveSighting(sighting({ customerVisibleBehavior: true }), proven).bucket).toBe("queue");
    expect(classifyProactiveSighting(sighting({ fixKind: "config" }), proven).bucket).toBe("queue");
    expect(classifyProactiveSighting(sighting({ repository: "AIOS-HQ/other" }), proven).bucket).toBe("queue");
    const unknownPaths = classifyProactiveSighting(sighting({ expectedPaths: [] }), proven);
    expect(unknownPaths.bucket).toBe("queue");
    expect(unknownPaths.reason).toContain("not known in advance");
  });

  it("returns FIX NOW only when every §3.2 condition holds", () => {
    const fp = proactiveFingerprint("plan-ready-constraint", PROACTIVE_PLATFORM_REPOSITORY);
    const triage = classifyProactiveSighting(sighting({}), new Set([fp]));
    expect(triage.bucket).toBe("fix_now");
    expect(triage.fingerprint).toBe(fp);
  });
});

describe("Round 19 — issue state, dedupe, fails-twice parking", () => {
  const fp = proactiveFingerprint("sig-park", PROACTIVE_PLATFORM_REPOSITORY);

  function filedIssue(at: string): MasonExecutionLedgerEvent[] {
    return [
      payloadEvent(
        fp,
        buildProactiveQueuedPayload({
          fingerprint: fp,
          reason: "First of its kind — no proven fix shape for this fingerprint yet; queued for the Founder.",
          bucket: "queue",
          source: "ledger",
          evidenceRef: "ev-1",
        }),
        at,
      ),
    ];
  }

  it("dedupes by fingerprint: repeat sightings add occurrences, not new issues", () => {
    const events = [
      ...filedIssue(T1),
      payloadEvent(
        fp,
        buildProactiveQueuedPayload({
          fingerprint: fp,
          reason: "First of its kind — no proven fix shape for this fingerprint yet; queued for the Founder.",
          bucket: "queue",
          source: "ledger",
          evidenceRef: "ev-2",
        }),
        T2,
      ),
    ];
    const states = deriveProactiveIssueStates(events);
    expect(states.size).toBe(1);
    const state = states.get(fp)!;
    expect(state.sightings).toBe(2);
    expect(state.evidenceRefs).toEqual(["ev-1", "ev-2"]);
    expect(state.firstSeenAt).toBe(T1);
    expect(state.lastSeenAt).toBe(T2);
    expect(state.status).toBe("open");
  });

  it("allows a retry after one failed attempt, and parks after the second", () => {
    const oneFailure = [
      ...filedIssue(T1),
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-a1" }), T1),
      ...failedRun("exec-a1", T2),
    ];
    let state = deriveProactiveIssueStates(oneFailure).get(fp)!;
    expect(state.failedAttempts).toBe(1);
    expect(state.parkDue).toBe(false);
    expect(state.status).toBe("open");

    const twoFailures = [
      ...oneFailure,
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-a2" }), T2),
      ...failedRun("exec-a2", T3),
    ];
    state = deriveProactiveIssueStates(twoFailures).get(fp)!;
    expect(state.failedAttempts).toBe(2);
    expect(state.failedAttemptExecutionIds).toEqual(["exec-a1", "exec-a2"]);
    expect(state.parkDue).toBe(true);
  });

  it("does not count a merge-gate landing or an approval pause as a failed attempt", () => {
    const events = [
      ...filedIssue(T1),
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-gate" }), T1),
      ...mergeGateRunWithFingerprint("exec-gate", T2, "unrelated-sig"),
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-paused" }), T2),
      ledgerEvent({ execution_id: "exec-paused", event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake", created_at: T2 }),
      loopEvent("exec-paused", "execution_started", T2),
      loopEvent("exec-paused", "approval_pending", T2),
    ];
    const state = deriveProactiveIssueStates(events).get(fp)!;
    expect(state.failedAttempts).toBe(0);
    expect(state.parkDue).toBe(false);
  });

  it("treats a dispatched run with no terminal record as in flight, never as failed", () => {
    const events = [
      ...filedIssue(T1),
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-flying" }), T1),
      ...inFlightRun("exec-flying", T2),
    ];
    const state = deriveProactiveIssueStates(events).get(fp)!;
    expect(state.attemptInFlight).toBe(true);
    expect(state.failedAttempts).toBe(0);
  });

  it("parks with one event per failed attempt, and a parked fingerprint stays parked until cleared", () => {
    const base = [
      ...filedIssue(T1),
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-a1" }), T1),
      ...failedRun("exec-a1", T2),
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-a2" }), T2),
      ...failedRun("exec-a2", T3),
    ];
    const due = deriveProactiveIssueStates(base).get(fp)!;
    const parkPayloads = buildFingerprintParkedPayloads({
      fingerprint: fp,
      attempts: due.failedAttempts,
      attemptExecutionIds: due.failedAttemptExecutionIds,
    });
    expect(parkPayloads).toHaveLength(2);
    expect(parkPayloads.map((p) => p.executionIdOverride)).toEqual(["exec-a1", "exec-a2"]);
    expect(parkPayloads[0].metadata).toMatchObject({ fingerprint: fp, attempts: 2 });

    const parkedEvents = [...base, ...parkPayloads.map((p) => payloadEvent(fp, p, T3))];
    let state = deriveProactiveIssueStates(parkedEvents).get(fp)!;
    expect(state.status).toBe("parked");
    expect(state.parkDue).toBe(false);

    // The planner refuses a parked fingerprint outright.
    const plan = planProactiveDispatches({
      candidates: [{ fingerprint: fp, firstSeenAt: T1 }],
      issueStates: deriveProactiveIssueStates(parkedEvents),
      dispatchesToday: 0,
      dailyCap: 5,
      founderWorkPending: false,
    });
    expect(plan).toEqual([{ fingerprint: fp, action: "defer", deferReason: "parked" }]);

    // Founder clear: un-parks and restarts the failure count.
    const clearedEvents = [
      ...parkedEvents,
      payloadEvent(fp, buildFingerprintClearedPayload({ fingerprint: fp }), T4),
    ];
    state = deriveProactiveIssueStates(clearedEvents).get(fp)!;
    expect(state.status).toBe("open");
    expect(state.failedAttempts).toBe(0);
    expect(state.parkDue).toBe(false);

    // One new failure after the clear counts as one — not three.
    const afterClear = [
      ...clearedEvents,
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-a3" }), T4),
      ...failedRun("exec-a3", T4),
    ];
    state = deriveProactiveIssueStates(afterClear).get(fp)!;
    expect(state.failedAttempts).toBe(1);
    expect(state.parkDue).toBe(false);
  });
});

describe("Round 19 — dispatch planning: cap, priority, dedupe", () => {
  function issueState(partial: Partial<ProactiveIssueState>): ProactiveIssueState {
    return {
      fingerprint: "fp",
      status: "open",
      lastBucket: "fix_now",
      lastReason: null,
      firstSeenAt: T1,
      lastSeenAt: T1,
      sightings: 1,
      evidenceRefs: [],
      neverTouch: false,
      attemptExecutionIds: [],
      attemptInFlight: false,
      failedAttempts: 0,
      failedAttemptExecutionIds: [],
      parkedAttempts: null,
      parkedAt: null,
      lastClearedAt: null,
      parkDue: false,
      ...partial,
    };
  }

  it("dispatches oldest-first up to the daily cap and queues the rest — never drops", () => {
    const states = new Map<string, ProactiveIssueState>([
      ["fp-a", issueState({ fingerprint: "fp-a" })],
      ["fp-b", issueState({ fingerprint: "fp-b" })],
      ["fp-c", issueState({ fingerprint: "fp-c" })],
    ]);
    const plan = planProactiveDispatches({
      candidates: [
        { fingerprint: "fp-c", firstSeenAt: T3 },
        { fingerprint: "fp-a", firstSeenAt: T1 },
        { fingerprint: "fp-b", firstSeenAt: T2 },
      ],
      issueStates: states,
      dispatchesToday: 4,
      dailyCap: 5,
      founderWorkPending: false,
    });
    expect(plan).toEqual([
      { fingerprint: "fp-a", action: "dispatch", deferReason: null },
      { fingerprint: "fp-b", action: "defer", deferReason: "daily_cap_reached" },
      { fingerprint: "fp-c", action: "defer", deferReason: "daily_cap_reached" },
    ]);
  });

  it("cap of 0 disables proactive dispatch entirely", () => {
    const plan = planProactiveDispatches({
      candidates: [{ fingerprint: "fp-a", firstSeenAt: T1 }],
      issueStates: new Map([["fp-a", issueState({ fingerprint: "fp-a" })]]),
      dispatchesToday: 0,
      dailyCap: 0,
      founderWorkPending: false,
    });
    expect(plan[0]).toMatchObject({ action: "defer", deferReason: "daily_cap_reached" });
  });

  it("defers every proactive dispatch while Founder work is pending, and orders founder work first", () => {
    expect(compareWorkPriority("founder", "proactive")).toBeLessThan(0);
    expect(compareWorkPriority("proactive", "founder")).toBeGreaterThan(0);
    const plan = planProactiveDispatches({
      candidates: [{ fingerprint: "fp-a", firstSeenAt: T1 }],
      issueStates: new Map([["fp-a", issueState({ fingerprint: "fp-a" })]]),
      dispatchesToday: 0,
      dailyCap: 5,
      founderWorkPending: true,
    });
    expect(plan[0]).toMatchObject({ action: "defer", deferReason: "founder_work_priority" });
  });

  it("never re-dispatches a fingerprint whose previous attempt is still in flight", () => {
    const plan = planProactiveDispatches({
      candidates: [{ fingerprint: "fp-a", firstSeenAt: T1 }],
      issueStates: new Map([["fp-a", issueState({ fingerprint: "fp-a", attemptInFlight: true })]]),
      dispatchesToday: 0,
      dailyCap: 5,
      founderWorkPending: false,
    });
    expect(plan[0]).toMatchObject({ action: "defer", deferReason: "attempt_in_flight" });
  });

  it("counts dispatch records inside the day window for cap accounting", () => {
    const fp = proactiveFingerprint("sig-cap", PROACTIVE_PLATFORM_REPOSITORY);
    const events = [
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-1" }), T1),
      payloadEvent(fp, buildProactiveDispatchPayload({ fingerprint: fp, dispatchedExecutionId: "exec-2" }), T3),
    ];
    expect(countProactiveDispatches(events, T1, T2)).toBe(1);
    expect(countProactiveDispatches(events, T1, NOW)).toBe(2);
  });
});

describe("Round 19 — the records are exactly what the Round 20 digest consumes", () => {
  it("digest renders the queued issue, the parked fingerprint, and both immediate notices", () => {
    const fpQueued = proactiveFingerprint("sig-queued", PROACTIVE_PLATFORM_REPOSITORY);
    const fpParked = proactiveFingerprint("sig-parked", PROACTIVE_PLATFORM_REPOSITORY);
    const fpNever = proactiveFingerprint("sig-never", "configuration");
    const reason = "First of its kind — no proven fix shape for this fingerprint yet; queued for the Founder.";

    const events: MasonExecutionLedgerEvent[] = [
      payloadEvent(fpQueued, buildProactiveQueuedPayload({ fingerprint: fpQueued, reason, bucket: "queue", source: "ledger", evidenceRef: "ev-1" }), T1),
      payloadEvent(fpQueued, buildProactiveQueuedPayload({ fingerprint: fpQueued, reason, bucket: "queue", source: "ledger", evidenceRef: "ev-2" }), T2),
      payloadEvent(fpParked, buildProactiveQueuedPayload({ fingerprint: fpParked, reason, bucket: "queue", source: "ledger", evidenceRef: "ev-3" }), T1),
      ...buildFingerprintParkedPayloads({
        fingerprint: fpParked,
        attempts: 2,
        attemptExecutionIds: ["exec-p1", "exec-p2"],
      }).map((p) => payloadEvent(fpParked, p, T3)),
      payloadEvent(
        fpNever,
        buildProactiveNeverTouchPayload({
          fingerprint: fpNever,
          summary: "Environment configuration — 1 key(s) not set: STRIPE_SECRET_KEY.",
          reason: "Involves credential, secret, or billing-data material — never touched proactively.",
          source: "auditor",
          evidenceRef: "ev-4",
        }),
        T2,
      ),
    ];

    const input: MasonDigestInput = {
      events,
      pendingApprovals: [],
      autonomy: { mode: "bounded", killSwitch: false, lockdown: false, standingDirectiveActive: true },
      now: NOW,
    };
    const digest = computeMasonDigest(input);

    const queued = digest.proactive.queuedIssues.find((q) => q.fingerprint === fpQueued);
    expect(queued).toMatchObject({ reason, occurrences: 2, firstSeenAt: T1, lastSeenAt: T2 });

    const parked = digest.proactive.parkedFingerprints.find((p) => p.fingerprint === fpParked);
    expect(parked).toMatchObject({ attempts: 2, parkedAt: T3 });
    expect(parked?.executionIds).toEqual(["exec-p1", "exec-p2"]);

    const noticeKinds = digest.immediateNotices.map((n) => n.kind);
    expect(noticeKinds).toContain("parked_fingerprint");
    expect(noticeKinds).toContain("severe_never_touch_finding");
    const neverNotice = digest.immediateNotices.find((n) => n.kind === "severe_never_touch_finding");
    expect(neverNotice?.fingerprint).toBe(fpNever);
    expect(digest.counts.queuedIssues).toBe(2);
    expect(digest.counts.parkedFingerprints).toBe(1);
  });

  it("the watcher's own state derivation and the digest agree on parked fingerprints", () => {
    const fp = proactiveFingerprint("sig-agree", PROACTIVE_PLATFORM_REPOSITORY);
    const events = [
      payloadEvent(fp, buildProactiveQueuedPayload({ fingerprint: fp, reason: "r", bucket: "queue", source: "ledger", evidenceRef: "ev-1" }), T1),
      ...buildFingerprintParkedPayloads({
        fingerprint: fp,
        attempts: 2,
        attemptExecutionIds: ["exec-p1", "exec-p2"],
      }).map((p) => payloadEvent(fp, p, T3)),
    ];
    expect(deriveProactiveIssueStates(events).get(fp)?.status).toBe("parked");
    const digest = computeMasonDigest({
      events,
      pendingApprovals: [],
      autonomy: { mode: "bounded", killSwitch: false, lockdown: false, standingDirectiveActive: true },
      now: NOW,
    });
    expect(digest.proactive.parkedFingerprints.map((p) => p.fingerprint)).toEqual([fp]);
  });
});
