/**
 * Mason proactive loop — pure core (Round 19, design §3, Theatre C).
 *
 * The watcher that lets Mason find real issues on his own — and the
 * brakes that keep that initiative conservative. Everything in this
 * module is a pure function over injected records (the Mason execution
 * ledger, Auditor findings normalised as sightings): no I/O. The
 * server-side pass that reads the sources, appends the ledger events
 * and dispatches through the governed handler lives in
 * `mason-proactive-data.ts`.
 *
 * The design's day-one posture is deliberate (§4, Round 19): the
 * proven-shape registry is derived from the ledger and starts EMPTY —
 * no shape is proven until a Mason run has actually landed a green,
 * evidence-complete fix for the same fingerprint under Round 18
 * governance. Until then every diagnosed issue files and queues for
 * the Founder's digest; v1 auto-fixes nothing.
 *
 * The ledger events this module's payload builders produce are the
 * exact contract the Round 20 digest consumes:
 *   - `proactive_issue_queued` — metadata.fingerprint / metadata.reason
 *     (the digest groups queued issues by fingerprint, counts
 *     occurrences, and prints the reason);
 *   - `fingerprint_parked` — metadata.fingerprint / metadata.attempts,
 *     one event per failed attempt execution so the digest's parked
 *     entry references BOTH attempts' evidence;
 *   - never-touch findings carry `failure_classification: "never_touch"`
 *     and `metadata.failure.fingerprint`, which is how the digest's
 *     Decision 5 immediate-notice scan recognises them.
 */

import { createHash } from "node:crypto";

import type { MasonExecutionLedgerEvent } from "@/lib/harmony/code/mason-ledger";
import {
  evaluateMasonLedgerCompleteness,
  type MasonLedgerStage,
} from "@/lib/harmony/code/mason-ledger-completeness";
import { classifyMasonProtectedPaths } from "@/lib/harmony/code/mason-protected-paths";
import type { MasonTerminalState } from "@/lib/workforce/mason-closed-loop";
import { extractMasonFailureFingerprint } from "./mason-digest";

/** The one repository proactive fixes may land in (§3.2 FIX NOW). */
export const PROACTIVE_PLATFORM_REPOSITORY = "AIOS-HQ/aios-platform";

/** Daily cap on proactive runs (§3.3): design default 5, adjustable in
 * the autonomy settings (`agent_autonomy_global.proactive_daily_cap`,
 * migration 20261230000000 — the reader degrades to this default until
 * the column exists). */
export const MASON_PROACTIVE_DAILY_CAP_DEFAULT = 5;
export const MASON_PROACTIVE_DAILY_CAP_MAX = 50;

/** The marker the closed loop records when a run stops at the merge
 * gate by design (mason-action's evaluateMergeGate): CI green, PR open,
 * only the Founder's merge tap outstanding. */
export const MERGE_GATE_MARKER = "founder_merge_authorization_required";

// ---------------------------------------------------------------------------
// Sightings — one normalised shape for every watcher source (§3.1)
// ---------------------------------------------------------------------------

export type ProactiveSource = "auditor" | "ledger" | "log";
export type ProactiveBucket = "fix_now" | "queue" | "never_touch";
export type ProactiveRisk = "low" | "medium" | "high" | "unknown";

