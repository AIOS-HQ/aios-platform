import "server-only";

/**
 * Harmony Endpoint — the dispatch bridge (Mason + Endpoint repair plan §2.1).
 *
 * This is the piece the prototype deliberately left unbuilt: it turns a
 * governed dispatch inside AIOS into a job on a computer.
 *
 * Send side: Harmony, Mason, or the Auditor's fleet-posture sweep calls
 * `requestEndpointDiagnostic`, which sends a task through the existing
 * fabric — sendAgentMessage addressed to the `endpoint` pseudo-agent
 * (src/lib/workforce/registry.ts) — carrying the structured payload
 * { deviceId, operation, params, kind } in message context, the same
 * pattern the Catalyst handler uses for { connectorId, capabilityId,
 * params }.
 *
 * Receive side: the event mesh delivers the task to the workforce
 * handler, which routes `endpoint` messages to `handleEndpointDispatch`
 * here. The handler, in order:
 *   1. extracts and validates the payload (malformed → invalid_payload);
 *   2. honors the platform emergency stops — autonomy kill_switch /
 *      lockdown are checked before any evaluation (repair plan §6.2);
 *   3. branches on the catalog mode of the operation (the catalog, not
 *      the caller's kind label, is authoritative):
 *      - read (diagnostic): materializes an endpoint_jobs row
 *        immediately through the endpoint service layer (jobs.ts),
 *        which validates the operation against the closed catalog,
 *        re-checks that the message's user_id + company_id own the
 *        device, and audits every outcome;
 *      - write (remediation): NEVER materializes from dispatch alone.
 *        It is validated (unknown op / invalid params / cross-tenant /
 *        revoked device → audited refusal), then either released by an
 *        exact standing pre-approval policy match (Founder's written
 *        policy, cleanup + DNS on his own devices only) or parked as an
 *        approval payload in the autonomy spine with the full §4.2
 *        contents, returning awaiting_approval. A human approval
 *        resumes it (execution-resumption.ts) and only then does the
 *        job exist. Remediation is never autonomy-approved.
 *
 * The outcome is the mesh's standard shape: "completed" means the job
 * was materialized and queued — the diagnostic itself completes
 * asynchronously when the device polls, executes, and posts its result
 * (poll/result routes). The summary says exactly that; it never claims
 * the diagnostic ran.
 */
import type { AgentMessage } from "@/lib/harmony/agents/a2a";
import type { ApprovalPayload } from "@/lib/harmony/autonomy/types";
import { ENDPOINT_AGENT_KEY } from "@/lib/workforce/registry";
import { getOperation, validateOperationParams } from "./catalog";
import { createJob } from "./jobs";
import {
  buildEndpointRemediationApprovalPayload,
  resolveStandingPolicyRelease,
} from "./remediation";
import type {
  EndpointDeviceRow,
  EndpointFixRejectionRow,
  EndpointPreApprovalPolicyRow,
  EndpointStore,
} from "./store";

export type EndpointDispatchKind = "diagnostic" | "remediation";

export interface EndpointDispatchPayload {
  deviceId: string;
  operation: string;
  params: Record<string, unknown>;
  kind: EndpointDispatchKind;
  /** Remediation only: Mason's plain-language reasoning (§2.2 step 2). */
  reasoning?: string | null;
  /** Remediation only: diagnostic evidence motivating the fix (§4.2). */
  evidence?: unknown;
}

/** Structural minimum of an agent_messages row the bridge reads. */
export interface EndpointDispatchMessage {
  user_id: string;
  company_id: string;
  subject: string;
  body: string | null;
  context: Record<string, unknown> | null;
}

/** Same shape as the workforce handlers' DispatchOutcome (structural). */
export interface EndpointDispatchOutcome {
  kind:
    | "completed"
    | "awaiting_approval"
    | "blocked"
    | "failed"
    | "escalated"
    | "unsupported_runtime"
    | "invalid_payload";
  summary: string;
  policyOutcome: "allowed" | "approval_required" | "denied" | "unsupported";
}

