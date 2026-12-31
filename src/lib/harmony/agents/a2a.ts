import "server-only";

import { randomUUID } from "node:crypto";
import { createWorkforceClient } from "@/lib/event-mesh/workforce-client";
import {
  appendSkillContext,
  consultCompanySkills,
  recordSkillConsultation,
} from "@/lib/company-skills/utilization";
import { emitActivity } from "@/lib/harmony/os/events";
import { juliusRecall, juliusRemember } from "@/lib/julius/wiring";
import {
  appendOrganizationalContext,
  buildOrganizationalIntelligence,
} from "@/lib/organizational-intelligence/engine";
import {
  appendAdaptivePlan,
  buildAdaptiveExecutionPlan,
} from "@/lib/harmony/adaptive-planning";
import { getAiosAgent } from "@/lib/workforce/registry";
import { eventForReference, publishAiosEventBestEffort } from "@/lib/event-mesh/publish";

/**
 * Agent-to-Agent (A2A) communication — the AIOS workforce collaboration layer.
 *
 * Agents send messages, delegate tasks, and respond with outcomes. Every send
 * pulls shared context from Julius (the AIOS-only org brain) and every response
 * writes the outcome back to Julius, so the workforce stays mutually aware.
 * Risky/write delegations are gated through the existing Approval Center
 * (approvals.agent_message_id) — the founder stays in the loop. Every action is
 * emitted to the activity feed so the Auditor and Command Center can see it.
 *
 * Company-scoped + owner-private (RLS). AIOS and AirBid never mix.
 * Degrades gracefully until the agent_messages migration is applied.
 */

export type AgentMessageKind = "message" | "task" | "response";
export type AgentMessageStatus =
  | "open"
  | "delegated"
  | "in_progress"
  | "completed"
  | "blocked"
  | "awaiting_approval";
export type AgentMessageRisk = "routine" | "approval" | "destructive";

export interface AgentMessage {
  id: string;
  user_id: string;
  company_id: string;
  from_agent: string;
  to_agent: string;
  kind: AgentMessageKind;
  status: AgentMessageStatus;
  risk: AgentMessageRisk;
  parent_id: string | null;
  subject: string;
  body: string;
  context: Record<string, unknown>;
  outcome: string | null;
  created_at: string;
  updated_at: string;
}

const RISK_TO_PRIORITY: Record<AgentMessageRisk, "low" | "medium" | "high"> = {
  routine: "low",
  approval: "medium",
  destructive: "high",
};

export type CanonicalWorkforceEnvelopeStatus =
  | "created"
  | "delegated"
  | "awaiting_approval"
  | "acknowledged"
  | "in_progress"
  | "completed"
  | "blocked"
  | "timed_out"
  | "dead_lettered";

export interface CanonicalWorkforceEnvelope {
  schemaVersion: 1;
  envelopeId: string;
  companyId: string;
  userId: string;
  execution: {
    status: CanonicalWorkforceEnvelopeStatus;
    createdAt: string;
    delegatedAt: string;
    acknowledgedAt: string | null;
    startedAt: string | null;
    completedAt: string | null;
    timedOutAt: string | null;
    deadLetteredAt: string | null;
    timeoutMs: number;
    attempts: number;
    maxAttempts: number;
  };
  trace: {
    correlationId: string;
    causationId: string | null;
    parentMessageId: string | null;
    approvalRequired: boolean;
    approvalId: string | null;
  };
  policy: {
    risk: AgentMessageRisk;
    requiresApproval: boolean;
    companyScopeEnforced: boolean;
  };
  delivery: {
    ackRequested: boolean;
    ackReceived: boolean;
    retryEligible: boolean;
    timeoutReason: string | null;
    deadLetterReason: string | null;
  };
  actor: {
    fromAgent: string;
    toAgent: string;
    kind: AgentMessageKind;
  };
}

