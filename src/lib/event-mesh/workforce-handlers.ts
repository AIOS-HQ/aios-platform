import "server-only";

import { createWorkforceClient } from "@/lib/event-mesh/workforce-client";
import { emitActivity } from "@/lib/harmony/os/events";
import {
  readCanonicalWorkforceEnvelope,
  respondToTask,
  transitionCanonicalWorkforceEnvelope,
  type AgentMessage,
  type CanonicalWorkforceEnvelope,
} from "@/lib/harmony/agents/a2a";
import { resumeApprovedExecution } from "@/lib/harmony/autonomy/execution-resumption";
import { certifyWorkforceAgent } from "@/lib/workforce/certification";
import {
  ENDPOINT_AGENT_KEY,
  getAiosAgent,
  isFounderOnlyAgent,
  isPseudoAgentKey,
  type AiosAgentKey,
} from "@/lib/workforce/registry";
import { handleMasonEngineeringMessage } from "@/lib/workforce/mason-action";
import {
  assertMasonExecutionAllowed,
  recordMasonExecutionHalt,
} from "@/lib/workforce/autonomy";
import { runConnectorCapability } from "@/lib/integrations/connector-runtime";
import { classifyCommunicationRisk } from "@/lib/workforce/ambassador";
import type { WorkItem } from "@/types/database";
import type { EventDelivery, EventMeshConsumer } from "@/lib/event-mesh/types";
import type { AiosAgent } from "@/lib/workforce/registry";

const SUPPORTED_WORKERS: ReadonlySet<AiosAgentKey> = new Set([
  "harmony",
  "auditor",
  "mason",
  "catalyst",
  "ambassador",
  "atlas",
  "pulse",
  "horizon",
  "aegis",
  "ledger",
]);

/**
 * Every registered worker now has a runtime branch in
 * `dispatchToWorkerRuntime` (added in the Founder Beta completion pass).
 * Each branch calls the specialist's real service layer — the same code
 * the UI/server actions call — and maps its result onto DispatchOutcome.
 * Heavy service modules are imported dynamically inside each branch so a
 * failure in one specialist's dependency graph cannot break the others,
 * and so the worker's module graph stays free of import cycles.
 */

type DispatchOutcome = {
  kind: "completed" | "awaiting_approval" | "blocked" | "failed" | "escalated" | "unsupported_runtime" | "invalid_payload";
  summary: string;
  policyOutcome: "allowed" | "approval_required" | "denied" | "unsupported";
};

async function loadAgentMessage(userId: string, messageId: string): Promise<AgentMessage | null> {
  const supabase = await createWorkforceClient();
  const { data, error } = await supabase
    .from("agent_messages")
    .select("*")
    .eq("user_id", userId)
    .eq("id", messageId)
    .maybeSingle();
  if (error) {
    console.error("[event-mesh/workforce] load message", error.message);
    return null;
  }
  return (data as AgentMessage | null) ?? null;
}

async function saveEnvelopeState(
  userId: string,
  messageId: string,
  message: AgentMessage,
  next: CanonicalWorkforceEnvelope["execution"]["status"],
  opts?: { reason?: string | null; approvalId?: string | null },
): Promise<void> {
  const current = readCanonicalWorkforceEnvelope(message);
  if (!current) return;
  const envelope = transitionCanonicalWorkforceEnvelope(current, next, {
    reason: opts?.reason,
    approvalId: opts?.approvalId,
  });
  const context = {
    ...(message.context ?? {}),
    envelope,
    correlationId: envelope.trace.correlationId,
  };
  const supabase = await createWorkforceClient();
  await supabase
    .from("agent_messages")
    .update({ context })
    .eq("user_id", userId)
    .eq("id", messageId);
}

async function markMessageStatus(userId: string, messageId: string, status: AgentMessage["status"], outcome?: string): Promise<boolean> {
  const supabase = await createWorkforceClient();
  const { data, error } = await supabase
    .from("agent_messages")
    .update({ status, ...(outcome ? { outcome: outcome.slice(0, 8000) } : {}) })
    .eq("user_id", userId)
    .eq("id", messageId)
    .in("status", ["delegated", "in_progress", "awaiting_approval"])
    .select("id")
    .maybeSingle();
  if (error) {
    console.error("[event-mesh/workforce] mark message", error.message);
    return false;
  }
  return Boolean(data);
}

function eventMeshExecutionEnabled(): boolean {
  return process.env.AIOS_EVENT_MESH_WORKFORCE_EXECUTION === "true";
}

function hasRegisteredRuntime(agent: AiosAgent): boolean {
  return getAiosAgent(agent.key) !== null;
}

function extractExecutionId(event: EventDelivery["event"]): string | null {
  const executionId = typeof event.context?.executionId === "string" ? event.context.executionId.trim() : "";
  return executionId ? executionId : null;
}

function traceTail(event: EventDelivery["event"], executionId: string): string {
  return `company=${event.companyId ?? "none"} execution=${executionId} correlation=${event.correlationId} causation=${event.causationId ?? "none"}`;
}

