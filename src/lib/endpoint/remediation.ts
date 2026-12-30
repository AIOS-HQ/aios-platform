import "server-only";

/**
 * Harmony Endpoint — the remediation lane (repair plan §2/§4).
 *
 * Diagnostics flow straight from dispatch to a queued job. Remediations
 * never do. This module owns the three governed ways a fix can move:
 *
 *  1. PROPOSE — a remediation dispatch becomes an approval payload in
 *     the autonomy spine (approval_payloads, via createApprovalPayload),
 *     carrying the full §4.2 contents an approver needs. Nothing touches
 *     the computer. The payload expires 24 hours after creation
 *     (Founder decision): an approval for a machine whose condition has
 *     changed is worse than no approval.
 *  2. RESUME — a human approval re-enters through the spine
 *     (execution-resumption.ts, endpoint branch) and materializes the
 *     endpoint_jobs row here, with the approval id as the release
 *     marker jobs.ts requires for any write operation.
 *  3. STANDING POLICY — the Founder's written pre-approval (Decision
 *     #2): a stored policy record may release disk.cleanup.safe and
 *     network.dns.repair on the Founder's OWN devices without a per-fix
 *     payload. The release rule below enforces a hard code ceiling:
 *     no policy record, autonomy setting, or agent judgment can ever
 *     extend a standing release beyond those two operations, and a
 *     policy only ever covers devices owned by its own tenant.
 *
 * Rejections are remembered (endpoint_fix_rejections): the same fix is
 * never re-proposed blindly on the same device — a later proposal
 * surfaces the prior rejection inside its approval payload.
 *
 * THE INVARIANT (repair plan §1): remediation is never
 * autonomy-approved. Every materialization path in this module carries
 * a human decision: an approval record, or a standing policy a human
 * signed in advance.
 */
import type { ApprovalPayload } from "@/lib/harmony/autonomy/types";
import { getOperation, serviceRestartEntry } from "./catalog";
import { createJob, type RemediationRelease } from "./jobs";
import type {
  EndpointDeviceRow,
  EndpointFixRejectionRow,
  EndpointJobRow,
  EndpointPreApprovalPolicyRow,
  EndpointStore,
} from "./store";

/** Founder decision: a remediation approval lapses 24 hours after it is parked. */
export const ENDPOINT_REMEDIATION_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The hard ceiling on standing-policy releases (Founder Decision #2:
 * written pre-approval covers ONLY cleanup + DNS). This is a code
 * constant, not data: a policy record naming any other operation —
 * including catalog-eligible service.restart.allowlisted — can never
 * release it. Enterprise pre-approval policies (§4.4) are a later phase
 * and would be built as their own governed record type, not by widening
 * this list.
 */
export const STANDING_POLICY_RELEASE_CEILING: readonly string[] = [
  "disk.cleanup.safe",
  "network.dns.repair",
];

/** Marker carried in an approval payload's original_params. */
export interface EndpointRemediationMarker {
  deviceId: string;
  operation: string;
  params: Record<string, unknown>;
}

export function endpointRemediationMarker(
  params: Record<string, unknown> | null | undefined,
): EndpointRemediationMarker | null {
  const marker = params?.endpointRemediation;
  if (!marker || typeof marker !== "object" || Array.isArray(marker)) {
    return null;
  }
  const m = marker as Record<string, unknown>;
  if (typeof m.deviceId !== "string" || typeof m.operation !== "string") {
    return null;
  }
  const opParams =
    m.params && typeof m.params === "object" && !Array.isArray(m.params)
      ? (m.params as Record<string, unknown>)
      : {};
  return { deviceId: m.deviceId, operation: m.operation, params: opParams };
}

/* ------------------------------------------------------------------ */
/* 1. PROPOSE — build the §4.2 approval payload                        */
/* ------------------------------------------------------------------ */

export interface EndpointRemediationProposalInput {
  userId: string;
  companyId: string;
  device: EndpointDeviceRow;
  operation: string;
  params: Record<string, unknown>;
  /** Mason's plain-language reasoning for the fix (§2.2 step 2). */
  reasoning?: string | null;
  /** The diagnostic evidence that motivated the fix (§4.2 item 2). */
  evidence?: unknown;
  /** Prior rejections of this fix on this device — never hidden (§6.4). */
  priorRejections?: EndpointFixRejectionRow[];
  now?: Date;
}

/**
 * Build the approval payload for one remediation on one device. The
 * shape follows the connector bridge's canonical pattern
 * (buildConnectorApprovalPayload): representative engine action for the
 * risk class, the real target preserved in params, and a canonical
 * policyDecision block so execution-resumption can validate and resume
 * it. `original_params.proposal` carries the §4.2 approver contents.
 */