const CANONICAL_ENVELOPE_VERSION = 1 as const;
const DEFAULT_ENVELOPE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_ENVELOPE_MAX_ATTEMPTS = 5;

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return { ...(value as Record<string, unknown>) };
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function readCanonicalWorkforceEnvelope(message: Pick<AgentMessage, "context">): CanonicalWorkforceEnvelope | null {
  const root = asRecord(message.context);
  const envelope = asRecord(root.envelope);
  if (envelope.schemaVersion !== CANONICAL_ENVELOPE_VERSION) return null;
  const execution = asRecord(envelope.execution);
  const trace = asRecord(envelope.trace);
  const policy = asRecord(envelope.policy);
  const delivery = asRecord(envelope.delivery);
  const actor = asRecord(envelope.actor);
  return {
    schemaVersion: CANONICAL_ENVELOPE_VERSION,
    envelopeId: asString(envelope.envelopeId) ?? "",
    companyId: asString(envelope.companyId) ?? "",
    userId: asString(envelope.userId) ?? "",
    execution: {
      status: ((asString(execution.status) as CanonicalWorkforceEnvelopeStatus | null) ?? "created"),
      createdAt: asString(execution.createdAt) ?? new Date().toISOString(),
      delegatedAt: asString(execution.delegatedAt) ?? new Date().toISOString(),
      acknowledgedAt: asString(execution.acknowledgedAt),
      startedAt: asString(execution.startedAt),
      completedAt: asString(execution.completedAt),
      timedOutAt: asString(execution.timedOutAt),
      deadLetteredAt: asString(execution.deadLetteredAt),
      timeoutMs: asNumber(execution.timeoutMs, DEFAULT_ENVELOPE_TIMEOUT_MS),
      attempts: asNumber(execution.attempts, 1),
      maxAttempts: asNumber(execution.maxAttempts, DEFAULT_ENVELOPE_MAX_ATTEMPTS),
    },
    trace: {
      correlationId: asString(trace.correlationId) ?? "",
      causationId: asString(trace.causationId),
      parentMessageId: asString(trace.parentMessageId),
      approvalRequired: Boolean(trace.approvalRequired),
      approvalId: asString(trace.approvalId),
    },
    policy: {
      risk: ((asString(policy.risk) as AgentMessageRisk | null) ?? "routine"),
      requiresApproval: Boolean(policy.requiresApproval),
      companyScopeEnforced: policy.companyScopeEnforced !== false,
    },
    delivery: {
      ackRequested: delivery.ackRequested !== false,
      ackReceived: Boolean(delivery.ackReceived),
      retryEligible: delivery.retryEligible !== false,
      timeoutReason: asString(delivery.timeoutReason),
      deadLetterReason: asString(delivery.deadLetterReason),
    },
    actor: {
      fromAgent: asString(actor.fromAgent) ?? "",
      toAgent: asString(actor.toAgent) ?? "",
      kind: ((asString(actor.kind) as AgentMessageKind | null) ?? "message"),
    },
  };
}

function _withCanonicalEnvelope(
  context: Record<string, unknown>,
  envelope: CanonicalWorkforceEnvelope,
): Record<string, unknown> {
  return {
    ...context,
    envelope,
    correlationId: envelope.trace.correlationId,
  };
}

export function createCanonicalWorkforceEnvelope(params: {
  messageId: string;
  userId: string;
  companyId: string;
  fromAgent: string;
  toAgent: string;
  kind: AgentMessageKind;
  risk: AgentMessageRisk;
  parentId?: string | null;
  causationId?: string | null;
  approvalRequired: boolean;
  now?: Date;
}): CanonicalWorkforceEnvelope {
  const nowIso = (params.now ?? new Date()).toISOString();
  return {
    schemaVersion: CANONICAL_ENVELOPE_VERSION,
    envelopeId: params.messageId,
    companyId: params.companyId,
    userId: params.userId,
    execution: {
      status: params.approvalRequired ? "awaiting_approval" : "delegated",
      createdAt: nowIso,
      delegatedAt: nowIso,
      acknowledgedAt: null,
      startedAt: null,
      completedAt: null,
      timedOutAt: null,
      deadLetteredAt: null,
      timeoutMs: DEFAULT_ENVELOPE_TIMEOUT_MS,
      attempts: 1,
      maxAttempts: DEFAULT_ENVELOPE_MAX_ATTEMPTS,
    },
    trace: {
      correlationId: params.parentId ?? params.messageId,
      causationId: params.causationId ?? params.parentId ?? null,
      parentMessageId: params.parentId ?? null,
      approvalRequired: params.approvalRequired,
      approvalId: null,
    },
    policy: {
      risk: params.risk,
      requiresApproval: params.approvalRequired,
      companyScopeEnforced: true,
    },
    delivery: {
      ackRequested: true,
      ackReceived: false,
      retryEligible: true,
      timeoutReason: null,
      deadLetterReason: null,
    },
    actor: {
      fromAgent: params.fromAgent,
      toAgent: params.toAgent,
      kind: params.kind,
    },
  };
}