function validateRecipient(event: EventDelivery["event"], message: AgentMessage): string | null {
  const eventRecipient = event.targetAgent;
  if (!eventRecipient) return "missing_recipient";
  // Named workers plus registered pseudo-agent routing targets (endpoint).
  if (
    !SUPPORTED_WORKERS.has(eventRecipient as AiosAgentKey) &&
    !isPseudoAgentKey(eventRecipient)
  ) {
    return "unknown_recipient";
  }
  if (eventRecipient !== message.to_agent) return "wrong_recipient";
  return null;
}

function parseJsonBody(body: string): Record<string, unknown> | null {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function extractAmbassadorMessagePayload(message: AgentMessage): { conversationId: string; body: string } | null {
  const context = (message.context ?? {}) as Record<string, unknown>;
  const conversationId = typeof context.conversationId === "string" ? context.conversationId : null;
  const outgoingBody = typeof context.outgoingBody === "string" ? context.outgoingBody : null;
  if (conversationId && outgoingBody) return { conversationId, body: outgoingBody };

  const payload = parseJsonBody(message.body);
  if (!payload) return null;
  const cid = typeof payload.conversationId === "string" ? payload.conversationId : null;
  const body = typeof payload.body === "string" ? payload.body : null;
  if (!cid || !body) return null;
  return { conversationId: cid, body };
}

function extractHarmonyWorkItemPayload(message: AgentMessage): { workItemId: string } | null {
  const context = (message.context ?? {}) as Record<string, unknown>;
  const workItemId = typeof context.workItemId === "string" ? context.workItemId : null;
  if (workItemId) return { workItemId };
  const payload = parseJsonBody(message.body);
  if (!payload) return null;
  const wid = typeof payload.workItemId === "string" ? payload.workItemId : null;
  return wid ? { workItemId: wid } : null;
}

function extractCatalystConnectorMapping(message: AgentMessage): {
  connectorId: string;
  capabilityId: string;
  params: Record<string, unknown>;
} | null {
  const context = (message.context ?? {}) as Record<string, unknown>;
  const connectorId = typeof context.connectorId === "string" ? context.connectorId : null;
  const capabilityId = typeof context.capabilityId === "string" ? context.capabilityId : null;
  const params = context.connectorParams && typeof context.connectorParams === "object" && !Array.isArray(context.connectorParams)
    ? (context.connectorParams as Record<string, unknown>)
    : {};
  if (connectorId && capabilityId) return { connectorId, capabilityId, params };

  const payload = parseJsonBody(message.body);
  if (!payload) return null;
  const c = typeof payload.connectorId === "string" ? payload.connectorId : null;
  const cap = typeof payload.capabilityId === "string" ? payload.capabilityId : null;
  const p = payload.params && typeof payload.params === "object" && !Array.isArray(payload.params)
    ? (payload.params as Record<string, unknown>)
    : {};
  if (!c || !cap) return null;
  return { connectorId: c, capabilityId: cap, params: p };
}

async function loadHarmonyWorkItem(userId: string, companyId: string, workItemId: string): Promise<Record<string, unknown> | null> {
  const supabase = await createWorkforceClient();
  const { data, error } = await supabase
    .from("work_items")
    .select("*")
    .eq("id", workItemId)
    .eq("user_id", userId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) {
    console.error("[event-mesh/workforce] load work item", error.message);
    return null;
  }
  return (data as Record<string, unknown> | null) ?? null;
}

function failedOutcome(prefix: string, error: unknown, event: EventDelivery["event"], executionId: string): DispatchOutcome {
  return {
    kind: "failed",
    summary: `${prefix}:${error instanceof Error ? error.message : "unknown_error"} | ${traceTail(event, executionId)}`,
    policyOutcome: "denied",
  };
}

/** Auditor: run the real governance sweep (posture → Julius, risk findings → remediation work items). */
async function dispatchAuditor(message: AgentMessage, event: EventDelivery["event"], executionId: string): Promise<DispatchOutcome> {
  try {
    const { runGovernanceSweep, runAudit } = await import("@/lib/agents/auditor/service");
    const sweep = await runGovernanceSweep(message.user_id, message.company_id);
    if (!sweep.ok) {
      return {
        kind: "blocked",
        summary: `auditor_no_company_scope:${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    }
    const report = await runAudit(message.user_id, message.company_id);
    // Round 19: the proactive watch rides the Auditor's governance
    // heartbeat — this platform has no cron daemon, and dispatched
    // sweeps (envelopes carry scheduledFor) are its periodic trigger.
    // The pass files/queues what the sweep and Mason's own ledger
    // show, parks twice-failed fingerprints, and dispatches only
    // proven-shape fixes through the governed handler. Fail-open, like
    // the sweep's own side effects: a watch failure never fails the
    // Auditor's dispatch.
    let proactive = "proactive_watch=skipped";
    try {
      const { runMasonProactiveWatch } = await import(
        "@/lib/harmony/autonomy/mason-proactive-data"
      );
      const watch = await runMasonProactiveWatch({
        userId: message.user_id,
        companyId: message.company_id,
      });
      proactive = `proactive:filed=${watch.filed}:never_touch=${watch.neverTouch}:parked=${watch.parkedNow}:dispatched=${watch.dispatched}:deferred=${watch.deferred}:halted=${watch.halted}`;
    } catch {
      proactive = "proactive_watch=failed_open";
    }
    return {
      kind: "completed",
      summary: `auditor_sweep:posture=${report.posture}:score=${report.score}:remediations=${sweep.remediations}:${report.summary}:${proactive} | ${traceTail(event, executionId)}`,
      policyOutcome: "allowed",
    };
  } catch (error) {
    return failedOutcome("auditor_failed", error, event, executionId);
  }
}

/** Atlas: steward the org brain — recall relevant Julius context for the task and record the knowledge work. */
async function dispatchAtlas(message: AgentMessage, event: EventDelivery["event"], executionId: string): Promise<DispatchOutcome> {
  try {
    const { juliusRecall, juliusRemember, getJuliusAwareness } = await import("@/lib/julius/wiring");
    const query = `${message.subject}\n${message.body ?? ""}`.trim();
    const recalled = await juliusRecall(message.user_id, message.company_id, query, 6);
    const awareness = await getJuliusAwareness(message.user_id, message.company_id);
    const recalledTitles = recalled.map((entry) => entry.title).slice(0, 6);
    await juliusRemember({
      userId: message.user_id,
      companyId: message.company_id,
      agent: "atlas",
      kind: "knowledge",
      title: `Knowledge task: ${message.subject}`.slice(0, 200),
      content:
        `Delegated knowledge task processed by Atlas. Recalled ${recalled.length} relevant Julius entries` +
        `${recalledTitles.length ? `: ${recalledTitles.join("; ")}` : ""}. ` +
        `Org awareness total: ${awareness.total} entries. Task: ${(message.body ?? "").slice(0, 1000)}`,
      refs: { kind: "a2a_task", messageId: message.id },
      importance: 3,
    });
    return {
      kind: "completed",
      summary: `atlas_knowledge_task:recalled=${recalled.length}:awareness_total=${awareness.total} | ${traceTail(event, executionId)}`,
      policyOutcome: "allowed",
    };
  } catch (error) {
    return failedOutcome("atlas_failed", error, event, executionId);
  }
}

/** Pulse: run the runtime probe suite and record the health posture to Julius. */
async function dispatchPulse(message: AgentMessage, event: EventDelivery["event"], executionId: string): Promise<DispatchOutcome> {
  try {
    const { runtimeHealthOrchestrator } = await import("@/lib/runtime/health-orchestrator");
    const { countUnresolvedOps } = await import("@/lib/observability/ops");
    const { juliusRemember } = await import("@/lib/julius/wiring");
    const summary = await runtimeHealthOrchestrator.getSummary({
      userId: message.user_id,
      companyId: message.company_id,
    });
    const unresolved = await countUnresolvedOps(message.user_id);
    await juliusRemember({
      userId: message.user_id,
      companyId: message.company_id,
      agent: "pulse",
      kind: "activity",
      title: `Runtime health check — ${summary.status}`,
      content: `Pulse health sweep: status=${summary.status}, probes=${summary.probes.length}, unresolved ops events=${unresolved}.`,
      refs: { kind: "health_sweep", status: summary.status, unresolvedOps: unresolved },
      importance: summary.status === "healthy" ? 2 : 4,
    }).catch(() => false);
    return {
      kind: "completed",
      summary: `pulse_health:status=${summary.status}:probes=${summary.probes.length}:unresolved_ops=${unresolved} | ${traceTail(event, executionId)}`,
      policyOutcome: "allowed",
    };
  } catch (error) {
    return failedOutcome("pulse_failed", error, event, executionId);
  }
}

/** Horizon: run the executive-intelligence pass, which generates and files autonomous objective proposals. */
async function dispatchHorizon(message: AgentMessage, event: EventDelivery["event"], executionId: string): Promise<DispatchOutcome> {
  try {
    const { listObjectives } = await import("@/lib/workforce/objectives");
    const { buildHarmonyExecutiveIntelligence } = await import("@/lib/harmony/executive-intelligence");
    const before = await listObjectives(message.user_id, { companyId: message.company_id, limit: 300 });
    const beforeIds = new Set(before.map((o) => o.id));
    await buildHarmonyExecutiveIntelligence(message.user_id, message.company_id);
    const after = await listObjectives(message.user_id, { companyId: message.company_id, limit: 300 });
    const created = after.filter((o) => !beforeIds.has(o.id));
    return {
      kind: "completed",
      summary: `horizon_proposals:created=${created.length}:${created.map((o) => o.title).join("; ").slice(0, 500)} | ${traceTail(event, executionId)}`,
      policyOutcome: "allowed",
    };
  } catch (error) {
    return failedOutcome("horizon_failed", error, event, executionId);
  }
}

/** Ledger: compile the records posture (approvals, activity, financial snapshot) and write it to Julius. */
async function dispatchLedger(message: AgentMessage, event: EventDelivery["event"], executionId: string): Promise<DispatchOutcome> {
  try {
    const { listApprovals } = await import("@/lib/data/os/approvals");
    const { listActivity } = await import("@/lib/data/os/activity");
    const { getCompanyFinancialSnapshot } = await import("@/lib/ledger");
    const { juliusRemember } = await import("@/lib/julius/wiring");
    const approvals = await listApprovals({ companyId: message.company_id });
    const pending = approvals.filter((a) => a.status === "pending").length;
    const activity = await listActivity({ companyId: message.company_id, limit: 25 });
    const snapshot = await getCompanyFinancialSnapshot(message.company_id);
    const finance =
      snapshot.runwayMonths != null || snapshot.burnRate != null
        ? `:runway_months=${snapshot.runwayMonths ?? "unknown"}:burn=${snapshot.burnRate ?? "unknown"}`
        : ":finance=not_configured";
    await juliusRemember({
      userId: message.user_id,
      companyId: message.company_id,
      agent: "ledger",
      kind: "activity",
      title: "Records posture compiled by Ledger",
      content: `Approvals: ${approvals.length} total, ${pending} pending. Recent activity events: ${activity.length}. Financial snapshot${finance}.`,
      refs: { kind: "records_posture", approvals: approvals.length, pending, activity: activity.length },
      importance: 3,
    }).catch(() => false);
    return {
      kind: "completed",
      summary: `ledger_records:approvals=${approvals.length}:pending=${pending}:activity=${activity.length}${finance} | ${traceTail(event, executionId)}`,
      policyOutcome: "allowed",
    };
  } catch (error) {
    return failedOutcome("ledger_failed", error, event, executionId);
  }
}

/**
 * Aegis: protective assessment of the delegated task itself — secret scan of
 * the task text plus a risk verdict recorded to Julius. Destructive or
 * approval-class work is never executed by Aegis; it is parked for the
 * founder's approval with the assessment attached.
 */
async function dispatchAegis(message: AgentMessage, event: EventDelivery["event"], executionId: string): Promise<DispatchOutcome> {
  try {
    const { redactSecret } = await import("@/lib/integrations/secret-redaction");
    const { juliusRemember } = await import("@/lib/julius/wiring");
    const text = `${message.subject}\n${message.body ?? ""}`;
    const secretsDetected = redactSecret(text) !== text;
    const remember = (verdict: string) =>
      juliusRemember({
        userId: message.user_id,
        companyId: message.company_id,
        agent: "aegis",
        kind: "activity",
        title: `Protective assessment — ${verdict}`,
        content: `Aegis assessed delegated task "${message.subject}" (risk=${message.risk}). Secrets detected in task text: ${secretsDetected ? "yes" : "no"}. Verdict: ${verdict}.`,
        refs: { kind: "aegis_assessment", messageId: message.id, risk: message.risk, secretsDetected },
        importance: secretsDetected ? 5 : 3,
      }).catch(() => false);

    if (secretsDetected) {
      await remember("blocked_secrets_detected");
      return {
        kind: "blocked",
        summary: `aegis_blocked:secrets_detected_in_task_text | ${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    }
    if (message.risk === "destructive" || message.risk === "approval") {
      await remember("founder_approval_required");
      return {
        kind: "awaiting_approval",
        summary: `aegis_assessment:risk=${message.risk}:founder_approval_required | ${traceTail(event, executionId)}`,
        policyOutcome: "approval_required",
      };
    }
    await remember("routine_cleared");
    return {
      kind: "completed",
      summary: `aegis_assessment:risk=routine:no_secrets_detected | ${traceTail(event, executionId)}`,
      policyOutcome: "allowed",
    };
  } catch (error) {
    return failedOutcome("aegis_failed", error, event, executionId);
  }
}

async function dispatchToWorkerRuntime(message: AgentMessage, event: EventDelivery["event"], executionId: string): Promise<DispatchOutcome> {
  if (message.to_agent === ENDPOINT_AGENT_KEY) {
    // Harmony Endpoint bridge (repair plan §2.1): validate the payload
    // against the endpoint catalog, honor the kill switch, and
    // materialize a diagnostic job through the endpoint service layer.
    // Diagnostics only in Phase A — remediation dispatches are blocked
    // and audited inside the bridge. The endpoint module owns the logic;
    // it is imported dynamically like the other heavy branches.
    try {
      const { handleEndpointDispatch } = await import("@/lib/endpoint/dispatch");
      const { SupabaseEndpointStore } = await import("@/lib/endpoint/store-supabase");
      const outcome = await handleEndpointDispatch(new SupabaseEndpointStore(), message);
      return { ...outcome, summary: `${outcome.summary} | ${traceTail(event, executionId)}` };
    } catch (error) {
      return failedOutcome("endpoint_failed", error, event, executionId);
    }
  }

  if (message.to_agent === "auditor") return dispatchAuditor(message, event, executionId);
  if (message.to_agent === "atlas") return dispatchAtlas(message, event, executionId);
  if (message.to_agent === "pulse") return dispatchPulse(message, event, executionId);
  if (message.to_agent === "horizon") return dispatchHorizon(message, event, executionId);
  if (message.to_agent === "ledger") return dispatchLedger(message, event, executionId);
  if (message.to_agent === "aegis") return dispatchAegis(message, event, executionId);

  if (message.to_agent === "mason") {
    // Kill-switch checkpoint 2 of 5 (Round 16): the worker/Dispatch
    // route. The handler entry (checkpoint 1) would refuse as well, but
    // the mesh branch refuses here so the dispatch outcome itself is an
    // honest blocked — never a failed runtime call — and the halt is
    // written to the autonomy audit.
    const gate = await assertMasonExecutionAllowed(message.user_id);
    if (!gate.allowed) {
      await recordMasonExecutionHalt({
        userId: message.user_id,
        companyId: message.company_id ?? null,
        action: message.subject ?? "mason_dispatch",
        gate,
      });
      return {
        kind: "blocked",
        summary: `mason_halted:${gate.reason} | ${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    }
    try {
      const result = await handleMasonEngineeringMessage({
        userId: message.user_id,
        companyId: message.company_id,
        message: `${message.subject}\n\n${message.body ?? ""}`.trim(),
        requesterAuthorization: {
          // This branch only ever runs for Founder-actor events: the
          // envelope gate above (isFounderOnlyAgent(target) &&
          // event.actor.type !== "founder" → blocked) returns before the
          // single dispatchToWorkerRuntime call site whenever the actor is
          // not the Founder, and Mason is founder-only. Reflect that
          // verified actor — with role "system" Mason's own gate resolved
          // the requester to "subscriber" and denied access outright.
          // source stays "trusted_runtime" (not "approved_payload") and no
          // founderApproved flag is passed, so the default approval pause
          // still applies before any mutation.
          role: "founder",
          verified: true,
          source: "trusted_runtime",
        },
        correlationId: event.correlationId,
        causationId: event.causationId ?? event.eventId,
      });
      if (result.status === "completed") {
        return {
          kind: "completed",
          summary: `${result.summary} | ${traceTail(event, executionId)}`,
          policyOutcome: "allowed",
        };
      }
      return {
        kind: "failed",
        summary: `${result.summary} | ${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    } catch (error) {
      return {
        kind: "failed",
        summary: `${error instanceof Error ? error.message : "mason_runtime_failed"} | ${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    }
  }

  if (message.to_agent === "ambassador") {
    const payload = extractAmbassadorMessagePayload(message);
    if (!payload) {
      return {
        kind: "invalid_payload",
        summary: `ambassador_invalid_payload:${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    }
    // Ambassador's communication-safety policy (same rule as the comms send
    // path): high-risk topics always wait for the owner's approval.
    if (classifyCommunicationRisk(payload.body).highRisk) {
      return {
        kind: "awaiting_approval",
        summary: `ambassador_high_risk_content:founder_approval_required:${traceTail(event, executionId)}`,
        policyOutcome: "approval_required",
      };
    }
    try {
      const supabase = await createWorkforceClient();
      const { data: convData } = await supabase
        .from("conversations")
        .select("id, channel_id, company_id")
        .eq("id", payload.conversationId)
        .eq("user_id", message.user_id)
        .maybeSingle();
      const conversation = convData as { id: string; channel_id: string | null; company_id: string | null } | null;
      if (!conversation) {
        return {
          kind: "invalid_payload",
          summary: `ambassador_conversation_not_found:${payload.conversationId}:${traceTail(event, executionId)}`,
          policyOutcome: "denied",
        };
      }
      let channelKind: string | null = null;
      if (conversation.channel_id) {
        const { data: chData } = await supabase
          .from("channels")
          .select("kind")
          .eq("id", conversation.channel_id)
          .maybeSingle();
        channelKind = (chData as { kind?: string } | null)?.kind ?? null;
      }
      // Only the LinkedIn channel has a real delivery adapter today; every
      // other channel resolves to the mock adapter, which must never be
      // reported as a delivery. Block honestly instead.
      if (channelKind !== "linkedin") {
        return {
          kind: "blocked",
          summary: `ambassador_channel_not_live:${channelKind ?? "none"}:${traceTail(event, executionId)}`,
          policyOutcome: "denied",
        };
      }
      const { data: msgData, error: insertError } = await supabase
        .from("messages")
        .insert({
          user_id: message.user_id,
          conversation_id: payload.conversationId,
          direction: "outbound",
          body: payload.body,
          status: "queued",
        })
        .select("id")
        .single();
      if (insertError || !msgData) {
        return failedOutcome("ambassador_message_insert_failed", insertError ?? new Error("no_row"), event, executionId);
      }
      const messageRowId = (msgData as { id: string }).id;
      const { deliverMessageById } = await import("@/lib/harmony/comms/delivery");
      await deliverMessageById(supabase, message.user_id, messageRowId);
      const { data: afterData } = await supabase
        .from("messages")
        .select("status")
        .eq("id", messageRowId)
        .maybeSingle();
      const finalStatus = (afterData as { status?: string } | null)?.status;
      if (finalStatus === "sent") {
        return {
          kind: "completed",
          summary: `ambassador_delivered:linkedin:message=${messageRowId} | ${traceTail(event, executionId)}`,
          policyOutcome: "allowed",
        };
      }
      return {
        kind: "failed",
        summary: `ambassador_delivery_failed:linkedin:message=${messageRowId}:status=${finalStatus ?? "unknown"} | ${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    } catch (error) {
      return failedOutcome("ambassador_failed", error, event, executionId);
    }
  }

  if (message.to_agent === "harmony") {
    const payload = extractHarmonyWorkItemPayload(message);
    if (!payload) {
      return {
        kind: "invalid_payload",
        summary: `harmony_invalid_payload:${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    }
    const item = await loadHarmonyWorkItem(message.user_id, message.company_id, payload.workItemId);
    if (!item) {
      return {
        kind: "invalid_payload",
        summary: `harmony_missing_work_item:${payload.workItemId}:${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    }
    // Run the work item through the same governed execution path the
    // synchronous Harmony delegation uses (connector runtime / Mason /
    // provider, with its own approval gates inside).
    try {
      const { executeWorkItem } = await import("@/lib/harmony/os/execution");
      const supabase = await createWorkforceClient();
      const outcome = await executeWorkItem(supabase, message.user_id, item as unknown as WorkItem);
      if (outcome === "completed") {
        return {
          kind: "completed",
          summary: `harmony_work_item_completed:${payload.workItemId} | ${traceTail(event, executionId)}`,
          policyOutcome: "allowed",
        };
      }
      if (outcome === "awaiting_approval") {
        return {
          kind: "awaiting_approval",
          summary: `harmony_work_item_awaiting_approval:${payload.workItemId} | ${traceTail(event, executionId)}`,
          policyOutcome: "approval_required",
        };
      }
      return {
        kind: "blocked",
        summary: `harmony_work_item_blocked:${payload.workItemId} | ${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    } catch (error) {
      return failedOutcome("harmony_work_item_failed", error, event, executionId);
    }
  }

  if (message.to_agent === "catalyst") {
    const mapping = extractCatalystConnectorMapping(message);
    if (!mapping) {
      // No explicit connector mapping: fall back to Catalyst's generative
      // path — the same provider + persona the workforce chat and the
      // Harmony work-item execution use for content work. The generated
      // content is the deliverable and is recorded as the task outcome.
      try {
        const { getProvider } = await import("@/lib/ai/provider");
        const { buildAgentSystemPrompt } = await import("@/lib/workforce/agent-personas");
        const system = buildAgentSystemPrompt("catalyst");
        const text = await getProvider().generate(
          `${message.subject}\n\n${message.body ?? ""}`.trim(),
          system ?? undefined,
        );
        return {
          kind: "completed",
          summary: text.slice(0, 8000),
          policyOutcome: "allowed",
        };
      } catch (error) {
        return failedOutcome("catalyst_generation_failed", error, event, executionId);
      }
    }

    const connector = await runConnectorCapability(
      message.user_id,
      mapping.connectorId,
      mapping.capabilityId,
      mapping.params,
      { companyId: message.company_id },
    );

    if (connector.status === "pending") {
      return {
        kind: "awaiting_approval",
        summary: `catalyst_approval_pending:${connector.message}:${traceTail(event, executionId)}`,
        policyOutcome: "approval_required",
      };
    }
    if (connector.ok && connector.status === "executed") {
      return {
        kind: "completed",
        summary: `catalyst_completed:${connector.message}:${traceTail(event, executionId)}`,
        policyOutcome: "allowed",
      };
    }
    if (connector.status === "blocked") {
      return {
        kind: "blocked",
        summary: `catalyst_blocked:${connector.message}:${traceTail(event, executionId)}`,
        policyOutcome: "denied",
      };
    }
    return {
      kind: "failed",
      summary: `catalyst_failed:${connector.message}:${traceTail(event, executionId)}`,
      policyOutcome: "denied",
    };
  }

  return {
    kind: "unsupported_runtime",
    summary: `unsupported_runtime:${message.to_agent}:${traceTail(event, executionId)}`,
    policyOutcome: "unsupported",
  };
}

/**
 * Write the terminal Activity event for a finished dispatch DIRECTLY, in
 * the handler, before respondToTask runs.
 *
 * Why this exists (Service Bus write-back gap, found live 2026-12-30):
 * handleWorkforceTaskCreated acknowledges the delivery BEFORE execution —
 * on Service Bus that is receiver.completeMessage(), an irreversible
 * delete. The only "X completed" Activity write used to live at the END of
 * respondToTask (a2a.ts), after two Julius writes and a skill-learning
 * pass, and neither this handler nor the Service Bus adapter caught a
 * failure there — so any post-ack failure or handler-timeout rejection
 * lost the completion permanently: no redelivery (already completed), no
 * retry, no dead-letter, and no Activity row, even though the work itself
 * (e.g. the Auditor sweep) had run and its Julius report had regenerated.
 * On the Postgres transport the same failure was recoverable — ack/nack
 * are delivery-row updates and the Postgres adapter catches handler errors
 * and nacks the row back to retry — which is why the gap only appeared
 * after the Service Bus switch. Writing the row here first, and telling
 * respondToTask not to write it a second time, makes the completion
 * materialize in activity_events regardless of what the best-effort
 * response chain does afterwards. The summary format matches
 * respondToTask's exactly ("<Agent> completed: <subject>").
 */
async function emitTerminalActivity(input: {
  userId: string;
  companyId: string;
  agentName: string;
  status: "completed" | "blocked";
  subject: string;
  messageId: string;
}): Promise<void> {
  await emitActivity({
    userId: input.userId,
    companyId: input.companyId,
    actorType: "agent",
    kind: input.status === "blocked" ? "system" : "agent_action",
    summary: `${input.agentName} ${input.status}: ${input.subject}`,
    refType: "agent_message",
    refId: input.messageId,
  });
}

/**
 * respondToTask after the terminal Activity row is already written: a
 * failure in its best-effort chain (Julius, skills, reflection, publishes)
 * must never take the dispatch's recorded outcome down with it, so it is
 * logged and swallowed here — the envelope state transition that follows
 * each call site still records the terminal state on the message itself.
 */
async function respondToTaskAfterActivity(
  params: Parameters<typeof respondToTask>[0],
): Promise<void> {
  try {
    await respondToTask({ ...params, emitActivity: false });
  } catch (error) {
    console.error(
      "[event-mesh/workforce] respondToTask failed after terminal activity write",
      error instanceof Error ? error.message : String(error),
    );
  }
}

export async function handleWorkforceTaskCreated(delivery: EventDelivery): Promise<void> {
  const { event } = delivery;
  const userId = event.userId;
  const messageId = event.taskRef?.type === "agent_message" ? event.taskRef.id : null;
  if (!userId || !event.companyId || !messageId) {
    await delivery.deadLetter("workforce_task_missing_reference");
    return;
  }

  const message = await loadAgentMessage(userId, messageId);
  if (!message) {
    await delivery.deadLetter("agent_message_not_found");
    return;
  }

  const recipientError = validateRecipient(event, message);
  if (recipientError) {
    await saveEnvelopeState(userId, messageId, message, "dead_lettered", { reason: recipientError });
    await delivery.deadLetter(recipientError);
    return;
  }

  if (message.company_id !== event.companyId) {
    await saveEnvelopeState(userId, messageId, message, "dead_lettered", { reason: "company_scope_mismatch" });
    await delivery.deadLetter("company_scope_mismatch");
    return;
  }

  const executionId = extractExecutionId(event);
  if (!executionId) {
    await saveEnvelopeState(userId, messageId, message, "dead_lettered", { reason: "missing_execution_context" });
    await delivery.deadLetter("missing_execution_context");
    return;
  }

  if (!event.correlationId || !event.traceId) {
    await saveEnvelopeState(userId, messageId, message, "dead_lettered", { reason: "missing_correlation_context" });
    await delivery.deadLetter("missing_correlation_context");
    return;
  }

  if (message.status === "awaiting_approval") {
    await saveEnvelopeState(userId, messageId, message, "awaiting_approval", {
      approvalId: event.approvalId,
      reason: "approval_pending",
    });
    await delivery.acknowledge();
    return;
  }

  if (message.status === "completed" || message.status === "blocked") {
    await delivery.acknowledge();
    return;
  }

  const target = getAiosAgent(message.to_agent);
  if (!target) {
    await markMessageStatus(userId, messageId, "blocked", "Unknown target agent rejected by Event Mesh.");
    await saveEnvelopeState(userId, messageId, message, "dead_lettered", { reason: "unknown_target_agent" });
    await delivery.acknowledge();
    return;
  }

  if (isFounderOnlyAgent(target.key) && event.actor.type !== "founder") {
    await respondToTask({
      userId,
      companyId: event.companyId,
      parentId: message.id,
      fromAgent: target.key,
      status: "blocked",
      outcome: "Founder-only agent work cannot run from a non-Founder event.",
    });
    await saveEnvelopeState(userId, messageId, message, "blocked", { reason: "founder_only_policy_denied" });
    await delivery.acknowledge();
    return;
  }

  // Pseudo-agent targets (endpoint) have no runtime contract or connector
  // dependencies for the certification sweep to evaluate — their readiness
  // gates live in their own module (for endpoint: autonomy kill switch /
  // lockdown, the closed operation catalog, and tenant scope, all enforced
  // inside the dispatch branch). Named agents always certify.
  const certification = isPseudoAgentKey(target.key)
    ? null
    : await certifyWorkforceAgent(target, { userId });
  const hardBlocker =
    certification?.dependencyReadiness.some(
      (dep) => dep.required && dep.blockers.length > 0,
    ) ?? false;
  if (
    (certification && (hardBlocker || certification.status === "blocked")) ||
    !hasRegisteredRuntime(target)
  ) {
    await respondToTask({
      userId,
      companyId: event.companyId,
      parentId: message.id,
      fromAgent: target.key,
      status: "blocked",
      outcome: `Event Mesh blocked ${target.name}: ${certification?.blockers[0] ?? "runtime is not ready."}`,
    });
    await saveEnvelopeState(userId, messageId, message, "blocked", {
      reason: certification?.blockers[0] ?? "runtime_not_ready",
    });
    await delivery.acknowledge();
    return;
  }

  await saveEnvelopeState(userId, messageId, message, "acknowledged", { approvalId: event.approvalId });
  await delivery.acknowledge();

  if (!eventMeshExecutionEnabled()) {
    const claimed = await markMessageStatus(userId, messageId, "in_progress");
    if (claimed) {
      await saveEnvelopeState(userId, messageId, message, "in_progress");
      await emitActivity({
        userId,
        companyId: event.companyId,
        actorType: "agent",
        kind: "agent_action",
        summary: `Event Mesh delivered ${message.subject} to ${target.name}; asynchronous execution is in shadow mode.`,
        refType: "agent_message",
        refId: message.id,
      });
    }
    return;
  }

  const outcome = await dispatchToWorkerRuntime(message, event, executionId);

  if (outcome.kind === "completed") {
    await emitTerminalActivity({
      userId,
      companyId: event.companyId,
      agentName: target.name,
      status: "completed",
      subject: message.subject,
      messageId: message.id,
    });
    await respondToTaskAfterActivity({
      userId,
      companyId: event.companyId,
      parentId: message.id,
      fromAgent: target.key,
      status: "completed",
      outcome: outcome.summary.slice(0, 8000),
    });
    await saveEnvelopeState(userId, messageId, message, "completed");
    return;
  }

  if (outcome.kind === "awaiting_approval") {
    await markMessageStatus(userId, message.id, "awaiting_approval", outcome.summary);
    await saveEnvelopeState(userId, messageId, message, "awaiting_approval", {
      approvalId: event.approvalId,
      reason: "approval_pending",
    });
    return;
  }

  if (outcome.kind === "escalated") {
    await emitTerminalActivity({
      userId,
      companyId: event.companyId,
      agentName: getAiosAgent("harmony")?.name ?? "harmony",
      status: "blocked",
      subject: message.subject,
      messageId: message.id,
    });
    await respondToTaskAfterActivity({
      userId,
      companyId: event.companyId,
      parentId: message.id,
      fromAgent: "harmony",
      status: "blocked",
      outcome: outcome.summary.slice(0, 8000),
    });
    await saveEnvelopeState(userId, messageId, message, "blocked", { reason: "escalated" });
    return;
  }

  const blockedReason = outcome.kind === "unsupported_runtime"
    ? "unsupported_runtime"
    : outcome.kind === "invalid_payload"
      ? "invalid_payload"
      : outcome.kind === "blocked"
        ? "blocked"
        : "failed";

  await emitTerminalActivity({
    userId,
    companyId: event.companyId,
    agentName: target.name,
    status: "blocked",
    subject: message.subject,
    messageId: message.id,
  });
  await respondToTaskAfterActivity({
    userId,
    companyId: event.companyId,
    parentId: message.id,
    fromAgent: target.key,
    status: "blocked",
    outcome: `${outcome.summary} | policy=${outcome.policyOutcome}`.slice(0, 8000),
  });
  await saveEnvelopeState(userId, messageId, message, "blocked", { reason: blockedReason });
}

export async function handleApprovalResolved(delivery: EventDelivery): Promise<void> {
  const { event } = delivery;
  if (!event.userId || !event.approvalId) {
    await delivery.deadLetter("approval_event_missing_reference");
    return;
  }
  if (event.payload.status === "rejected" || event.payload.resumed === true) {
    await delivery.acknowledge();
    return;
  }
  const outcome = await resumeApprovedExecution(event.userId, event.approvalId, event.companyId);
  if (!outcome.ok) {
    await delivery.negativeAcknowledge(outcome.error ?? "approval_resume_failed", { retry: true, delayMs: 5000 });
    return;
  }
  await delivery.acknowledge();
}

/** The workforce consumer's checkpoint identity (env-overridable). */
export function getWorkforceConsumerName(): string {
  return process.env.AIOS_EVENT_MESH_WORKFORCE_CONSUMER ?? "aios-workforce-dispatcher";
}

export function createWorkforceEventConsumer(): EventMeshConsumer {
  return {
    consumerName: getWorkforceConsumerName(),
    eventTypes: ["workforce.task.created", "approval.resolved"],
    concurrency: Number(process.env.AIOS_EVENT_MESH_WORKFORCE_CONCURRENCY ?? 2),
    retryPolicy: { maximumAttempts: 5, initialDelayMs: 1000, backoffMultiplier: 2, maximumDelayMs: 30000 },
    handler: async (delivery) => {
      if (delivery.event.eventType === "workforce.task.created") return handleWorkforceTaskCreated(delivery);
      if (delivery.event.eventType === "approval.resolved") return handleApprovalResolved(delivery);
      await delivery.acknowledge();
    },
  };
}