/* ------------------------------------------------------------------ */
/* Payload extraction — the Catalyst pattern: message context first,  */
/* JSON body as fallback.                                              */
/* ------------------------------------------------------------------ */

function parseJsonBody(body: string): Record<string, unknown> | null {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function payloadFromParts(
  deviceId: unknown,
  operation: unknown,
  params: unknown,
  kind: unknown,
  reasoning: unknown,
  evidence: unknown,
): EndpointDispatchPayload | null {
  if (typeof deviceId !== "string" || deviceId.length === 0) return null;
  if (typeof operation !== "string" || operation.length === 0) return null;
  if (
    params !== undefined &&
    (typeof params !== "object" || params === null || Array.isArray(params))
  ) {
    return null;
  }
  if (kind !== undefined && kind !== "diagnostic" && kind !== "remediation") {
    return null;
  }
  return {
    deviceId,
    operation,
    params: (params as Record<string, unknown> | undefined) ?? {},
    kind: (kind as EndpointDispatchKind | undefined) ?? "diagnostic",
    reasoning: typeof reasoning === "string" ? reasoning : null,
    evidence: evidence ?? null,
  };
}

export function extractEndpointDispatchPayload(
  message: EndpointDispatchMessage,
): EndpointDispatchPayload | null {
  const context = (message.context ?? {}) as Record<string, unknown>;
  const fromContext = payloadFromParts(
    context.deviceId,
    context.operation,
    context.params,
    context.kind,
    context.reasoning,
    context.evidence,
  );
  if (fromContext) return fromContext;

  const payload = message.body ? parseJsonBody(message.body) : null;
  if (!payload) return null;
  return payloadFromParts(
    payload.deviceId,
    payload.operation,
    payload.params,
    payload.kind,
    payload.reasoning,
    payload.evidence,
  );
}

/* ------------------------------------------------------------------ */
/* Emergency stop (repair plan §6.2, level 3).                         */
/* ------------------------------------------------------------------ */

export interface EndpointHaltState {
  halted: boolean;
  reason: "kill_switch" | "lockdown" | null;
}

/**
 * The platform-wide halts that bind endpoint dispatch. Loaded lazily so
 * local verification can inject its own halt state without standing up
 * the autonomy data path. The worker execution flag — the other half of
 * level 3 — is honored by the shared mesh handler path before this
 * module is ever called.
 */
export async function endpointDispatchHalt(
  userId: string,
): Promise<EndpointHaltState> {
  const { getAutonomyState } = await import("@/lib/workforce/autonomy");
  const state = await getAutonomyState(userId);
  if (state.global.kill_switch) return { halted: true, reason: "kill_switch" };
  if (state.global.lockdown) return { halted: true, reason: "lockdown" };
  return { halted: false, reason: null };
}

/* ------------------------------------------------------------------ */
/* Receive side — called by the workforce handler for `endpoint` tasks */
/* ------------------------------------------------------------------ */

/**
 * Injectable seams for the remediation lane, following the isHalted
 * precedent: production defaults hit the real approval spine; tests
 * inject in-memory equivalents so the lane is hermetic.
 */
export interface EndpointDispatchDeps {
  isHalted?: (userId: string) => Promise<EndpointHaltState>;
  /** Persist an approval payload in the autonomy spine. */
  createApprovalPayload?: (
    userId: string,
    companyId: string | null,
    payload: ApprovalPayload,
  ) => Promise<ApprovalPayload | null>;
  /** Standing pre-approval policy check (remediation.ts). */
  resolveStandingPolicy?: (
    store: EndpointStore,
    input: {
      userId: string;
      companyId: string;
      device: EndpointDeviceRow;
      operation: string;
      now?: Date;
    },
  ) => Promise<EndpointPreApprovalPolicyRow | null>;
  /** Prior rejections of a fix on a device (rejection memory). */
  listPriorRejections?: (
    store: EndpointStore,
    userId: string,
    companyId: string,
    deviceId: string,
    operation: string,
  ) => Promise<EndpointFixRejectionRow[]>;
}

async function defaultCreateApprovalPayload(
  userId: string,
  companyId: string | null,
  payload: ApprovalPayload,
): Promise<ApprovalPayload | null> {
  const { createApprovalPayload } = await import(
    "@/lib/harmony/autonomy/data-access"
  );
  return createApprovalPayload(userId, companyId, payload);
}

export async function handleEndpointDispatch(
  store: EndpointStore,
  message: EndpointDispatchMessage,
  opts?: EndpointDispatchDeps,
): Promise<EndpointDispatchOutcome> {
  const payload = extractEndpointDispatchPayload(message);
  if (!payload) {
    return {
      kind: "invalid_payload",
      summary:
        "endpoint_invalid_payload:expected_context_{deviceId,operation,params,kind}",
      policyOutcome: "denied",
    };
  }

  const halt = await (opts?.isHalted ?? endpointDispatchHalt)(message.user_id);
  if (halt.halted) {
    return {
      kind: "blocked",
      summary: `endpoint_dispatch_halted:${halt.reason}`,
      policyOutcome: "denied",
    };
  }

  // The catalog mode governs the lane, not the caller's kind label: a
  // write operation dispatched as "diagnostic" still goes through the
  // remediation gate, and a read operation labeled "remediation" is
  // refused — it has no approval lifecycle to park in.
  const def = getOperation(payload.operation);
  if (payload.kind === "remediation" || def?.mode === "write") {
    return handleRemediationDispatch(store, message, payload, opts ?? {});
  }

  const created = await createJob(store, {
    userId: message.user_id,
    companyId: message.company_id,
    deviceId: payload.deviceId,
    operation: payload.operation,
    params: payload.params,
  });
  if (!created.ok) {
    const isPayloadProblem =
      created.reason === "unknown_operation" || created.reason === "invalid_params";
    return {
      kind: isPayloadProblem ? "invalid_payload" : "blocked",
      summary: `endpoint_job_rejected:${created.error}`,
      policyOutcome: "denied",
    };
  }

  return {
    kind: "completed",
    summary: `endpoint_diagnostic_queued:job=${created.job.id}:operation=${created.job.operation}:device=${created.job.deviceId}`,
    policyOutcome: "allowed",
  };
}

/* ------------------------------------------------------------------ */
/* The remediation branch (repair plan §2.1/§2.2).                     */
/*                                                                     */
/* Order matters — every refusal is audited and no job exists until    */
/* the very last step of one of the two release paths:                 */
/*   validate op + params → device exists, is owned by the             */
/*   dispatching tenant, and is not revoked → standing-policy release  */
/*   (exact match only) → otherwise park an approval payload.          */
/* ------------------------------------------------------------------ */

async function handleRemediationDispatch(
  store: EndpointStore,
  message: EndpointDispatchMessage,
  payload: EndpointDispatchPayload,
  deps: EndpointDispatchDeps,
): Promise<EndpointDispatchOutcome> {
  const at = new Date().toISOString();
  const auditRefusal = async (
    humanSummary: string,
    outcomeSummary: string,
  ): Promise<EndpointDispatchOutcome> => {
    await store.appendAudit({
      event: "remediation_refused",
      userId: message.user_id,
      companyId: message.company_id,
      deviceId: payload.deviceId,
      jobId: null,
      summary: humanSummary,
      at,
    });
    return { kind: "blocked", summary: outcomeSummary, policyOutcome: "denied" };
  };

  const def = getOperation(payload.operation);
  if (!def) {
    // Unknown operation = audited refusal (the connector-runtime
    // pattern). job_rejected is the catalog-refusal audit event, shared
    // with createJob's own refusals.
    await store.appendAudit({
      event: "job_rejected",
      userId: message.user_id,
      companyId: message.company_id,
      deviceId: payload.deviceId,
      jobId: null,
      summary: `Job rejected (unknown_operation:${payload.operation}) for operation "${payload.operation}"`,
      at,
    });
    return {
      kind: "invalid_payload",
      summary: `endpoint_job_rejected:unknown_operation:${payload.operation}`,
      policyOutcome: "denied",
    };
  }
  if (def.mode !== "write") {
    return auditRefusal(
      `Remediation dispatch refused: "${payload.operation}" is a read-only diagnostic, not a remediation operation`,
      `endpoint_remediation_not_applicable:${payload.operation}`,
    );
  }

  const validation = validateOperationParams(payload.operation, payload.params);
  if (!validation.ok) {
    await store.appendAudit({
      event: "job_rejected",
      userId: message.user_id,
      companyId: message.company_id,
      deviceId: payload.deviceId,
      jobId: null,
      summary: `Job rejected (${validation.error}) for operation "${payload.operation}"`,
      at,
    });
    return {
      kind: "invalid_payload",
      summary: `endpoint_job_rejected:${validation.error}`,
      policyOutcome: "denied",
    };
  }

  // Tenant scope: the dispatching message's user_id + company_id must
  // own the device. A device outside the tenant is refused here —
  // before any payload exists — so no approval can ever be parked
  // against another tenant's machine.
  const device = await store.getDevice(payload.deviceId);
  if (!device || device.userId !== message.user_id || device.companyId !== message.company_id) {
    return auditRefusal(
      `Remediation dispatch refused: device ${payload.deviceId} is not owned by the dispatching tenant`,
      `endpoint_job_rejected:unknown_device:${payload.deviceId}`,
    );
  }
  if (device.status === "revoked") {
    return auditRefusal(
      `Remediation dispatch refused: device ${payload.deviceId} is revoked`,
      `endpoint_job_rejected:device_revoked:${payload.deviceId}`,
    );
  }

  // Release path A — the standing pre-approval policy (exact match
  // only; see remediation.ts for the rule and its hard ceiling).
  const policy = await (deps.resolveStandingPolicy ?? resolveStandingPolicyRelease)(
    store,
    {
      userId: message.user_id,
      companyId: message.company_id,
      device,
      operation: payload.operation,
    },
  );
  if (policy) {
    const created = await createJob(store, {
      userId: message.user_id,
      companyId: message.company_id,
      deviceId: payload.deviceId,
      operation: payload.operation,
      params: payload.params,
      release: { kind: "standing_policy", policyId: policy.id },
    });
    if (!created.ok) {
      return {
        kind: "blocked",
        summary: `endpoint_job_rejected:${created.error}`,
        policyOutcome: "denied",
      };
    }
    await store.appendAudit({
      event: "remediation_released_preapproval",
      userId: message.user_id,
      companyId: message.company_id,
      deviceId: payload.deviceId,
      jobId: created.job.id,
      summary: `Remediation released under standing pre-approval policy ${policy.id} (granted by ${policy.grantedBy}): ${payload.operation} as job ${created.job.id}`,
      at,
    });
    return {
      kind: "completed",
      summary: `endpoint_remediation_released_preapproval:job=${created.job.id}:operation=${payload.operation}:device=${payload.deviceId}:policy=${policy.id}`,
      policyOutcome: "allowed",
    };
  }

  // Release path B — park the approval payload. Prior rejections of
  // this fix on this device ride inside the payload (§4.2 evidence):
  // the same fix is never re-proposed blindly.
  const priorRejections = await (
    deps.listPriorRejections ??
    ((s, u, c, d, o) => s.listFixRejections(u, c, d, o))
  )(store, message.user_id, message.company_id, payload.deviceId, payload.operation);

  const approvalPayload = buildEndpointRemediationApprovalPayload({
    userId: message.user_id,
    companyId: message.company_id,
    device,
    operation: payload.operation,
    params: payload.params,
    reasoning: payload.reasoning ?? null,
    evidence: payload.evidence ?? null,
    priorRejections,
  });
  const stored = await (deps.createApprovalPayload ?? defaultCreateApprovalPayload)(
    message.user_id,
    message.company_id,
    approvalPayload,
  );
  if (!stored) {
    // Fail-closed: if the approval cannot be parked, nothing is
    // dispatched and no job exists.
    return {
      kind: "failed",
      summary: `endpoint_approval_persist_failed:${payload.operation}`,
      policyOutcome: "denied",
    };
  }
  await store.appendAudit({
    event: "remediation_proposed",
    userId: message.user_id,
    companyId: message.company_id,
    deviceId: payload.deviceId,
    jobId: null,
    summary: `Remediation proposed: ${payload.operation} for device ${device.name} — parked as approval ${approvalPayload.approval_id} (expires ${approvalPayload.expires_at})${
      priorRejections.length > 0
        ? `; ${priorRejections.length} prior rejection(s) on record for this fix + device`
        : ""
    }`,
    at,
  });
  return {
    kind: "awaiting_approval",
    summary: `endpoint_remediation_awaiting_approval:approval=${approvalPayload.approval_id}:operation=${payload.operation}:device=${payload.deviceId}:expires=${approvalPayload.expires_at}`,
    policyOutcome: "approval_required",
  };
}

/* ------------------------------------------------------------------ */
/* Send side — the governed way to ask for a diagnostic.               */
/* ------------------------------------------------------------------ */

/**
 * Dispatch a read-only diagnostic to an enrolled device through the
 * governed fabric. The returned message is the dispatch record; the
 * diagnostic result itself arrives asynchronously as an endpoint_jobs
 * row transition (queued → claimed → completed/failed) once the device
 * polls. Risk is "routine": v1 operations are read-only catalog entries
 * classified routine in src/lib/endpoint/catalog.ts.
 */
export async function requestEndpointDiagnostic(params: {
  userId: string;
  companyId: string;
  fromAgent: string;
  deviceId: string;
  operation: string;
  params?: Record<string, unknown>;
  subject?: string;
}): Promise<AgentMessage | null> {
  // Lazy import: the a2a module graph (Julius, skills, mesh publish) is
  // only needed on the send side, and keeping it out of this module's
  // static graph lets the receive side load anywhere the endpoint
  // service layer loads.
  const { sendAgentMessage } = await import("@/lib/harmony/agents/a2a");
  return sendAgentMessage({
    userId: params.userId,
    companyId: params.companyId,
    fromAgent: params.fromAgent,
    toAgent: ENDPOINT_AGENT_KEY,
    subject: params.subject ?? `Endpoint diagnostic: ${params.operation}`,
    body: `Run the ${params.operation} diagnostic on the enrolled device and report the structured result.`,
    kind: "task",
    risk: "routine",
    context: {
      deviceId: params.deviceId,
      operation: params.operation,
      params: params.params ?? {},
      kind: "diagnostic",
    },
  });
}

/**
 * Dispatch a remediation (fix) request to an enrolled device through
 * the governed fabric. This NEVER queues a job by itself: the receive
 * side parks the request as an approval payload (or releases it under
 * an exact standing-policy match) and the dispatch outcome reports
 * which happened. Risk is "approval": every catalog remediation is
 * classified approval in src/lib/endpoint/catalog.ts, and remediation
 * is never autonomy-approved.
 */
export async function requestEndpointRemediation(params: {
  userId: string;
  companyId: string;
  fromAgent: string;
  deviceId: string;
  operation: string;
  params?: Record<string, unknown>;
  /** Plain-language reasoning for the fix, shown to the approver (§4.2). */
  reasoning?: string;
  /** Diagnostic evidence motivating the fix, shown to the approver (§4.2). */
  evidence?: unknown;
  subject?: string;
}): Promise<AgentMessage | null> {
  const { sendAgentMessage } = await import("@/lib/harmony/agents/a2a");
  return sendAgentMessage({
    userId: params.userId,
    companyId: params.companyId,
    fromAgent: params.fromAgent,
    toAgent: ENDPOINT_AGENT_KEY,
    subject: params.subject ?? `Endpoint remediation: ${params.operation}`,
    body: `Apply the ${params.operation} fix on the enrolled device after human approval, and report the structured result with its post-fix verification.`,
    kind: "task",
    risk: "approval",
    context: {
      deviceId: params.deviceId,
      operation: params.operation,
      params: params.params ?? {},
      kind: "remediation",
      reasoning: params.reasoning ?? null,
      evidence: params.evidence ?? null,
    },
  });
}