export function transitionCanonicalWorkforceEnvelope(
  envelope: CanonicalWorkforceEnvelope,
  next: CanonicalWorkforceEnvelopeStatus,
  opts?: { now?: Date; approvalId?: string | null; reason?: string | null },
): CanonicalWorkforceEnvelope {
  const nowIso = (opts?.now ?? new Date()).toISOString();
  const cloned: CanonicalWorkforceEnvelope = {
    ...envelope,
    execution: { ...envelope.execution, status: next },
    trace: { ...envelope.trace },
    policy: { ...envelope.policy },
    delivery: { ...envelope.delivery },
    actor: { ...envelope.actor },
  };
  if (next === "acknowledged") {
    cloned.execution.acknowledgedAt = nowIso;
    cloned.delivery.ackReceived = true;
  }
  if (next === "in_progress") cloned.execution.startedAt = nowIso;
  if (next === "completed" || next === "blocked") cloned.execution.completedAt = nowIso;
  if (next === "timed_out") {
    cloned.execution.timedOutAt = nowIso;
    cloned.delivery.timeoutReason = opts?.reason ?? "delivery_timeout";
    cloned.delivery.retryEligible = cloned.execution.attempts < cloned.execution.maxAttempts;
  }
  if (next === "dead_lettered") {
    cloned.execution.deadLetteredAt = nowIso;
    cloned.delivery.deadLetterReason = opts?.reason ?? "dead_lettered";
    cloned.delivery.retryEligible = false;
  }
  if (opts?.approvalId) cloned.trace.approvalId = opts.approvalId;
  return cloned;
}


function riskRequiresApproval(risk: AgentMessageRisk): boolean {
  return risk === "approval" || risk === "destructive";
}

function agentName(key: string): string {
  return getAiosAgent(key)?.name ?? key;
}

/**
 * Send a message or delegate a task from one AIOS agent to another. Attaches
 * Julius context and routes risky/write actions to the Approval Center.
 */
