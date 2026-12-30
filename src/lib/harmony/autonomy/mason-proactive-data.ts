/**
 * Mason proactive loop — server-side pass (Round 19, design §3).
 *
 * The pure watcher core lives in `mason-proactive.ts`; this module is
 * its hands: it reads the two sources that honestly exist in this
 * codebase today, appends the filing records to the Mason execution
 * ledger, and — for the rare FIX NOW-eligible issue — dispatches a
 * work order through the SAME governed entry every Founder order uses
 * (`handleMasonEngineeringMessage`, with the kill-switch gate consulted
 * first, exactly as the worker's Mason branch does). There is no side
 * channel: a proactive fix pauses on protected paths and lands at the
 * merge gate precisely like Founder-issued work.
 *
 * WHERE THE WATCHER RUNS, honestly: this platform has no cron daemon.
 * Work moves when the always-on worker claims a dispatched event-mesh
 * message (envelopes carry `scheduledFor`; the Auditor's governance
 * sweep is dispatch-triggered the same way). The watch pass therefore
 * rides the platform's existing periodic governance heartbeat — the
 * worker runs it after every Auditor sweep — and is also exposed
 * on-demand through the founder-authenticated
 * `POST /api/autonomy/proactive-watch` route. Both entries call
 * `runMasonProactiveWatch`; neither invents new infrastructure.
 *
 * Sources (§3.1): (1) Auditor findings from a live `runAudit`, and
 * (2) failure patterns in Mason's own execution ledger. The third
 * design source — production log error signatures — has no reader in
 * this repository today, so v1 wires no producer for it; the pure
 * core's sighting shape already accepts `source: "log"` sightings the
 * day one exists.
 *
 * Every write is log-and-continue, mirroring the ledger's own rule: a
 * failed append is counted and reported, never fatal to the pass.
 */

import "server-only";

import { createHash } from "node:crypto";

import { runAudit, type AuditReport } from "@/lib/agents/auditor/service";
import { createWorkforceClient } from "@/lib/event-mesh/workforce-client";
import {
  appendMasonLedgerEvent,
  buildMasonLedgerIdempotencyKey,
  listMasonCompanyHistory,
  type MasonExecutionLedgerEvent,
} from "@/lib/harmony/code/mason-ledger";
import { handleMasonEngineeringMessage } from "@/lib/workforce/mason-action";
import { assertMasonExecutionAllowed } from "@/lib/workforce/autonomy";
import {
  buildFingerprintClearedPayload,
  buildFingerprintParkedPayloads,
  buildProactiveDispatchPayload,
  buildProactiveNeverTouchPayload,
  buildProactiveQueuedPayload,
  classifyProactiveSighting,
  countProactiveDispatches,
  deriveProactiveIssueStates,
  deriveProactiveRunFactsByExecution,
  deriveProvenShapes,
  fingerprintShort,
  MASON_PROACTIVE_DAILY_CAP_DEFAULT,
  MASON_PROACTIVE_DAILY_CAP_MAX,
  planProactiveDispatches,
  proactiveIssueExecutionId,
  PROACTIVE_PLATFORM_REPOSITORY,
  type ProactiveIssueState,
  type ProactiveLedgerPayload,
  type ProactiveSighting,
  type ProactiveTriage,
  type ProvenShape,
} from "./mason-proactive";

// ---------------------------------------------------------------------------
// Settings — the daily cap (§3.3)
// ---------------------------------------------------------------------------

/**
 * The proactive daily cap from the autonomy settings
 * (`agent_autonomy_global.proactive_daily_cap`, migration
 * 20261230000000). Until that migration is applied the column does not
 * exist and the read errors — the design default (5) applies, exactly
 * the graceful-degradation pattern the marketplace persistence uses for
 * absent migrations. A stored 0 disables proactive dispatch.
 */
export async function getMasonProactiveDailyCap(userId: string): Promise<number> {
  if (!userId) return MASON_PROACTIVE_DAILY_CAP_DEFAULT;
  try {
    const supabase = await createWorkforceClient();
    const { data, error } = await supabase
      .from("agent_autonomy_global")
      .select("proactive_daily_cap")
      .eq("user_id", userId)
      .maybeSingle();
    if (error || !data) return MASON_PROACTIVE_DAILY_CAP_DEFAULT;
    const value = (data as { proactive_daily_cap?: unknown }).proactive_daily_cap;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return MASON_PROACTIVE_DAILY_CAP_DEFAULT;
    }
    return Math.min(MASON_PROACTIVE_DAILY_CAP_MAX, Math.max(0, Math.floor(value)));
  } catch {
    return MASON_PROACTIVE_DAILY_CAP_DEFAULT;
  }
}