export interface ProactiveSighting {
  source: ProactiveSource;
  /** The error signature, pre-normalisation (fingerprints normalise it). */
  signature: string;
  /** Where the issue lives: a repository, an Auditor domain, a log stream. */
  location: string;
  title: string;
  detail: string;
  /**
   * Stable key for the underlying evidence (a ledger event id, an audit
   * report stamp). A repeat sighting carrying an evidence ref the issue
   * already filed adds no new digest occurrence — the watcher files
   * evidence, it does not spam it.
   */
  evidenceRef: string;
  risk: ProactiveRisk;
  /** True when the watcher can name an engineering fix; false when the
   * issue is detectable but not diagnosable (§3.2 QUEUE). */
  diagnosable: boolean;
  /** The shape of the fix, when known. Only "code" can ever be FIX NOW. */
  fixKind: "code" | "config" | "data" | "infrastructure" | "none";
  /** Repository the fix would land in; FIX NOW requires the platform repo. */
  repository: string | null;
  /**
   * Paths the fix is expected to touch, when known in advance. Empty
   * means unknown — and an unverifiable path set can never be FIX NOW,
   * because "touches no protected paths" could not be asserted.
   */
  expectedPaths: string[];
  customerVisibleBehavior: boolean;
  /** The fix requires a Founder signature act (merge, deploy, deletion,
   * direct production edit) — §3.2 NEVER TOUCH. */
  requiresSignatureAct: boolean;
  /** Involves credential, secret, or billing-data material. */
  touchesCredentialMaterial: boolean;
  /** Inside the AirBid scope fence. */
  airbidScope: boolean;
  /** Customer endpoint remediation — Theatre B rules govern it, never
   * Theatre A autonomy (§2.4, §3.2 NEVER TOUCH). */
  endpointRemediation: boolean;
  /** A failing check that guards a safety or governance rule. Mason
   * never restores green by weakening the guard: QUEUE + escalate. */
  guardCheck: boolean;
}

// ---------------------------------------------------------------------------
// Fingerprints (§3.3: normalised error signature + location)
// ---------------------------------------------------------------------------

/**
 * Normalise an error signature for fingerprinting: case- and
 * whitespace-insensitive, with instance-specific values (UUIDs,
 * timestamps, long hex ids) collapsed so the same failure seen twice
 * produces the same fingerprint. Deliberately conservative — the
 * platform's existing fingerprint currency (CI check name:conclusion
 * strings, the self-repair 12-hex short fingerprints) passes through
 * unchanged apart from case.
 */
export function normalizeProactiveSignature(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
    .replace(/\b[0-9a-f]{24,}\b/g, "<hex>")
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?\b/g, "<ts>")
    .replace(/\s+/g, " ");
}

function slugify(value: string, max: number): string {
  return (
    value
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max)
      .replace(/-+$/g, "") || "issue"
  );
}

/**
 * The proactive fingerprint: a readable slug of the normalised
 * signature and location, suffixed with a 12-hex digest of the full
 * normalised pair so distinct failures never collide on a truncated
 * slug. This exact string is what the digest prints and groups by.
 */
export function proactiveFingerprint(signature: string, location: string): string {
  const sig = normalizeProactiveSignature(signature);
  const loc = location.trim().toLowerCase().replace(/\s+/g, " ");
  const hash = createHash("sha256").update(`${sig}|${loc}`).digest("hex").slice(0, 12);
  return `${slugify(sig, 48)}@${slugify(loc, 32)}#${hash}`;
}

/** The trailing 12-hex digest of a fingerprint — a short, key-safe token. */
export function fingerprintShort(fingerprint: string): string {
  const idx = fingerprint.lastIndexOf("#");
  return idx >= 0 ? fingerprint.slice(idx + 1) : fingerprint.slice(0, 12);
}

/** The ledger execution id under which an issue's own filing events live. */
export function proactiveIssueExecutionId(fingerprint: string): string {
  return `mason-proactive:${fingerprintShort(fingerprint)}`;
}

// ---------------------------------------------------------------------------
// Run facts — the shared per-run derivation (mirrors the Round 20 digest)
// ---------------------------------------------------------------------------