export async function sendAgentMessage(params: {
  userId: string;
  companyId: string;
  fromAgent: string;
  toAgent: string;
  subject: string;
  body?: string;
  kind?: AgentMessageKind;
  risk?: AgentMessageRisk;
  parentId?: string | null;
  /** Attach shared Julius context at send time (default true). */
  attachJuliusContext?: boolean;
  /**
   * Caller-supplied structured context keys — the typed payload channel
   * for dispatches whose handler reads structured fields from message
   * context (the Catalyst connector-mapping pattern; the endpoint
   * pseudo-agent's { deviceId, operation, params, kind } rides here).
   * Platform-attached context (Julius, skills, organization, adaptive
   * plan) is merged OVER these keys, so a caller can never spoof or
   * shadow platform context.
   */
  context?: Record<string, unknown>;
}): Promise<AgentMessage | null> {
  const subject = params.subject.trim();
  if (!subject) return null;
  if (!getAiosAgent(params.fromAgent) || !getAiosAgent(params.toAgent)) {
    console.error(
      "[a2a] unknown AIOS agent key(s)",
      params.fromAgent,
      params.toAgent,
    );
    return null;
  }

  const supabase = await createWorkforceClient();
  const kind: AgentMessageKind = params.kind ?? "message";
  const risk: AgentMessageRisk = params.risk ?? "routine";

  // Agent READ: shared org context before acting.
  let context: Record<string, unknown> = {};
  const consultation = await consultCompanySkills({
    userId: params.userId,
    companyId: params.companyId,
    agent: params.toAgent,
    purpose: kind === "task" ? "delegation" : "recommendation",
    query: `${subject}\n${params.body ?? ""}`,
    emit: false,
  });
  const organization = await buildOrganizationalIntelligence(params.userId, params.companyId, {
    limit: 300,
  });
  if (params.attachJuliusContext !== false) {
    const entries = await juliusRecall(params.userId, params.companyId, subject, 5);
    context = {
      query: subject,
      julius: entries.map((e) => ({ id: e.id, title: e.title, kind: e.kind })),
      companySkills: consultation.skills,
      organization: {
        strongestCollaboration: organization.strongestCollaboration,
        bottlenecks: organization.bottlenecks.slice(0, 3),
        planningContext: organization.planningContext,
      },
    };
  } else if (consultation.skills.length > 0) {
    context = {
      companySkills: consultation.skills,
      organization: {
        strongestCollaboration: organization.strongestCollaboration,
        bottlenecks: organization.bottlenecks.slice(0, 3),
        planningContext: organization.planningContext,
      },
    };
  }
  const plannedBody = appendOrganizationalContext(
    appendSkillContext(params.body, consultation),
    organization,
  );
  const adaptivePlan = await buildAdaptiveExecutionPlan({
    userId: params.userId,
    companyId: params.companyId,
    title: subject,
    detail: params.body,
    agent: params.toAgent,
    skills: consultation.skills,
    organization,
  });
  if (adaptivePlan) {
    context.adaptivePlan = {
      confidence: adaptivePlan.confidence,
      estimatedEffort: adaptivePlan.estimatedEffort,
      phases: adaptivePlan.phases.map((phase) => ({
        id: phase.id,
        title: phase.title,
        recommendedAgent: phase.recommendedAgent,
        approvalCheckpoint: phase.approvalCheckpoint,
        confidence: phase.confidence,
      })),
      approvalCheckpoints: adaptivePlan.approvalCheckpoints,
    };
  }
  if (params.context) {
    // Caller payload keys go UNDER the platform-attached context:
    // platform keys win any collision.
    context = { ...params.context, ...context };
  }
  const finalBody = adaptivePlan ? appendAdaptivePlan(plannedBody, adaptivePlan) : plannedBody;

  const gated = riskRequiresApproval(risk);
  const status: AgentMessageStatus = gated
    ? "awaiting_approval"
    : kind === "task"
      ? "delegated"
      : "open";

  const { data, error } = await supabase
    .from("agent_messages")
    .insert({
      user_id: params.userId,
      company_id: params.companyId,
      from_agent: params.fromAgent,
      to_agent: params.toAgent,
      kind,
      status,
      risk,
      parent_id: params.parentId ?? null,
      subject: subject.slice(0, 300),
      body: (finalBody ?? "").slice(0, 8000),
      context,
    })
    .select("*")
    .maybeSingle();

  if (error) {
    console.error("[a2a] sendAgentMessage", error.message);
    return null;
  }
  const message = data as AgentMessage | null;
  if (!message) return null;

  // Governance: risky/write delegations wait for founder approval.
  if (gated) {
    await supabase.from("approvals").insert({
      user_id: params.userId,
      company_id: params.companyId,
      agent_message_id: message.id,
      type: "content",
      title: `${agentName(params.fromAgent)} → ${agentName(params.toAgent)}: ${subject}`.slice(0, 200),
      summary: (params.body ?? subject).slice(0, 500),
      risk: RISK_TO_PRIORITY[risk],
    });
  }

  await emitActivity({
    userId: params.userId,
    companyId: params.companyId,
    actorType: "agent",
    kind: gated ? "approval" : "agent_action",
    summary: gated
      ? `${agentName(params.fromAgent)} requested approval to delegate to ${agentName(params.toAgent)}: ${subject}`
      : `${agentName(params.fromAgent)} → ${agentName(params.toAgent)}: ${subject}`,
    refType: "agent_message",
    refId: message.id,
  });
  if (consultation.skills.length > 0) {
    await recordSkillConsultation({
      userId: params.userId,
      companyId: params.companyId,
      agent: params.toAgent,
      consultation,
      sourceType: "agent_message",
      sourceId: message.id,
    });
  }
  // The Event Mesh workforce dispatcher dead-letters any task event that
  // arrives without an execution identity, so stamp one at publish time:
  // reuse the identity the canonical envelope already carries when there
  // is one, otherwise mint a fresh id for this execution.
  const executionId =
    asString(message.context?.executionId) ??
    readCanonicalWorkforceEnvelope(message)?.envelopeId ??
    randomUUID();
  await publishAiosEventBestEffort(eventForReference({
    eventType: kind === "task" ? "workforce.task.created" : "workforce.message.sent",
    userId: params.userId,
    companyId: params.companyId,
    sourceAgent: params.fromAgent,
    targetAgent: params.toAgent,
    risk,
    priority: risk === "destructive" ? "critical" : risk === "approval" ? "high" : "normal",
    taskRef: { type: "agent_message", id: message.id },
    payload: {
      kind,
      status,
      subject: message.subject,
      parentId: message.parent_id,
    },
    context: {
      traceSource: "a2a",
      gated,
      executionId,
    },
  }));
  if (gated) {
    await publishAiosEventBestEffort(eventForReference({
      eventType: "approval.requested",
      userId: params.userId,
      companyId: params.companyId,
      sourceAgent: params.fromAgent,
      targetAgent: params.toAgent,
      risk,
      priority: risk === "destructive" ? "critical" : "high",
      taskRef: { type: "agent_message", id: message.id },
      payload: {
        approvalSource: "agent_message",
        status: "awaiting_approval",
        subject: message.subject,
      },
      context: { traceSource: "a2a" },
    }));
  }

  return message;
}