// ---------------------------------------------------------------------------
// Sighting builders — the two wired sources (§3.1)
// ---------------------------------------------------------------------------

const CREDENTIAL_SIGNAL =
  /secret|credential|token|api[-_ ]?key|password|stripe|billing|payment/i;

function shortToken(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/**
 * Auditor findings → sightings. Only warn/risk findings are candidate
 * issues (ok/info are posture noise). The Auditor reports posture; it
 * does not diagnose an engineering fix, so its sightings are honestly
 * `diagnosable: false` and queue — except findings whose remedy would
 * mean handling secret/config material, which are NEVER TOUCH.
 */
export function auditorSightings(report: AuditReport): ProactiveSighting[] {
  const sightings: ProactiveSighting[] = [];
  for (const finding of report.findings) {
    if (finding.severity !== "warn" && finding.severity !== "risk") continue;
    sightings.push({
      source: "auditor",
      signature: `${finding.domain}:${finding.title}`,
      location: finding.domain,
      title: finding.title,
      detail: finding.detail,
      evidenceRef: `audit:${report.generatedAt}:${shortToken(`${finding.domain}|${finding.title}`)}`,
      risk: finding.severity === "risk" ? "high" : "medium",
      diagnosable: false,
      fixKind: "none",
      repository: PROACTIVE_PLATFORM_REPOSITORY,
      expectedPaths: [],
      customerVisibleBehavior: false,
      requiresSignatureAct: false,
      touchesCredentialMaterial:
        finding.domain === "configuration" ||
        CREDENTIAL_SIGNAL.test(`${finding.title} ${finding.detail}`),
      airbidScope: false,
      endpointRemediation: false,
      guardCheck: false,
    });
  }
  return sightings;
}

/**
 * Ledger failure patterns → sightings (§3.1 feed 2): every finished
 * Mason run that failed or escalated WITHOUT landing at the merge gate
 * and recorded a failure fingerprint files one sighting per fingerprint.
 * Runs that landed at the gate are successes, not issues; runs without
 * a recorded fingerprint cannot be deduped and are left to the digest's
 * escalation section, which already surfaces them.
 */
export function ledgerSightings(
  events: readonly MasonExecutionLedgerEvent[],
): ProactiveSighting[] {
  const factsByExecution = deriveProactiveRunFactsByExecution(events);
  const sightings: ProactiveSighting[] = [];
  for (const facts of factsByExecution.values()) {
    const failed =
      facts.finished &&
      (facts.terminalState === "failed" ||
        (facts.terminalState === "escalated" && !facts.landedAtMergeGate));
    if (!failed) continue;
    for (const signature of facts.failureFingerprints) {
      sightings.push({
        source: "ledger",
        signature,
        location: facts.location,
        title: `Recurring Mason execution failure: ${signature}`,
        detail: facts.terminalSummary ?? "Mason execution failed.",
        evidenceRef: facts.terminalEventId ?? facts.executionId,
        risk: "unknown",
        diagnosable: true,
        fixKind: "code",
        repository: facts.location,
        expectedPaths: [],
        customerVisibleBehavior: false,
        requiresSignatureAct: false,
        touchesCredentialMaterial: false,
        airbidScope: false,
        endpointRemediation: false,
        guardCheck: /guard|governance|safety|policy|autonomy/i.test(signature),
      });
    }
  }
  return sightings;
}

// ---------------------------------------------------------------------------
// State assembly (read-only — backs the API route's GET)
// ---------------------------------------------------------------------------

export interface MasonProactiveState {
  generatedAt: string;
  dailyCap: number;
  dispatchesToday: number;
  provenShapes: ProvenShape[];
  issues: ProactiveIssueState[];
  counts: {
    open: number;
    parked: number;
    resolved: number;
    provenShapes: number;
  };
}

export async function assembleProactiveState(input: {
  userId: string;
  companyId: string;
  now?: Date;
}): Promise<MasonProactiveState> {
  const now = input.now ?? new Date();
  const events = await listMasonCompanyHistory({
    userId: input.userId,
    companyId: input.companyId,
    limit: 1000,
  }).catch(() => [] as MasonExecutionLedgerEvent[]);
  const registry = deriveProvenShapes(events);
  const states = deriveProactiveIssueStates(events);
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const issues = [...states.values()].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  return {
    generatedAt: now.toISOString(),
    dailyCap: await getMasonProactiveDailyCap(input.userId),
    dispatchesToday: countProactiveDispatches(events, dayStart.toISOString(), now.toISOString()),
    provenShapes: [...registry.values()].sort((a, b) =>
      a.firstProvenAt.localeCompare(b.firstProvenAt),
    ),
    issues,
    counts: {
      open: issues.filter((i) => i.status === "open").length,
      parked: issues.filter((i) => i.status === "parked").length,
      resolved: issues.filter((i) => i.status === "resolved").length,
      provenShapes: registry.size,
    },
  };
}

// ---------------------------------------------------------------------------
// The watch pass
// ---------------------------------------------------------------------------

export interface MasonProactiveWatchSummary {
  ok: boolean;
  /** The kill switch / lockdown stopped every dispatch this pass. */
  halted: boolean;
  sightings: number;
  /** Filing events appended (queued + never-touch). */
  filed: number;
  queued: number;
  neverTouch: number;
  fixNowEligible: number;
  dispatched: number;
  deferred: number;
  /** Fingerprints parked by this pass (fails-twice rule). */
  parkedNow: number;
  provenShapes: number;
  dailyCap: number;
  dispatchesToday: number;
}

async function appendPayload(input: {
  userId: string;
  companyId: string;
  issueExecutionId: string;
  payload: ProactiveLedgerPayload;
  idempotencyParts: string[];
}): Promise<boolean> {
  const appended = await appendMasonLedgerEvent({
    executionId: input.payload.executionIdOverride ?? input.issueExecutionId,
    userId: input.userId,
    companyId: input.companyId,
    eventType: input.payload.eventType,
    runtimeState: null,
    operationType: "mason_proactive_watch",
    resultStatus: input.payload.resultStatus,
    failureClassification: input.payload.failureClassification,
    summary: input.payload.summary,
    metadata: input.payload.metadata,
    idempotencyKey: buildMasonLedgerIdempotencyKey(
      input.payload.executionIdOverride ?? input.issueExecutionId,
      ...input.idempotencyParts,
    ),
  }).catch(() => null);
  return appended !== null;
}

/**
 * Founder work in flight (§3.3 priority): Mason-destined agent messages
 * still delegated or in progress. The watch pass creates no agent
 * messages of its own, so any such row is Founder/Harmony-issued work
 * and proactive dispatch defers behind it. A failed read resolves as
 * "pending" — the conservative direction for a priority rule.
 */
async function hasPendingFounderMasonWork(userId: string, companyId: string): Promise<boolean> {
  try {
    const supabase = await createWorkforceClient();
    const { data, error } = await supabase
      .from("agent_messages")
      .select("id")
      .eq("user_id", userId)
      .eq("company_id", companyId)
      .eq("to_agent", "mason")
      .in("status", ["delegated", "in_progress"])
      .limit(1);
    if (error) return true;
    return (data?.length ?? 0) > 0;
  } catch {
    return true;
  }
}

function proactiveObjective(sighting: ProactiveSighting, triage: ProactiveTriage): string {
  return [
    `Proactive fix — ${sighting.title}`,
    "",
    `Fingerprint: ${triage.fingerprint}`,
    `Source: ${sighting.source}`,
    `Diagnosed issue: ${sighting.detail}`,
    `Evidence: ${sighting.evidenceRef}`,
    "",
    "This failure signature has a proven fix shape: a previous Mason run landed a green, evidence-complete fix for the same fingerprint under full governance (the proven-shape registry is derived from the execution ledger). Reproduce that shape of fix for this occurrence. Work on a branch, open a pull request, and land at the merge gate — do not merge.",
  ].join("\n");
}

export async function runMasonProactiveWatch(input: {
  userId: string;
  companyId: string;
  now?: Date;
}): Promise<MasonProactiveWatchSummary> {
  const { userId, companyId } = input;
  const now = input.now ?? new Date();
  const summary: MasonProactiveWatchSummary = {
    ok: true,
    halted: false,
    sightings: 0,
    filed: 0,
    queued: 0,
    neverTouch: 0,
    fixNowEligible: 0,
    dispatched: 0,
    deferred: 0,
    parkedNow: 0,
    provenShapes: 0,
    dailyCap: MASON_PROACTIVE_DAILY_CAP_DEFAULT,
    dispatchesToday: 0,
  };

  const events = await listMasonCompanyHistory({ userId, companyId, limit: 1000 }).catch(
    () => [] as MasonExecutionLedgerEvent[],
  );
  const registry = deriveProvenShapes(events);
  summary.provenShapes = registry.size;
  const provenSet = new Set(registry.keys());
  const states = deriveProactiveIssueStates(events);
  summary.dailyCap = await getMasonProactiveDailyCap(userId);
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  summary.dispatchesToday = countProactiveDispatches(
    events,
    dayStart.toISOString(),
    now.toISOString(),
  );

  // --- Sources -------------------------------------------------------------
  const sightings: ProactiveSighting[] = [...ledgerSightings(events)];
  const report = await runAudit(userId, companyId).catch(() => null);
  if (report) sightings.push(...auditorSightings(report));
  summary.sightings = sightings.length;

  // --- Filing + triage -------------------------------------------------------
  const fixNowCandidates: { sighting: ProactiveSighting; triage: ProactiveTriage }[] = [];
  for (const sighting of sightings) {
    const triage = classifyProactiveSighting(sighting, provenSet);
    const state = states.get(triage.fingerprint);
    // A parked fingerprint files nothing new (§3.3): no further
    // automatic attempts — and no digest noise — until the Founder
    // clears it.
    if (state?.status === "parked") continue;
    const alreadyFiled = state?.evidenceRefs.includes(sighting.evidenceRef) ?? false;
    const issueExecutionId = proactiveIssueExecutionId(triage.fingerprint);

    if (triage.bucket === "never_touch") {
      summary.neverTouch += 1;
      if (!alreadyFiled) {
        const filed = await appendPayload({
          userId,
          companyId,
          issueExecutionId,
          payload: buildProactiveNeverTouchPayload({
            fingerprint: triage.fingerprint,
            summary: `${sighting.title} — ${sighting.detail}`,
            reason: triage.reason,
            source: sighting.source,
            evidenceRef: sighting.evidenceRef,
          }),
          idempotencyParts: ["never_touch", shortToken(sighting.evidenceRef)],
        });
        if (filed) summary.filed += 1;
      }
      continue;
    }

    if (triage.bucket === "queue") {
      summary.queued += 1;
      if (!alreadyFiled) {
        const filed = await appendPayload({
          userId,
          companyId,
          issueExecutionId,
          payload: buildProactiveQueuedPayload({
            fingerprint: triage.fingerprint,
            reason: triage.reason,
            bucket: "queue",
            source: sighting.source,
            evidenceRef: sighting.evidenceRef,
          }),
          idempotencyParts: ["queued", shortToken(sighting.evidenceRef)],
        });
        if (filed) summary.filed += 1;
      }
      continue;
    }

    // FIX NOW-eligible: file the sighting (bucket fix_now) so the
    // digest shows the issue while dispatch is planned, then let the
    // planner decide.
    summary.fixNowEligible += 1;
    if (!alreadyFiled) {
      const filed = await appendPayload({
        userId,
        companyId,
        issueExecutionId,
        payload: buildProactiveQueuedPayload({
          fingerprint: triage.fingerprint,
          reason: triage.reason,
          bucket: "fix_now",
          source: sighting.source,
          evidenceRef: sighting.evidenceRef,
        }),
        idempotencyParts: ["queued", shortToken(sighting.evidenceRef)],
      });
      if (filed) summary.filed += 1;
    }
    fixNowCandidates.push({ sighting, triage });
  }

  // --- Fails-twice parking (§3.3) -------------------------------------------
  for (const state of states.values()) {
    if (!state.parkDue) continue;
    const payloads = buildFingerprintParkedPayloads({
      fingerprint: state.fingerprint,
      attempts: state.failedAttempts,
      attemptExecutionIds: state.failedAttemptExecutionIds,
    });
    let wrote = false;
    for (const payload of payloads) {
      const appended = await appendPayload({
        userId,
        companyId,
        issueExecutionId: proactiveIssueExecutionId(state.fingerprint),
        payload,
        idempotencyParts: ["fingerprint_parked", fingerprintShort(state.fingerprint)],
      });
      wrote = wrote || appended;
    }
    if (wrote) summary.parkedNow += 1;
  }

  // --- Dispatch (FIX NOW only, through the governed path) -------------------
  if (fixNowCandidates.length > 0) {
    const founderWorkPending = await hasPendingFounderMasonWork(userId, companyId);
    const plan = planProactiveDispatches({
      candidates: fixNowCandidates.map(({ triage }) => ({
        fingerprint: triage.fingerprint,
        firstSeenAt: states.get(triage.fingerprint)?.firstSeenAt ?? now.toISOString(),
      })),
      issueStates: states,
      dispatchesToday: summary.dispatchesToday,
      dailyCap: summary.dailyCap,
      founderWorkPending,
    });
    const byFingerprint = new Map(fixNowCandidates.map((c) => [c.triage.fingerprint, c]));

    for (const item of plan) {
      if (item.action === "defer") {
        summary.deferred += 1;
        continue;
      }
      const candidate = byFingerprint.get(item.fingerprint);
      if (!candidate) continue;
      // The brake before the engine: the same shared gate the worker's
      // Mason branch consults (checkpoint pattern, Round 16). A halt
      // stops every remaining dispatch — nothing is recorded as
      // dispatched, nothing burns cap, the issue simply stays open.
      const gate = await assertMasonExecutionAllowed(userId);
      if (!gate.allowed) {
        summary.halted = true;
        summary.deferred += 1;
        continue;
      }
      let dispatchedExecutionId: string | null = null;
      try {
        const result = await handleMasonEngineeringMessage({
          userId,
          companyId,
          message: proactiveObjective(candidate.sighting, candidate.triage),
          requesterAuthorization: { role: "founder", verified: true, source: "trusted_runtime" },
          correlationId: `proactive:${fingerprintShort(item.fingerprint)}`,
        });
        if (result.status !== "blocked") {
          dispatchedExecutionId = result.diagnostics?.executionId ?? null;
        }
      } catch (error) {
        console.error(
          "[mason-proactive] dispatch failed for fingerprint",
          item.fingerprint,
          error instanceof Error ? error.message : String(error),
        );
      }
      if (dispatchedExecutionId) {
        const recorded = await appendPayload({
          userId,
          companyId,
          issueExecutionId: proactiveIssueExecutionId(item.fingerprint),
          payload: buildProactiveDispatchPayload({
            fingerprint: item.fingerprint,
            dispatchedExecutionId,
          }),
          idempotencyParts: ["dispatched", shortToken(dispatchedExecutionId)],
        });
        if (recorded) {
          summary.dispatched += 1;
          summary.dispatchesToday += 1;
        } else {
          summary.deferred += 1;
        }
      } else {
        summary.deferred += 1;
      }
    }
  }

  return summary;
}

// ---------------------------------------------------------------------------
// Founder clear (§3.3: parked "until the Founder clears it")
// ---------------------------------------------------------------------------

export async function clearParkedFingerprint(input: {
  userId: string;
  companyId: string;
  fingerprint: string;
}): Promise<{ cleared: boolean; reason: string }> {
  const events = await listMasonCompanyHistory({
    userId: input.userId,
    companyId: input.companyId,
    limit: 1000,
  }).catch(() => [] as MasonExecutionLedgerEvent[]);
  const state = deriveProactiveIssueStates(events).get(input.fingerprint);
  if (!state) return { cleared: false, reason: "unknown_fingerprint" };
  if (state.status !== "parked") return { cleared: false, reason: "not_parked" };
  const appended = await appendPayload({
    userId: input.userId,
    companyId: input.companyId,
    issueExecutionId: proactiveIssueExecutionId(input.fingerprint),
    payload: buildFingerprintClearedPayload({ fingerprint: input.fingerprint }),
    // Keyed to the park being cleared: a repeat clear of the same park
    // is a no-op at the state check above, and this key keeps even a
    // raced duplicate from writing a second record.
    idempotencyParts: ["cleared", shortToken(state.parkedAt ?? "")],
  });
  return appended
    ? { cleared: true, reason: "cleared" }
    : { cleared: false, reason: "append_failed" };
}