export function buildEndpointRemediationApprovalPayload(
  input: EndpointRemediationProposalInput,
): ApprovalPayload {
  const now = input.now ?? new Date();
  const def = getOperation(input.operation);
  const expiresAt = new Date(
    now.getTime() + ENDPOINT_REMEDIATION_APPROVAL_TTL_MS,
  );
  const suffix = Math.random().toString(36).slice(2, 9);
  const approvalId = `approval_endpoint_${now.getTime()}_${suffix}`;
  const executionId = `endpoint_exec_${now.getTime()}_${suffix}`;

  const restartEntry =
    input.operation === "service.restart.allowlisted" &&
    typeof input.params.serviceIndex === "number"
      ? serviceRestartEntry(input.params.serviceIndex)
      : undefined;

  return {
    approval_id: approvalId,
    original_actor: "agent",
    original_agent: "harmony",
    original_domain: "operations",
    // Representative engine ActionType for the approval risk class —
    // the connector bridge's precedent (connector-policy.ts). The real
    // operation id lives in original_params and required_context.
    original_action: "publish_externally",
    original_params: {
      endpointRemediation: {
        deviceId: input.device.id,
        operation: input.operation,
        params: input.params,
      } satisfies EndpointRemediationMarker,
      executionId,
      policyDecision: {
        decision: "approval_required",
        requiresApproval: true,
        approvedAt: now.toISOString(),
        actor: "agent",
        agent: "harmony",
        domain: "operations",
        action: "publish_externally",
        target: {
          endpointOperation: input.operation,
          endpointDeviceId: input.device.id,
        },
      },
      /* §4.2 — what the approver sees. An approval that doesn't
       * inform is a rubber stamp; every item is here. */
      proposal: {
        // 1. Device: which machine, exactly.
        device: {
          id: input.device.id,
          name: input.device.name,
          platform: input.device.platform,
          ownerUserId: input.device.userId,
          companyId: input.device.companyId,
          lastSeenAt: input.device.lastSeenAt,
        },
        // 2. Problem evidence: the measurements that motivated the fix,
        //    plus any prior rejection of this same fix on this device.
        evidence: input.evidence ?? null,
        reasoning: input.reasoning ?? null,
        priorRejections: (input.priorRejections ?? []).map((r) => ({
          approvalId: r.approvalId,
          reason: r.reason,
          rejectedAt: r.rejectedAt,
        })),
        // 3. The exact fix: operation id, plain-language description,
        //    exact parameters.
        fix: {
          operation: input.operation,
          description: def?.summary ?? input.operation,
          params: input.params,
          ...(restartEntry
            ? {
                service: {
                  index: restartEntry.index,
                  id: restartEntry.id,
                  summary: restartEntry.summary,
                  facility: restartEntry.facilities[input.device.platform],
                },
              }
            : {}),
        },
        // 4. Risk class (+ the declared pre-check that runs first).
        riskClass: def?.risk ?? "approval",
        preCheck: def?.preCheck ?? null,
        verification: def?.verification ?? null,
        // 5. The undo story, in the catalog's own words.
        undo: def?.undo ?? null,
        // 6. Scope statement.
        scope:
          "This approval covers this one fix on this one device, once.",
        // 7. Expiry.
        expiresAt: expiresAt.toISOString(),
      },
    },
    required_context: {
      target_state: {
        endpointDeviceId: input.device.id,
        endpointOperation: input.operation,
      },
    },
    created_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* 3. STANDING POLICY — the release rule                               */
/* ------------------------------------------------------------------ */

/**
 * Decide whether the tenant's standing pre-approval policy releases
 * this fix without a per-fix payload. ALL of these must hold:
 *  - the operation is inside the hard code ceiling (cleanup + DNS);
 *  - the device is owned by the policy's own tenant (a policy never
 *    reaches another tenant's device — the device row's owner must be
 *    exactly the dispatching tenant the policy was granted to);
 *  - a policy record is in force for that tenant (active, unexpired);
 *  - the policy names this operation in writing.
 * Returns the policy when it releases, null otherwise. The catalog's
 * preApprovalEligible flag is deliberately NOT consulted here: the
 * flag says an operation may be named by a policy; only the policy
 * record + this ceiling govern a release.
 */
export async function resolveStandingPolicyRelease(
  store: EndpointStore,
  input: {
    userId: string;
    companyId: string;
    device: EndpointDeviceRow;
    operation: string;
    now?: Date;
  },
): Promise<EndpointPreApprovalPolicyRow | null> {
  if (!STANDING_POLICY_RELEASE_CEILING.includes(input.operation)) {
    return null;
  }
  if (
    input.device.userId !== input.userId ||
    input.device.companyId !== input.companyId
  ) {
    return null;
  }
  const now = (input.now ?? new Date()).toISOString();
  const policy = await store.getStandingPreApprovalPolicy(
    input.userId,
    input.companyId,
    now,
  );
  if (!policy) return null;
  if (!policy.operations.includes(input.operation)) return null;
  return policy;
}

export type GrantStandingPolicyResult =
  | { ok: true; policy: EndpointPreApprovalPolicyRow }
  | { ok: false; error: string };

/**
 * The human creation path for a standing policy record: a person signs,
 * in advance, a named list of remediation operations for their own
 * tenant. Only catalog write operations may be named — a policy over a
 * diagnostic or an unknown operation is meaningless and refused. (What
 * the record may later RELEASE is governed separately, by the ceiling
 * in resolveStandingPolicyRelease.)
 */
export async function grantStandingPreApprovalPolicy(
  store: EndpointStore,
  input: {
    userId: string;
    companyId: string;
    operations: string[];
    grantedBy: string;
    expiresAt?: string | null;
    now?: Date;
  },
): Promise<GrantStandingPolicyResult> {
  for (const operation of input.operations) {
    const def = getOperation(operation);
    if (!def) {
      return { ok: false, error: `unknown_operation:${operation}` };
    }
    if (def.mode !== "write") {
      return { ok: false, error: `not_remediation:${operation}` };
    }
  }
  const policy = await store.insertPreApprovalPolicy({
    userId: input.userId,
    companyId: input.companyId,
    operations: [...input.operations],
    grantedBy: input.grantedBy,
    grantedAt: (input.now ?? new Date()).toISOString(),
    expiresAt: input.expiresAt ?? null,
  });
  return { ok: true, policy };
}

/* ------------------------------------------------------------------ */
/* 2. RESUME — materialize an approved fix                             */
/* ------------------------------------------------------------------ */

export type MaterializeRemediationResult =
  | { ok: true; job: EndpointJobRow }
  | { ok: false; status: "blocked" | "failed"; message: string };

/**
 * Materialize the endpoint_jobs row for a human-approved remediation.
 * Called by the execution-resumption endpoint branch after the spine
 * has loaded the still-pending payload and refused it if expired.
 * createJob re-validates everything (catalog, params, device ownership,
 * revocation) and requires the approval release marker — this function
 * cannot produce a job the approval did not authorize.
 */
export async function materializeApprovedRemediation(
  store: EndpointStore,
  input: {
    userId: string;
    companyId: string;
    approvalId: string;
    marker: EndpointRemediationMarker;
  },
): Promise<MaterializeRemediationResult> {
  const def = getOperation(input.marker.operation);
  if (!def) {
    return {
      ok: false,
      status: "blocked",
      message: `unknown_operation:${input.marker.operation}`,
    };
  }
  if (def.mode !== "write") {
    return {
      ok: false,
      status: "blocked",
      message: `not_remediation:${input.marker.operation}`,
    };
  }

  const release: RemediationRelease = {
    kind: "approval",
    approvalId: input.approvalId,
  };
  const created = await createJob(store, {
    userId: input.userId,
    companyId: input.companyId,
    deviceId: input.marker.deviceId,
    operation: input.marker.operation,
    params: input.marker.params,
    release,
  });
  if (!created.ok) {
    return { ok: false, status: "blocked", message: created.error };
  }

  await store.appendAudit({
    event: "remediation_materialized",
    userId: input.userId,
    companyId: input.companyId,
    deviceId: input.marker.deviceId,
    jobId: created.job.id,
    summary: `Approved remediation materialized: ${input.marker.operation} (approval ${input.approvalId}) as job ${created.job.id}`,
    at: new Date().toISOString(),
  });
  return { ok: true, job: created.job };
}

/* ------------------------------------------------------------------ */
/* Rejection memory                                                    */
/* ------------------------------------------------------------------ */

/**
 * Record a human rejection of an endpoint remediation: the spine's
 * execution_result (written by recordRejectedExecution) plus the
 * endpoint-side memory the next proposal reads. Called from the
 * rejection path in execution-resumption.ts when the payload carries
 * the endpoint marker.
 */
export async function recordEndpointFixRejection(
  store: EndpointStore,
  input: {
    userId: string;
    companyId: string;
    approvalId: string;
    reason: string;
    marker: EndpointRemediationMarker;
    now?: Date;
  },
): Promise<void> {
  const now = (input.now ?? new Date()).toISOString();
  await store.insertFixRejection({
    userId: input.userId,
    companyId: input.companyId,
    deviceId: input.marker.deviceId,
    operation: input.marker.operation,
    params: input.marker.params,
    approvalId: input.approvalId,
    reason: input.reason,
    rejectedAt: now,
  });
  await store.appendAudit({
    event: "remediation_rejected",
    userId: input.userId,
    companyId: input.companyId,
    deviceId: input.marker.deviceId,
    jobId: null,
    summary: `Remediation rejected: ${input.marker.operation} (approval ${input.approvalId}): ${input.reason}`,
    at: now,
  });
}