/** Delegate a task to another agent (a `task`-kind message). */
export async function delegateTask(params: {
  userId: string;
  companyId: string;
  fromAgent: string;
  toAgent: string;
  subject: string;
  body?: string;
  risk?: AgentMessageRisk;
}): Promise<AgentMessage | null> {
  return sendAgentMessage({ ...params, kind: "task" });
}

/**
 * Respond to a delegated task: thread a response back to the requester, close
 * the parent with its outcome, and persist the outcome to Julius.
 */
export async function respondToTask(params: {
  userId: string;
  companyId: string;
  parentId: string;
  fromAgent: string;
  outcome: string;
  status?: "completed" | "blocked";
  /**
   * Set false when the caller has already written the completion/blocked
   * Activity event itself (the Event Mesh workforce handler does this
   * BEFORE calling respondToTask, because on the Service Bus transport the
   * delivery is already settled by then and any failure in this function's
   * later best-effort steps — Julius writes, skill learning, reflection,
   * mesh publishes — would otherwise take the Activity row down with it).
   * Defaults to true so every other caller keeps the historical behavior.
   */
  emitActivity?: boolean;
}): Promise<AgentMessage | null> {
  const outcome = params.outcome.trim();
  if (!outcome) return null;

  const supabase = await createWorkforceClient();
  const { data: parentData } = await supabase
    .from("agent_messages")
    .select("*")
    .eq("id", params.parentId)
    .eq("user_id", params.userId)
    .maybeSingle();
  const parent = parentData as AgentMessage | null;
  if (!parent) return null;

  const finalStatus = params.status ?? "completed";

  const { data, error } = await supabase
    .from("agent_messages")
    .insert({
      user_id: params.userId,
      company_id: params.companyId,
      from_agent: params.fromAgent,
      to_agent: parent.from_agent,
      kind: "response",
      status: finalStatus,
      risk: "routine",
      parent_id: parent.id,
      subject: `Re: ${parent.subject}`.slice(0, 300),
      body: outcome.slice(0, 8000),
      outcome: outcome.slice(0, 8000),
    })
    .select("*")
    .maybeSingle();
  if (error) {
    console.error("[a2a] respondToTask", error.message);
    return null;
  }

  await supabase
    .from("agent_messages")
    .update({ status: finalStatus, outcome: outcome.slice(0, 8000) })
    .eq("id", parent.id)
    .eq("user_id", params.userId);

  // Agent WRITE: persist the outcome to the org brain.
  await juliusRemember({
    userId: params.userId,
    companyId: params.companyId,
    agent: params.fromAgent,
    kind: "activity",
    title: `Agent outcome: ${parent.subject}`.slice(0, 300),
    content: outcome,
    refs: { agentMessageId: parent.id, kind: "a2a_response" },
  });

  // Shared intelligence: capture the lesson so the workforce and Harmony learn
  // from outcomes over time. Completions record reusable success patterns; blocks
  // record failures/blockers. Both land in the org brain Harmony reads from, so
  // Harmony continuously improves from the workforce's experience.
  await juliusRemember({
    userId: params.userId,
    companyId: params.companyId,
    agent: params.fromAgent,
    kind: "knowledge",
    title: `${finalStatus === "completed" ? "Pattern" : "Blocker"} — ${parent.subject}`.slice(0, 300),
    content:
      finalStatus === "completed"
        ? `Successful approach by ${agentName(params.fromAgent)} for "${parent.subject}": ${outcome}`
        : `${agentName(params.fromAgent)} was blocked on "${parent.subject}". Reason: ${outcome}`,
    refs: {
      agentMessageId: parent.id,
      kind: finalStatus === "completed" ? "lesson_success" : "lesson_blocked",
    },
    importance: finalStatus === "completed" ? 3 : 4,
  });

  try {
    const { learnCompanySkill } = await import("@/lib/company-skills/library");
    await learnCompanySkill({
      userId: params.userId,
      companyId: params.companyId,
      ownerAgent: params.fromAgent,
      title: parent.subject,
      summary: parent.body,
      outcome,
      success: finalStatus === "completed",
      source: "agent_message",
      sourceId: parent.id,
    });
  } catch (e) {
    console.error("[a2a] learnCompanySkill", e);
  }

  if (params.emitActivity !== false) {
    await emitActivity({
      userId: params.userId,
      companyId: params.companyId,
      actorType: "agent",
      kind: finalStatus === "blocked" ? "system" : "agent_action",
      summary: `${agentName(params.fromAgent)} ${
        finalStatus === "blocked" ? "blocked" : "completed"
      }: ${parent.subject}`,
      refType: "agent_message",
      refId: parent.id,
    });
  }

  // Event-driven executive reflection: a delegation outcome is a meaningful
  // execution event. Best-effort and fail-open (never blocks the response);
  // lazily imported to avoid an import cycle (the reflection engine reads
  // agent_messages).
  try {
    const { reflectAfterEvent } = await import("@/lib/harmony/reflection");
    await reflectAfterEvent(
      params.userId,
      params.companyId,
      finalStatus === "completed" ? "delegation_completed" : "delegation_blocked",
    );
  } catch (e) {
    console.error("[a2a] reflectAfterEvent", e);
  }
  await publishAiosEventBestEffort(eventForReference({
    eventType: finalStatus === "completed" ? "workforce.task.completed" : "workforce.task.blocked",
    userId: params.userId,
    companyId: params.companyId,
    sourceAgent: params.fromAgent,
    targetAgent: parent.from_agent,
    risk: "routine",
    priority: finalStatus === "blocked" ? "high" : "normal",
    taskRef: { type: "agent_message", id: parent.id },
    payload: {
      responseId: (data as AgentMessage | null)?.id ?? null,
      status: finalStatus,
      outcome: outcome.slice(0, 1000),
    },
    context: { traceSource: "a2a_response" },
  }));
  await publishAiosEventBestEffort(eventForReference({
    eventType: "workforce.response.created",
    userId: params.userId,
    companyId: params.companyId,
    sourceAgent: params.fromAgent,
    targetAgent: parent.from_agent,
    risk: "routine",
    priority: "normal",
    taskRef: { type: "agent_message", id: (data as AgentMessage | null)?.id ?? parent.id },
    payload: {
      parentId: parent.id,
      status: finalStatus,
    },
    context: { traceSource: "a2a_response" },
  }));

  return data as AgentMessage | null;
}