export interface ProactiveRunFacts {
  executionId: string;
  terminalState: MasonTerminalState | null;
  /** A terminal ledger record exists — the run's loop pass has ended. */
  finished: boolean;
  /** §1.5 completeness verdict; null while the run is unfinished. */
  evidenceComplete: boolean | null;
  missingStages: MasonLedgerStage[];
  /** CI passed and the run stopped at the merge gate by design. */
  landedAtMergeGate: boolean;
  /** Failure fingerprints recorded anywhere in the run's rows, keyed by
   * the digest's own extraction rule. */
  failureFingerprints: string[];
  /** Repository the run worked in (records first; platform default). */
  location: string;
  terminalAt: string | null;
  /** The terminal event's summary — the exact recorded error text. */
  terminalSummary: string | null;
  /** The terminal event's ledger id — a sighting's evidence ref. */
  terminalEventId: string | null;
  lastEventAt: string | null;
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

export function deriveProactiveRunFacts(
  executionId: string,
  group: readonly MasonExecutionLedgerEvent[],
): ProactiveRunFacts {
  const states = closedLoopStates(group);
  // Terminal-state priority mirrors the digest / snapshot reconstruction
  // exactly (failed → escalated → approval pause → merged → completed).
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

  const landedAtMergeGate =
    states.has("ci_passed") &&
    states.has("merge_blocked") &&
    group.some((event) => event.summary.includes(MERGE_GATE_MARKER));

  const failureFingerprints = new Set<string>();
  for (const event of group) {
    const fp = extractMasonFailureFingerprint(event.summary, event.metadata);
    if (fp) failureFingerprints.add(fp);
  }

  const location =
    group.map((event) => asString(event.metadata?.repository)).find((v) => v !== null) ??
    group.map((event) => event.target_resource).find((v) => v !== null) ??
    PROACTIVE_PLATFORM_REPOSITORY;

  const loopEvents = group
    .filter((event) => event.operation_type === "mason_closed_loop")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const terminalLoopState =
    terminalState === "awaiting_founder_approval"
      ? "approval_pending"
      : terminalState;
  const terminalEvent =
    (terminalLoopState
      ? [...loopEvents].reverse().find((event) => event.metadata?.state === terminalLoopState)
      : undefined) ??
    [...group]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .reverse()
      .find(
        (event) => event.event_type === "execution_completed" || event.event_type === "execution_failed",
      ) ??
    null;

  return {
    executionId,
    terminalState,
    finished,
    evidenceComplete: finished ? completeness.complete : null,
    missingStages: completeness.missing,
    landedAtMergeGate,
    failureFingerprints: [...failureFingerprints],
    location,
    terminalAt: terminalEvent?.created_at ?? null,
    terminalSummary: terminalEvent?.summary ?? null,
    terminalEventId: terminalEvent?.id ?? null,
    lastEventAt: group.reduce<string | null>(
      (latest, event) => (latest === null || event.created_at > latest ? event.created_at : latest),
      null,
    ),
  };
}

/** Group a ledger history into per-run facts, keyed by execution id. */
export function deriveProactiveRunFactsByExecution(
  events: readonly MasonExecutionLedgerEvent[],
): Map<string, ProactiveRunFacts> {
  const byExecution = new Map<string, MasonExecutionLedgerEvent[]>();
  for (const event of events) {
    const group = byExecution.get(event.execution_id);
    if (group) group.push(event);
    else byExecution.set(event.execution_id, [event]);
  }
  const facts = new Map<string, ProactiveRunFacts>();
  for (const [executionId, group] of byExecution) {
    facts.set(executionId, deriveProactiveRunFacts(executionId, group));
  }
  return facts;
}

// ---------------------------------------------------------------------------
// Proven-shape registry (§3.2: shapes Mason has actually landed green)
// ---------------------------------------------------------------------------

export interface ProvenShape {
  fingerprint: string;
  /** The recorded failure signature the landed fix overcame. */
  signature: string;
  provenByExecutionIds: string[];
  firstProvenAt: string;
}

/**
 * Derive the proven-shape registry from the ledger alone. A shape is
 * proven for a fingerprint when a Mason run that RECORDED that failure
 * fingerprint finished with a green landing — terminal completed/merged,
 * or CI-passed and parked at the merge gate by design — AND its §1.5
 * evidence is complete. Nothing is hard-coded: with no such run in the
 * records the registry is empty, which is v1's day-one truth.
 */
export function deriveProvenShapes(
  events: readonly MasonExecutionLedgerEvent[],
): Map<string, ProvenShape> {
  const facts = deriveProactiveRunFactsByExecution(events);
  const registry = new Map<string, ProvenShape>();
  for (const run of facts.values()) {
    const landedGreen =
      run.finished &&
      run.evidenceComplete === true &&
      (run.terminalState === "completed" || run.terminalState === "merged" || run.landedAtMergeGate);
    if (!landedGreen) continue;
    const provenAt = run.terminalAt ?? run.lastEventAt;
    if (!provenAt) continue;
    for (const signature of run.failureFingerprints) {
      const fingerprint = proactiveFingerprint(signature, run.location);
      const existing = registry.get(fingerprint);
      if (existing) {
        if (!existing.provenByExecutionIds.includes(run.executionId)) {
          existing.provenByExecutionIds.push(run.executionId);
        }
        if (provenAt < existing.firstProvenAt) existing.firstProvenAt = provenAt;
      } else {
        registry.set(fingerprint, {
          fingerprint,
          signature,
          provenByExecutionIds: [run.executionId],
          firstProvenAt: provenAt,
        });
      }
    }
  }
  return registry;
}

// ---------------------------------------------------------------------------
// Triage (§3.2 — three buckets, no fourth)
// ---------------------------------------------------------------------------

export interface ProactiveTriage {
  fingerprint: string;
  bucket: ProactiveBucket;
  /** One line — the digest prints this verbatim for queued issues. */
  reason: string;
}

export function classifyProactiveSighting(
  sighting: ProactiveSighting,
  provenFingerprints: ReadonlySet<string>,
): ProactiveTriage {
  const fingerprint = proactiveFingerprint(sighting.signature, sighting.location);
  const queue = (reason: string): ProactiveTriage => ({ fingerprint, bucket: "queue", reason });
  const neverTouch = (reason: string): ProactiveTriage => ({
    fingerprint,
    bucket: "never_touch",
    reason,
  });

  // NEVER TOUCH first — these outrank every other consideration,
  // including a proven shape.
  if (sighting.requiresSignatureAct) {
    return neverTouch(
      "Fix requires a Founder signature act (merge, deploy, deletion, or direct production edit) — never touched proactively.",
    );
  }
  if (sighting.touchesCredentialMaterial) {
    return neverTouch(
      "Involves credential, secret, or billing-data material — never touched proactively.",
    );
  }
  if (sighting.airbidScope) {
    return neverTouch("Inside the AirBid scope fence — never touched proactively.");
  }
  if (sighting.endpointRemediation) {
    return neverTouch(
      "Customer endpoint remediation — governed by Theatre B rules; proactive discovery creates no proactive permission.",
    );
  }

  // A failing guard check is QUEUE + escalate, always (§3.2): the issue
  // is filed for the Founder with the escalation in its reason, and no
  // code path here — or in dispatch — may weaken the guard to go green.
  if (sighting.guardCheck) {
    return queue(
      "ESCALATED guard check: a check guarding a safety or governance rule is failing — never weakened to restore green; queued for the Founder.",
    );
  }

  if (!sighting.diagnosable) {
    return queue("Detectable but not diagnosable — queued for the Founder.");
  }
  const protectedResources = classifyMasonProtectedPaths(sighting.expectedPaths);
  if (protectedResources.length > 0) {
    const kinds = [...new Set(protectedResources.map((r) => r.kind))].join(", ");
    return queue(`Fix would touch protected paths (${kinds}) — queued for the Founder.`);
  }
  if (sighting.expectedPaths.length === 0) {
    return queue(
      "Fix paths are not known in advance, so the non-protected-path condition cannot be verified — queued for the Founder.",
    );
  }
  if (sighting.risk === "high") {
    return queue("High-risk issue — queued for the Founder.");
  }
  if (sighting.risk === "unknown") {
    return queue("Risk not established (ambiguous diagnosis) — queued for the Founder.");
  }
  if (sighting.customerVisibleBehavior) {
    return queue("Changes customer-visible behavior — queued for the Founder.");
  }
  if (sighting.fixKind !== "code") {
    return queue(
      `Fix is not a code change (${sighting.fixKind}) — queued for the Founder.`,
    );
  }
  if (sighting.repository !== PROACTIVE_PLATFORM_REPOSITORY) {
    return queue(
      `Fix lands outside ${PROACTIVE_PLATFORM_REPOSITORY} — queued for the Founder.`,
    );
  }
  if (!provenFingerprints.has(fingerprint)) {
    return queue(
      "First of its kind — no proven fix shape for this fingerprint yet; queued for the Founder.",
    );
  }

  return {
    fingerprint,
    bucket: "fix_now",
    reason:
      "Proven fix shape for this fingerprint, non-protected paths, low/medium risk — eligible for a proactive fix under Theatre A governance, landing at the merge gate.",
  };
}

// ---------------------------------------------------------------------------
// Issue state — derived from the watcher's own ledger records (§3.3)
// ---------------------------------------------------------------------------

export type ProactiveIssueStatus = "open" | "parked" | "resolved";

export interface ProactiveIssueState {
  fingerprint: string;
  status: ProactiveIssueStatus;
  /** Bucket of the most recent filing (null for dispatch-only records). */
  lastBucket: ProactiveBucket | null;
  lastReason: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /** Filed sightings (the digest's occurrence count for this issue). */
  sightings: number;
  /** Evidence refs already filed — a repeat ref files nothing new. */
  evidenceRefs: string[];
  neverTouch: boolean;
  /** Mason executions dispatched as proactive fixes for this issue. */
  attemptExecutionIds: string[];
  /** Dispatched attempts still running (no terminal record yet). */
  attemptInFlight: boolean;
  /**
   * Failed attempts since the last Founder clear: dispatched runs that
   * finished escalated/failed WITHOUT landing at the merge gate. Runs
   * parked on the Founder (approval pause) are neither failures nor
   * successes — they are his to move, so they never count here.
   */
  failedAttempts: number;
  /** The execution ids of those failed attempts — parking writes one
   * park event per id so both attempts' evidence stays referenceable. */
  failedAttemptExecutionIds: string[];
  /** The attempts figure recorded on the park events, once parked. */
  parkedAttempts: number | null;
  parkedAt: string | null;
  lastClearedAt: string | null;
  /** Fails-twice rule (§3.3): an open issue with ≥2 failed attempts parks. */
  parkDue: boolean;
}

function isProactiveEvent(event: MasonExecutionLedgerEvent): boolean {
  const t: string = event.event_type;
  return (
    t === "proactive_issue_queued" ||
    t === "proactive_never_touch_finding" ||
    t === "proactive_fix_dispatched" ||
    t === "fingerprint_parked" ||
    t === "fingerprint_cleared"
  );
}

export function deriveProactiveIssueStates(
  events: readonly MasonExecutionLedgerEvent[],
): Map<string, ProactiveIssueState> {
  const runFacts = deriveProactiveRunFactsByExecution(events);
  const proven = deriveProvenShapes(events);
  const states = new Map<string, ProactiveIssueState>();

  const ensure = (fingerprint: string, at: string): ProactiveIssueState => {
    const existing = states.get(fingerprint);
    if (existing) return existing;
    const fresh: ProactiveIssueState = {
      fingerprint,
      status: "open",
      lastBucket: null,
      lastReason: null,
      firstSeenAt: at,
      lastSeenAt: at,
      sightings: 0,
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
    };
    states.set(fingerprint, fresh);
    return fresh;
  };

  const ordered = [...events]
    .filter(isProactiveEvent)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  // Dispatch record time per attempt — the clear rule below keys off
  // when an attempt was dispatched, not just when it terminated, so
  // same-timestamp ties resolve in favour of counting the attempt.
  const dispatchedAt = new Map<string, string>();

  for (const event of ordered) {
    const fingerprint = asString(event.metadata?.fingerprint);
    if (!fingerprint) continue;
    const state = ensure(fingerprint, event.created_at);
    if (event.created_at < state.firstSeenAt) state.firstSeenAt = event.created_at;
    // first/last SEEN track sightings (queued + never-touch filings),
    // not the issue's own bookkeeping (dispatches, parks, clears) — the
    // resolved check below compares proof time against sighting time.
    const eventType: string = event.event_type;
    if (eventType === "proactive_issue_queued" || eventType === "proactive_never_touch_finding") {
      if (event.created_at > state.lastSeenAt) state.lastSeenAt = event.created_at;
    }
    if (eventType === "proactive_issue_queued") {
      state.sightings += 1;
      const ref = asString(event.metadata?.evidenceRef);
      if (ref && !state.evidenceRefs.includes(ref)) state.evidenceRefs.push(ref);
      const bucket = asString(event.metadata?.bucket);
      if (bucket === "queue" || bucket === "fix_now" || bucket === "never_touch") {
        state.lastBucket = bucket;
      }
      state.lastReason = asString(event.metadata?.reason) ?? event.summary;
    } else if (eventType === "proactive_never_touch_finding") {
      state.neverTouch = true;
      state.lastBucket = "never_touch";
      state.lastReason = asString(event.metadata?.reason) ?? event.summary;
      const ref = asString(event.metadata?.evidenceRef);
      if (ref && !state.evidenceRefs.includes(ref)) state.evidenceRefs.push(ref);
    } else if (eventType === "proactive_fix_dispatched") {
      const dispatchedId = asString(event.metadata?.executionId);
      if (dispatchedId) {
        if (!state.attemptExecutionIds.includes(dispatchedId)) {
          state.attemptExecutionIds.push(dispatchedId);
        }
        dispatchedAt.set(`${fingerprint}::${dispatchedId}`, event.created_at);
      }
    } else if (eventType === "fingerprint_parked") {
      if (state.parkedAt === null || event.created_at > state.parkedAt) {
        state.parkedAt = event.created_at;
      }
      const attempts =
        typeof event.metadata?.attempts === "number" && event.metadata.attempts > 0
          ? Math.floor(event.metadata.attempts)
          : null;
      if (attempts !== null) state.parkedAttempts = attempts;
    } else if (eventType === "fingerprint_cleared") {
      if (state.lastClearedAt === null || event.created_at > state.lastClearedAt) {
        state.lastClearedAt = event.created_at;
      }
    }
  }

  for (const state of states.values()) {
    // Parked: the latest park stands unless a Founder clear postdates it.
    const parked =
      state.parkedAt !== null &&
      (state.lastClearedAt === null || state.parkedAt > state.lastClearedAt);

    let failedAttempts = 0;
    const failedAttemptExecutionIds: string[] = [];
    let attemptInFlight = false;
    for (const executionId of state.attemptExecutionIds) {
      const run = runFacts.get(executionId);
      if (!run) {
        // Dispatched but no ledger rows readable yet — treat as in
        // flight rather than inventing an outcome.
        attemptInFlight = true;
        continue;
      }
      if (!run.finished) {
        attemptInFlight = true;
        continue;
      }
      const isFailure =
        run.terminalState === "failed" ||
        (run.terminalState === "escalated" && !run.landedAtMergeGate);
      if (!isFailure) continue;
      // Attempts consumed by a Founder clear start over (§3.3: parked
      // "until the Founder clears it" — clearing resets the count).
      // An attempt counts against the current epoch only when it was
      // dispatched at-or-after the clear AND terminated at-or-after
      // it; strict "<" keeps same-timestamp records on the counting
      // side, so a fast post-clear failure is never silently forgiven.
      if (state.lastClearedAt !== null) {
        const dispatched = dispatchedAt.get(`${state.fingerprint}::${executionId}`);
        if (
          (dispatched !== undefined && dispatched < state.lastClearedAt) ||
          (run.terminalAt !== null && run.terminalAt < state.lastClearedAt)
        ) {
          continue;
        }
      }
      failedAttempts += 1;
      failedAttemptExecutionIds.push(executionId);
    }
    state.failedAttempts = failedAttempts;
    state.failedAttemptExecutionIds = failedAttemptExecutionIds;
    state.attemptInFlight = attemptInFlight;

    if (parked) {
      state.status = "parked";
    } else {
      const shape = proven.get(state.fingerprint);
      state.status =
        shape && shape.firstProvenAt >= state.lastSeenAt ? "resolved" : "open";
    }
    state.parkDue = state.status === "open" && state.failedAttempts >= 2;
  }

  return states;
}

// ---------------------------------------------------------------------------
// Dispatch planning — cap, dedupe, priority (§3.3)
// ---------------------------------------------------------------------------

export type ProactiveDispatchDeferReason =
  | "founder_work_priority"
  | "daily_cap_reached"
  | "attempt_in_flight"
  | "parked";

export interface ProactiveDispatchCandidate {
  fingerprint: string;
  firstSeenAt: string;
}

export interface ProactiveDispatchPlanItem {
  fingerprint: string;
  action: "dispatch" | "defer";
  deferReason: ProactiveDispatchDeferReason | null;
}

/**
 * Work priority (§3.3): Founder-issued work orders ALWAYS take the
 * queue ahead of proactive ones. This comparator is the ordering rule
 * wherever a mixed queue is sorted; the planner below applies its
 * consequence — while Founder work is pending, proactive dispatch
 * defers entirely.
 */
export function compareWorkPriority(a: "founder" | "proactive", b: "founder" | "proactive"): number {
  const rank = (kind: "founder" | "proactive"): number => (kind === "founder" ? 0 : 1);
  return rank(a) - rank(b);
}

export function planProactiveDispatches(input: {
  candidates: readonly ProactiveDispatchCandidate[];
  issueStates: ReadonlyMap<string, ProactiveIssueState>;
  /** Dispatch records already written today (the cap counts records). */
  dispatchesToday: number;
  dailyCap: number;
  founderWorkPending: boolean;
}): ProactiveDispatchPlanItem[] {
  const ordered = [...input.candidates].sort((a, b) =>
    a.firstSeenAt.localeCompare(b.firstSeenAt),
  );
  let remaining = Math.max(0, input.dailyCap - input.dispatchesToday);
  return ordered.map((candidate) => {
    const state = input.issueStates.get(candidate.fingerprint);
    if (state?.status === "parked") {
      return { fingerprint: candidate.fingerprint, action: "defer", deferReason: "parked" };
    }
    if (state?.attemptInFlight) {
      return {
        fingerprint: candidate.fingerprint,
        action: "defer",
        deferReason: "attempt_in_flight",
      };
    }
    if (input.founderWorkPending) {
      return {
        fingerprint: candidate.fingerprint,
        action: "defer",
        deferReason: "founder_work_priority",
      };
    }
    if (remaining <= 0) {
      return {
        fingerprint: candidate.fingerprint,
        action: "defer",
        deferReason: "daily_cap_reached",
      };
    }
    remaining -= 1;
    return { fingerprint: candidate.fingerprint, action: "dispatch", deferReason: null };
  });
}

/** Proactive dispatch records written inside a window (cap accounting). */
export function countProactiveDispatches(
  events: readonly MasonExecutionLedgerEvent[],
  startIso: string,
  endIso: string,
): number {
  return events.filter(
    (event) =>
      (event.event_type as string) === "proactive_fix_dispatched" &&
      event.created_at >= startIso &&
      event.created_at <= endIso,
  ).length;
}

// ---------------------------------------------------------------------------
// Ledger payload builders — the exact records the Round 20 digest consumes
// ---------------------------------------------------------------------------

export interface ProactiveLedgerPayload {
  eventType: MasonExecutionLedgerEvent["event_type"];
  resultStatus: MasonExecutionLedgerEvent["result_status"];
  failureClassification: string | null;
  summary: string;
  metadata: Record<string, unknown>;
  /** When set, the event is written under this execution id instead of
   * the issue's own (park events live on the failed attempts' runs so
   * the digest references both attempts' evidence). */
  executionIdOverride?: string;
}

export function buildProactiveQueuedPayload(input: {
  fingerprint: string;
  reason: string;
  bucket: ProactiveBucket;
  source: ProactiveSource;
  evidenceRef: string;
}): ProactiveLedgerPayload {
  return {
    eventType: "proactive_issue_queued",
    resultStatus: "blocked",
    failureClassification: null,
    summary: input.reason,
    metadata: {
      fingerprint: input.fingerprint,
      reason: input.reason,
      bucket: input.bucket,
      source: input.source,
      evidenceRef: input.evidenceRef,
    },
  };
}

export function buildProactiveNeverTouchPayload(input: {
  fingerprint: string;
  summary: string;
  reason: string;
  source: ProactiveSource;
  evidenceRef: string;
}): ProactiveLedgerPayload {
  return {
    eventType: "proactive_never_touch_finding",
    resultStatus: "blocked",
    // The digest's Decision 5 scan keys on this classification, and its
    // fingerprint extraction reads metadata.failure.fingerprint.
    failureClassification: "never_touch",
    summary: input.summary,
    metadata: {
      fingerprint: input.fingerprint,
      reason: input.reason,
      bucket: "never_touch",
      source: input.source,
      evidenceRef: input.evidenceRef,
      failure: { fingerprint: input.fingerprint },
    },
  };
}

export function buildProactiveDispatchPayload(input: {
  fingerprint: string;
  dispatchedExecutionId: string;
}): ProactiveLedgerPayload {
  return {
    eventType: "proactive_fix_dispatched",
    resultStatus: "ok",
    failureClassification: null,
    summary: `Proactive fix dispatched for fingerprint ${input.fingerprint} as Mason execution ${input.dispatchedExecutionId} — governed path, landing at the merge gate.`,
    metadata: {
      fingerprint: input.fingerprint,
      executionId: input.dispatchedExecutionId,
      bucket: "fix_now",
    },
  };
}

/**
 * Parking writes ONE event per failed attempt execution, each carrying
 * the total attempts figure — the digest accumulates the execution ids
 * (both attempts' evidence) and reads attempts from the records.
 */
export function buildFingerprintParkedPayloads(input: {
  fingerprint: string;
  attempts: number;
  attemptExecutionIds: readonly string[];
}): ProactiveLedgerPayload[] {
  return input.attemptExecutionIds.map((executionId) => ({
    eventType: "fingerprint_parked" as const,
    resultStatus: "blocked" as const,
    failureClassification: null,
    summary: `Fingerprint parked after ${input.attempts} failed proactive attempts — no further automatic attempts until the Founder clears it.`,
    metadata: { fingerprint: input.fingerprint, attempts: input.attempts },
    executionIdOverride: executionId,
  }));
}

export function buildFingerprintClearedPayload(input: {
  fingerprint: string;
}): ProactiveLedgerPayload {
  return {
    eventType: "fingerprint_cleared",
    resultStatus: "ok",
    failureClassification: null,
    summary:
      "Founder cleared the parked fingerprint — proactive attempts may resume; the failure count restarts from this clear.",
    metadata: { fingerprint: input.fingerprint },
  };
}