export async function listAgentMessages(
  userId: string,
  companyId: string,
  opts?: { limit?: number; agent?: string; status?: AgentMessageStatus },
): Promise<AgentMessage[]> {
  const supabase = await createWorkforceClient();
  let q = supabase
    .from("agent_messages")
    .select("*")
    .eq("user_id", userId)
    .eq("company_id", companyId);
  if (opts?.agent) q = q.or(`from_agent.eq.${opts.agent},to_agent.eq.${opts.agent}`);
  if (opts?.status) q = q.eq("status", opts.status);
  q = q.order("created_at", { ascending: false }).limit(opts?.limit ?? 50);

  const { data, error } = await q;
  if (error) {
    console.error("[a2a] listAgentMessages", error.message);
    return [];
  }
  return (data as AgentMessage[] | null) ?? [];
}

/** Count in-flight agent work (open/delegated/in-progress/awaiting approval). */
export async function countOpenAgentWork(
  userId: string,
  companyId: string,
): Promise<number> {
  const supabase = await createWorkforceClient();
  const { count, error } = await supabase
    .from("agent_messages")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("company_id", companyId)
    .in("status", ["open", "delegated", "in_progress", "awaiting_approval"]);
  if (error) {
    console.error("[a2a] countOpenAgentWork", error.message);
    return 0;
  }
  return count ?? 0;
}
