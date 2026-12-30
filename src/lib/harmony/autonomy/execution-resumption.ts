/**
 * Unified Autonomy Policy Engine — Execution resumption.
 *
 * When a Founder approves a paused action, this module resumes the EXACT saved
 * execution: it loads the pending approval payload, refuses to resume if the
 * approval has expired, dispatches the saved action back into its runtime
 * (Mason or connector) with approval granted, and records an execution_result.
 *
 * Dependencies are injected (with real defaults) so the resume/reject spine is
 * unit-testable without a database or the heavy runtime modules — the defaults
 * lazily `import()` data-access and the runtimes only when actually invoked.
 */

import "server-only";

import type { ApprovalPayload, ExecutionResult } from "./types";
import type { WorkItem } from "@/types/database";
import { getConnector } from "@/lib/integrations/connectors";
import type { MasonExecutionGate } from "@/lib/workforce/autonomy";

export interface ResumeDeps {
  getApprovalPayload: (userId: string, approvalId: string) => Promise<ApprovalPayload | null>;
  getApprovedApprovalPayload: (userId: string, approvalId: string) => Promise<ApprovalPayload | null>;
  recordExecutionResult: (
    userId: string,
    companyId: string | null,
    result: ExecutionResult,
  ) => Promise<ExecutionResult | null>;
  findExecutionResultByExecutionId: (
    userId: string,
    companyId: string | null,
    executionId: string,
  ) => Promise<ExecutionResult | null>;
  findExecutionResultByRequestId: (
    userId: string,
    companyId: string | null,
    requestId: string,
  ) => Promise<ExecutionResult | null>;
  findExecutionResultByCorrelationId: (
    userId: string,
    companyId: string | null,
    correlationId: string,
  ) => Promise<ExecutionResult | null>;
  runConnector: (
    userId: string,
    connectorId: string,
    capabilityId: string,
    params: Record<string, unknown>,
    options: { approved?: boolean },
  ) => Promise<{ ok: boolean; status: string; message: string; data?: Record<string, unknown> }>;
  runMason: (input: {
    userId: string;
    companyId?: string | null;
    objective: string;
    repository: string;
    founderApproved: boolean;
    openPullRequest?: boolean;
    taskContract?: Record<string, unknown> | null;
  }) => Promise<{
    status: string;
    summary: string;
    pullRequestUrl: string | null;
    previewUrl: string | null;
    diagnostics?: Record<string, unknown> & {
      closedLoopTerminalState?: string | null;
      runtimeInvoked?: boolean;
    };
  }>;
  runWorkItem: (
    userId: string,
    workItemId: string,
  ) => Promise<"completed" | "awaiting_approval" | "blocked">;
  /**
   * Endpoint remediation dispatch (repair plan §2.2): an approved
   * endpoint payload materializes its endpoint_jobs row through the
   * endpoint service layer. Returns a connector-shaped run result —
   * ok:true means the job was materialized (queued); the fix itself
   * executes asynchronously when the device polls.
   */
  runEndpointRemediation: (
    userId: string,
    companyId: string | null,
    approval: ApprovalPayload,
  ) => Promise<{ ok: boolean; status: string; message: string; data?: Record<string, unknown> }>;
  /**
   * Endpoint rejection memory (repair plan §2.2 step 4): when a payload
   * carrying the endpoint marker is rejected, record the rejection in
   * the endpoint lane so the same fix is not re-proposed blindly.
   * Best-effort by contract — a memory failure never breaks a rejection.
   */
  recordEndpointRejection: (
    userId: string,
    approval: ApprovalPayload,
    reason: string,
    companyId: string | null,
  ) => Promise<void>;
  /**
   * Kill-switch gate for the Mason dispatch branch (Round 16): an
   * approval granted before the workforce kill switch was thrown must
   * not execute after it. Defaults to the shared workforce assertion.
   */
  checkMasonExecutionAllowed: (userId: string) => Promise<MasonExecutionGate>;
  recordMasonExecutionHalt: (params: {
    userId: string;
    companyId: string | null;
    action: string;
    gate: Extract<MasonExecutionGate, { allowed: false }>;
  }) => Promise<void>;
  now: () => Date;
}

function defaultDeps(): ResumeDeps {
  return {
    getApprovalPayload: async (userId, approvalId) =>
      (await import("./data-access")).getApprovalPayload(userId, approvalId),
    getApprovedApprovalPayload: async (userId, approvalId) =>
      (await import("./data-access")).getApprovedApprovalPayload(userId, approvalId),
    recordExecutionResult: async (userId, companyId, result) =>
      (await import("./data-access")).recordExecutionResult(userId, companyId, result),
    findExecutionResultByExecutionId: async (userId, companyId, executionId) =>
      (await import("./data-access")).findExecutionResultByExecutionId(userId, companyId, executionId),
    findExecutionResultByRequestId: async (userId, companyId, requestId) =>
      (await import("./data-access")).findExecutionResultByRequestId(userId, companyId, requestId),
    findExecutionResultByCorrelationId: async (userId, companyId, correlationId) =>
      (await import("./data-access")).findExecutionResultByCorrelationId(userId, companyId, correlationId),
    runConnector: async (userId, connectorId, capabilityId, params, options) =>
      (await import("@/lib/integrations/connector-runtime")).runConnectorCapability(
        userId,
        connectorId,
        capabilityId,
        params,
        options,
      ),
    runMason: async (input) => {
      const task = input.taskContract ?? {};
      const runtimeRequest = asOptionalObject(task.runtimeRequest) ?? {};
      const executionIdentity = asOptionalObject(task.executionIdentity) ?? {};
      const requestedOutcome = typeof task.requestedOutcome === "string" ? task.requestedOutcome : input.openPullRequest ? "open_pull_request" : "plan_only";
      const allowedOutcomes = new Set(["plan_only", "create_issue", "create_branch", "commit_changes", "open_pull_request"]);
      const fileChanges = Array.isArray(runtimeRequest.fileChanges)
        ? runtimeRequest.fileChanges.filter((item): item is { path: string; content: string; message?: string | null } => Boolean(item) && typeof item === "object" && typeof (item as Record<string, unknown>).path === "string" && typeof (item as Record<string, unknown>).content === "string")
        : [];
      return (await import("@/lib/workforce/mason-action")).handleMasonEngineeringMessage({
        userId: input.userId,
        companyId: input.companyId,
        message: input.objective,
        repository: input.repository,
        founderApproved: true,
        requesterAuthorization: { role: "founder", verified: true, source: "approved_payload" },
        correlationId: typeof executionIdentity.correlationId === "string" ? executionIdentity.correlationId : null,
        causationId: typeof executionIdentity.causationId === "string" ? executionIdentity.causationId : null,
        requestedOutcome: (allowedOutcomes.has(requestedOutcome) ? requestedOutcome : "plan_only") as "plan_only" | "create_issue" | "create_branch" | "commit_changes" | "open_pull_request",
        baseBranch: typeof runtimeRequest.baseBranch === "string" ? runtimeRequest.baseBranch : null,
        branchName: typeof runtimeRequest.branchName === "string" ? runtimeRequest.branchName : null,
        fileChanges,
        issueTitle: typeof runtimeRequest.issueTitle === "string" ? runtimeRequest.issueTitle : null,
        issueBody: typeof runtimeRequest.issueBody === "string" ? runtimeRequest.issueBody : null,
        issueLabels: Array.isArray(runtimeRequest.issueLabels) ? runtimeRequest.issueLabels.filter((item): item is string => typeof item === "string") : [],
      });
    },
    checkMasonExecutionAllowed: async (userId) =>
      (await import("@/lib/workforce/autonomy")).assertMasonExecutionAllowed(userId),
    recordMasonExecutionHalt: async (params) =>
      (await import("@/lib/workforce/autonomy")).recordMasonExecutionHalt(params),
    runWorkItem: async (userId, workItemId) => {
      const { createWorkforceClient } = await import("@/lib/event-mesh/workforce-client");
      const supabase = await createWorkforceClient();
      const { data } = await supabase
        .from("work_items")
        .select("*")
        .eq("id", workItemId)
        .eq("user_id", userId)
        .maybeSingle();
      if (!data) return "blocked";
      const { executeWorkItem } = await import("@/lib/harmony/os/execution");
      return executeWorkItem(supabase, userId, data as WorkItem, { force: true });
    },
    runEndpointRemediation: async (userId, companyId, approval) => {
      const { endpointRemediationMarker, materializeApprovedRemediation } =
        await import("@/lib/endpoint/remediation");
      const { SupabaseEndpointStore } = await import("@/lib/endpoint/store-supabase");
      const marker = endpointRemediationMarker(
        (approval.original_params ?? {}) as Record<string, unknown>,
      );
      if (!marker) {
        return {
          ok: false,
          status: "blocked",
          message: "Endpoint resume blocked: payload carries no endpoint remediation marker.",
        };
      }
      const store = new SupabaseEndpointStore();
      // The job's tenant is copied from the device (the enrollment
      // authority), never asserted by the caller: when the resume call
      // carries no company, fall back to the device's own tenant.
      // createJob still enforces user + company ownership against the
      // device row, so this fallback cannot widen scope.
      const device = await store.getDevice(marker.deviceId);
      const effectiveCompanyId = companyId ?? device?.companyId ?? "";
      const result = await materializeApprovedRemediation(store, {
        userId,
        companyId: effectiveCompanyId,
        approvalId: approval.approval_id,
        marker,
      });
      if (!result.ok) {
        return { ok: false, status: result.status, message: result.message };
      }
      return {
        ok: true,
        status: "completed",
        message: `Endpoint remediation materialized as job ${result.job.id} (queued); the fix executes when the device polls.`,
        data: {
          endpointJobId: result.job.id,
          endpointOperation: result.job.operation,
          endpointDeviceId: result.job.deviceId,
          jobStatus: result.job.status,
        },
      };
    },
    recordEndpointRejection: async (userId, approval, reason, companyId) => {
      const { endpointRemediationMarker, recordEndpointFixRejection } =
        await import("@/lib/endpoint/remediation");
      const marker = endpointRemediationMarker(
        (approval.original_params ?? {}) as Record<string, unknown>,
      );
      if (!marker) return;
      const { SupabaseEndpointStore } = await import("@/lib/endpoint/store-supabase");
      const store = new SupabaseEndpointStore();
      const device = await store.getDevice(marker.deviceId);
      await recordEndpointFixRejection(store, {
        userId,
        companyId: companyId ?? device?.companyId ?? "",
        approvalId: approval.approval_id,
        reason,
        marker,
      });
    },
    now: () => new Date(),
  };
}

export interface ResumeOutcome {
  ok: boolean;
  /**
   * True when the saved execution was genuinely dispatched to its runtime
   * and a result was recorded from that dispatch — whatever headline
   * status the result carries. False for every pre-dispatch refusal (not
   * found, expired, policy validation, missing identity, unsupported
   * agent) and for resumes whose runtime could not be invoked.
   *
   * Callers flip the approval payload on `ok || dispatched`: the
   * Founder's approval is recorded once the approved work actually ran.
   * Keying the flip to `ok` alone (headline status "completed") made it
   * unreachable for any run whose composed status is blocked — e.g. a
   * Mason run that executed fully and ended escalated at a gate
   * (Dec 29, 2026) — while a never-dispatched resume must stay pending
   * and retryable, which `dispatched: false` preserves.
   */
  dispatched: boolean;
  error?: string;
  execution_result?: ExecutionResult;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asOptionalObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractExecutionIdentity(params: Record<string, unknown>): {
  executionId: string | null;
  requestId: string | null;
  correlationId: string | null;
} {
  const taskContract = asOptionalObject(params.taskContract);
  const canonicalExecutionIdentity = asOptionalObject(taskContract?.executionIdentity);
  const legacyExecutionIdentity = asOptionalObject(params.executionIdentity);
  const context = asOptionalObject(params.context);

  const executionId =
    asNonEmptyString(canonicalExecutionIdentity?.executionId) ??
    asNonEmptyString(canonicalExecutionIdentity?.execution_id) ??
    asNonEmptyString(legacyExecutionIdentity?.executionId) ??
    asNonEmptyString(legacyExecutionIdentity?.execution_id) ??
    asNonEmptyString(params.executionId) ??
    asNonEmptyString(params.execution_id) ??
    asNonEmptyString(context?.executionId) ??
    asNonEmptyString(context?.execution_id);

  const requestId =
    asNonEmptyString(canonicalExecutionIdentity?.requestId) ??
    asNonEmptyString(canonicalExecutionIdentity?.request_id) ??
    asNonEmptyString(legacyExecutionIdentity?.requestId) ??
    asNonEmptyString(legacyExecutionIdentity?.request_id) ??
    asNonEmptyString(params.requestId) ??
    asNonEmptyString(params.request_id) ??
    asNonEmptyString(context?.requestId) ??
    asNonEmptyString(context?.request_id);

  const correlationId =
    asNonEmptyString(canonicalExecutionIdentity?.correlationId) ??
    asNonEmptyString(canonicalExecutionIdentity?.correlation_id) ??
    asNonEmptyString(legacyExecutionIdentity?.correlationId) ??
    asNonEmptyString(legacyExecutionIdentity?.correlation_id) ??
    asNonEmptyString(params.correlationId) ??
    asNonEmptyString(params.correlation_id) ??
    asNonEmptyString(context?.correlationId) ??
    asNonEmptyString(context?.correlation_id);

  return { executionId, requestId, correlationId };
}

function validateCanonicalPolicyContext(
  approval: ApprovalPayload,
  params: Record<string, unknown>,
  companyId: string | null,
): { ok: true } | { ok: false; code: string; message: string; recoverable: boolean } {
  const policyContext = asOptionalObject(params.policyContext);
  const policyDecision = asOptionalObject(policyContext?.decision ?? params.policyDecision);
  if (!policyDecision) {
    return {
      ok: false,
      code: "missing_policy_decision",
      message: "Approved payload is missing canonical policy decision evidence.",
      recoverable: false,
    };
  }

  const decision = asNonEmptyString(policyDecision.decision);
  if (!decision || !["execute", "approval_required", "blocked"].includes(decision)) {
    return {
      ok: false,
      code: "malformed_policy_decision",
      message: "Approved payload contains an unsupported policy decision value.",
      recoverable: false,
    };
  }
  if (decision !== "approval_required" || policyDecision.requiresApproval !== true) {
    return {
      ok: false,
      code: "contradictory_policy_decision",
      message: "Approved payload policy decision is contradictory for approval resumption.",
      recoverable: false,
    };
  }
  const approvedAt = asNonEmptyString(policyDecision.approvedAt);
  const approvalStatus = asNonEmptyString((params as Record<string, unknown>).status) ?? "approved";
  if (!approvedAt && approvalStatus === "approved") {
    return {
      ok: false,
      code: "stale_policy_evidence",
      message: "Approved payload policy decision lacks canonical approval evidence timestamp.",
      recoverable: false,
    };
  }

  const scope = asOptionalObject(policyContext?.scope ?? params.policyScope);
  const scopedCompanyId = asNonEmptyString(scope?.companyId);
  if (companyId && scopedCompanyId && scopedCompanyId !== companyId) {
    return {
      ok: false,
      code: "company_scope_mismatch",
      message: "Approved payload company scope does not match resumption company scope.",
      recoverable: false,
    };
  }

  const actor = asNonEmptyString(policyDecision.actor);
  const agent = asNonEmptyString(policyDecision.agent);
  const domain = asNonEmptyString(policyDecision.domain);
  const action = asNonEmptyString(policyDecision.action);
  if (
    (actor && actor !== approval.original_actor) ||
    (agent && agent !== approval.original_agent) ||
    (domain && domain !== approval.original_domain) ||
    (action && action !== approval.original_action)
  ) {
    return {
      ok: false,
      code: "policy_subject_mismatch",
      message: "Approved payload policy subject does not match canonical approval subject.",
      recoverable: false,
    };
  }

  const target = asOptionalObject(policyDecision.target);
  const connectorId = asNonEmptyString(params.connectorId);
  const capabilityId = asNonEmptyString(params.capabilityId);
  const provider = asNonEmptyString(params.provider);
  const targetConnectorId = asNonEmptyString(target?.connectorId);
  const targetCapabilityId = asNonEmptyString(target?.capabilityId);
  const targetProvider = asNonEmptyString(target?.provider);
  if (
    (targetConnectorId && connectorId && targetConnectorId !== connectorId) ||
    (targetCapabilityId && capabilityId && targetCapabilityId !== capabilityId) ||
    (targetProvider && provider && targetProvider !== provider)
  ) {
    return {
      ok: false,
      code: "connector_policy_mismatch",
      message: "Approved payload connector target context does not match canonical policy decision.",
      recoverable: false,
    };
  }

  return { ok: true };
}

/**
 * Only a genuinely terminal prior result may answer a re-approval from
 * memory: a completed execution (finished work is never re-run) or a
 * blocked outcome recorded as non-recoverable. Anything else — in
 * particular a failed result marked recoverable, such as the
 * resume_exception row recorded when a runtime could not be invoked —
 * falls through to a fresh dispatch, whose recording supersedes the
 * stale row (execution_results.execution_id is UNIQUE).
 */
function isTerminalPriorResult(prior: ExecutionResult): boolean {
  return (
    prior.status === "completed" ||
    (prior.status === "blocked" && prior.error?.recoverable === false)
  );
}

async function findPriorCanonicalExecution(
  d: ResumeDeps,
  userId: string,
  companyId: string | null,
  identity: { executionId: string | null; requestId: string | null; correlationId: string | null },
): Promise<ExecutionResult | null> {
  if (identity.executionId) {
    const existing = await d.findExecutionResultByExecutionId(userId, companyId, identity.executionId);
    if (existing) return existing;
  }
  if (identity.requestId) {
    const existing = await d.findExecutionResultByRequestId(userId, companyId, identity.requestId);
    if (existing) return existing;
  }
  if (identity.correlationId) {
    const existing = await d.findExecutionResultByCorrelationId(userId, companyId, identity.correlationId);
    if (existing) return existing;
  }
  return null;
}

function parsePullRequestIdentity(params: Record<string, unknown>): {
  repo: string;
  prNumber: number;
  prUrl: string;
  executionId: string | null;
  headSha: string | null;
} | null {
  const repo = asNonEmptyString(params.repo) ?? asNonEmptyString(params.repository);
  const prNumberRaw = params.prNumber;
  const prNumber =
    typeof prNumberRaw === "number" && Number.isFinite(prNumberRaw)
      ? Math.trunc(prNumberRaw)
      : typeof prNumberRaw === "string" && /^\d+$/.test(prNumberRaw.trim())
        ? Number(prNumberRaw.trim())
        : 0;
  const prUrl = asNonEmptyString(params.prUrl) ?? asNonEmptyString(params.pullRequestUrl);
  const executionId = asNonEmptyString(params.executionId) ?? asNonEmptyString(params.execution_id);
  const headSha = asNonEmptyString(params.headSha) ?? asNonEmptyString(params.head_sha);

  if (!repo || !prUrl || prNumber <= 0) return null;
  return { repo, prNumber, prUrl, executionId, headSha };
}

function validateMergeResumePayload(
  approval: ApprovalPayload,
  params: Record<string, unknown>,
): { ok: true } | { ok: false; reason: string } {
  if (approval.original_action !== "merge_pull_request") return { ok: true };

  const identity = parsePullRequestIdentity(params);
  if (!identity) {
    return {
      ok: false,
      reason:
        "merge_pull_request requires a concrete pull request identity (repo, prNumber, prUrl) created by this execution.",
    };
  }

  if (identity.repo !== "AIOS-HQ/aios-platform") {
    return {
      ok: false,
      reason: "merge_pull_request is only permitted for AIOS-HQ/aios-platform in Mason governed resume.",
    };
  }

  const parsedUrl = (() => {
    try {
      return new URL(identity.prUrl);
    } catch {
      return null;
    }
  })();
  if (!parsedUrl) {
    return { ok: false, reason: "merge_pull_request payload contains an invalid PR URL." };
  }
  if (parsedUrl.hostname !== "github.com") {
    return { ok: false, reason: "merge_pull_request payload must reference github.com." };
  }
  if (parsedUrl.pathname !== `/AIOS-HQ/aios-platform/pull/${identity.prNumber}`) {
    return {
      ok: false,
      reason: "merge_pull_request payload PR URL does not match repo and pull request number.",
    };
  }

  const context = asOptionalObject(params.context);
  const contextExecutionId = asNonEmptyString(context?.executionId) ?? asNonEmptyString(context?.execution_id);
  if (!identity.executionId || !contextExecutionId || identity.executionId !== contextExecutionId) {
    return {
      ok: false,
      reason: "merge_pull_request payload must include matching execution_id context before resume is allowed.",
    };
  }

  const mergeReady = params.mergeReady === true;
  const requiredChecksPassed = params.requiredChecksPassed === true;
  if (!mergeReady || !requiredChecksPassed) {
    return {
      ok: false,
      reason: "merge_pull_request resume blocked: required merge gate evidence is incomplete.",
    };
  }

  if (!identity.headSha) {
    return {
      ok: false,
      reason: "merge_pull_request resume blocked: approved artifact head SHA is missing.",
    };
  }

  return { ok: true };
}

function executionId(): string {
  return `exec_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function ninetyDaysFrom(now: Date): string {
  return new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000).toISOString();
}

async function recordResult(
  d: ResumeDeps,
  userId: string,
  companyId: string | null,
  approval: ApprovalPayload,
  identity: { executionId: string | null; requestId: string | null; correlationId: string | null },
  status: ExecutionResult["status"],
  error?: ExecutionResult["error"],
  resultData?: Record<string, unknown>,
): Promise<ExecutionResult | null> {
  const now = d.now();
  const rejected = status === "blocked" && error?.code === "rejected";
  const result: ExecutionResult = {
    execution_id: identity.executionId ?? executionId(),
    request_id: identity.requestId ?? undefined,
    correlation_id: identity.correlationId ?? undefined,
    agent: approval.original_agent,
    domain: approval.original_domain,
    action: approval.original_action,
    status,
    required_approval: true,
    approval_id: approval.approval_id,
    founder_approved_at: rejected ? undefined : now.toISOString(),
    completed_at: status === "completed" ? now.toISOString() : undefined,
    // Explicit nulls, never undefined: the recording layer serializes with
    // JSON.stringify, which DROPS undefined-valued keys — on the upsert
    // that supersedes a prior row for the same execution, a dropped key
    // leaves the stale column untouched (Dec 29, 2026: a completed row
    // kept the previous attempt's resume_exception error). A superseding
    // record must supersede every field, including the cleared ones.
    result_data: resultData ?? null,
    error: error ?? null,
    created_at: now.toISOString(),
    expires_at: ninetyDaysFrom(now),
    emitted_to: ["activity_feed", "review_queue"],
  };
  return d.recordExecutionResult(userId, companyId, result);
}

/**
 * Resume a paused execution after Founder approval.
 *
 * Loads the still-pending payload, blocks resumption of expired approvals,
 * dispatches to the original runtime with approval granted, and records the
 * result. It does NOT flip the payload's approved flag itself — the caller
 * marks it approved when the resume reports `ok || dispatched` (the work
 * actually ran), so a resume that never dispatched stays retryable.
 */
export async function resumeApprovedExecution(
  userId: string,
  approvalId: string,
  companyId: string | null = null,
  deps: Partial<ResumeDeps> = {},
): Promise<ResumeOutcome> {
  const d: ResumeDeps = { ...defaultDeps(), ...deps };

  // One ordering, one contract: callers resume the still-pending payload and
  // flip it to approved only after this returns ok (flip-after-success), so
  // the payload is loaded through the pending loader. Loading by
  // status='approved' here made resume-while-pending callers (the server
  // action) permanently unable to find their payload.
  const approval = await d.getApprovalPayload(userId, approvalId);
  if (!approval) {
    return { ok: false, dispatched: false, error: "approval_not_found_or_not_approved" };
  }

  // Expired approvals can never resume.
  const expiresAt = new Date(approval.expires_at).getTime();
  if (Number.isFinite(expiresAt) && expiresAt < d.now().getTime()) {
    const expiredIdentity = extractExecutionIdentity((approval.original_params ?? {}) as Record<string, unknown>);
    const result = await recordResult(d, userId, companyId, approval, expiredIdentity, "blocked", {
      code: "expired",
      message: `Approval ${approvalId} expired at ${approval.expires_at}; cannot resume.`,
      recoverable: false,
    });
    return { ok: false, dispatched: false, error: "expired", execution_result: result ?? undefined };
  }

  const params = (approval.original_params ?? {}) as Record<string, unknown>;
  const identity = extractExecutionIdentity(params);

  const canonicalPolicy = validateCanonicalPolicyContext(approval, params, companyId);
  if (!canonicalPolicy.ok) {
    const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
      code: canonicalPolicy.code,
      message: canonicalPolicy.message,
      recoverable: canonicalPolicy.recoverable,
    });
    return { ok: false, dispatched: false, error: canonicalPolicy.code, execution_result: result ?? undefined };
  }

  const mergeValidation = validateMergeResumePayload(approval, params);
  if (!mergeValidation.ok) {
    const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
      code: "invalid_merge_resume_context",
      message: mergeValidation.reason,
      recoverable: true,
    });
    return { ok: false, dispatched: false, error: "invalid_merge_resume_context", execution_result: result ?? undefined };
  }

  if (
    approval.original_agent === "mason" &&
    !identity.executionId &&
    !identity.requestId &&
    !identity.correlationId
  ) {
    const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
      code: "missing_execution_identity",
      message: `Approval ${approvalId} cannot resume: execution identity is missing from approved payload.`,
      recoverable: false,
    });
    return {
      ok: false,
      dispatched: false,
      error: "missing_execution_identity",
      execution_result: result ?? undefined,
    };
  }

  const prior = await findPriorCanonicalExecution(d, userId, companyId, identity);
  if (prior && isTerminalPriorResult(prior)) {
    // No dispatch happens on this call — the outcome replays the prior
    // recorded result. `dispatched` mirrors `ok` here so this path grants
    // the payload flip no power beyond what a completed prior already
    // had; a dispatched-but-blocked prior flipped (or not) under its own
    // resume call, under the same rule.
    return {
      ok: prior.status === "completed",
      dispatched: prior.status === "completed",
      error: prior.status === "completed" ? undefined : prior.error?.message,
      execution_result: prior,
    };
  }

  try {
    const connectorId = asNonEmptyString(params.connectorId);
    const capabilityId = asNonEmptyString(params.capabilityId);
    const provider = asNonEmptyString(params.provider);
    const connectionId =
      asNonEmptyString(params.connectionId) ??
      asNonEmptyString(params.connection_id) ??
      asNonEmptyString(params.accountId) ??
      asNonEmptyString(params.account_id);

    // Connector dispatch — payload must carry canonical connector context.
    if (connectorId || capabilityId || provider || connectionId) {
      const connector = connectorId ? getConnector(connectorId) : undefined;

      if (!connector) {
        const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
          code: "unsupported_connector_provider",
          message: "Connector resume blocked: provider is not supported by the connector registry.",
          recoverable: false,
        });
        return { ok: false, dispatched: false, error: "unsupported_connector_provider", execution_result: result ?? undefined };
      }

      if (!connectorId || !provider || connectorId !== provider) {
        const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
          code: "unsupported_connector_provider",
          message: "Connector resume blocked: provider must be present and match connectorId.",
          recoverable: false,
        });
        return { ok: false, dispatched: false, error: "unsupported_connector_provider", execution_result: result ?? undefined };
      }

      if (!capabilityId) {
        const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
          code: "missing_connector_capability",
          message: "Connector resume blocked: capabilityId is required.",
          recoverable: false,
        });
        return { ok: false, dispatched: false, error: "missing_connector_capability", execution_result: result ?? undefined };
      }

      if (!connectionId) {
        const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
          code: "missing_connector_connection",
          message: "Connector resume blocked: connection/account identifier is required.",
          recoverable: false,
        });
        return { ok: false, dispatched: false, error: "missing_connector_connection", execution_result: result ?? undefined };
      }

      const run = await d.runConnector(
        userId,
        connectorId,
        capabilityId,
        (params.params as Record<string, unknown> | undefined) ?? {},
        { approved: true },
      );

      if (!run || typeof run !== "object" || typeof run.ok !== "boolean" || typeof run.status !== "string") {
        const result = await recordResult(d, userId, companyId, approval, identity, "failed", {
          code: "invalid_connector_result",
          message: "Connector resume failed: runtime returned an invalid connector result.",
          recoverable: true,
        });
        // The connector runtime WAS invoked; its result (invalid) is what
        // gets recorded — this is a dispatch, not a pre-dispatch refusal.
        return { ok: false, dispatched: true, error: "invalid_connector_result", execution_result: result ?? undefined };
      }

      const status: ExecutionResult["status"] = run.ok
        ? "completed"
        : run.status === "blocked"
          ? "blocked"
          : "failed";
      const result = await recordResult(
        d,
        userId,
        companyId,
        approval,
        identity,
        status,
        run.ok ? undefined : { code: run.status, message: run.message, recoverable: true },
        run.data,
      );
      return { ok: run.ok, dispatched: true, error: run.ok ? undefined : run.message, execution_result: result ?? undefined };
    }

    // Mason dispatch — payload carries objective + repository.
    if (approval.original_agent === "mason") {
      // Kill-switch checkpoint 3 of 5 (Round 16): the approval-resumption
      // branch. The Founder approved this payload possibly long before
      // the workforce kill switch was thrown; the approval must not
      // execute after it. A refusal here is a pre-dispatch refusal —
      // recorded as blocked/recoverable with dispatched: false — so the
      // payload is NOT flipped and the resume stays retryable once the
      // switch clears.
      const gate = await d.checkMasonExecutionAllowed(userId);
      if (!gate.allowed) {
        await d.recordMasonExecutionHalt({
          userId,
          companyId,
          action: `resume:${approval.original_action}`,
          gate,
        });
        const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
          code: gate.reason,
          message: `Mason resume halted before dispatch: ${gate.reason}. The approval was not executed and remains resumable once execution is allowed again.`,
          recoverable: true,
        });
        return { ok: false, dispatched: false, error: gate.reason, execution_result: result ?? undefined };
      }

      const objective = typeof params.objective === "string" ? params.objective : "";
      const repository = typeof params.repository === "string" ? params.repository : "";
      const masonRes = await d.runMason({
        userId,
        companyId,
        objective,
        repository,
        founderApproved: true,
        openPullRequest: params.openPullRequest === true,
        taskContract: asOptionalObject(params.taskContract),
      });
      const status: ExecutionResult["status"] =
        masonRes.status === "completed" ? "completed" : masonRes.status === "blocked" ? "blocked" : "failed";
      const result = await recordResult(
        d,
        userId,
        companyId,
        approval,
        identity,
        status,
        masonRes.status === "completed"
          ? undefined
          : { code: masonRes.status, message: masonRes.summary, recoverable: true },
        {
          summary: masonRes.summary,
          pullRequestUrl: masonRes.pullRequestUrl,
          previewUrl: masonRes.previewUrl,
          // The loop's own terminal verdict rides in the audit row: the
          // headline status alone once recorded "completed" for a run
          // whose ledger ended escalated (Dec 29, 2026).
          closedLoopTerminalState: masonRes.diagnostics?.closedLoopTerminalState ?? null,
          ledgerCompleteness: masonRes.diagnostics?.ledgerCompleteness ?? null,
        },
      );
      return {
        ok: masonRes.status === "completed",
        // Dispatched only when the handler's runtime genuinely ran. The
        // handler reports runtimeInvoked explicitly on every exit: the
        // snapshot-restore return (runtime never invoked) and the
        // pre-runtime exits carry false, so those resumes stay pending
        // and retryable; a run that executed — even one whose composed
        // headline is blocked — carries true and flips its payload.
        dispatched: masonRes.diagnostics?.runtimeInvoked === true,
        error: masonRes.status === "completed" ? undefined : masonRes.summary,
        execution_result: result ?? undefined,
      };
    }

    // Endpoint remediation dispatch — payload carries the endpoint
    // marker (repair plan §2.2 step 4): the human approval materializes
    // the endpoint_jobs row through the endpoint service layer. The
    // expiry refusal above has already run, so an expired approval
    // never reaches this branch and materializes nothing.
    const endpointMarkerRaw = asOptionalObject(params.endpointRemediation);
    if (
      endpointMarkerRaw &&
      typeof endpointMarkerRaw.deviceId === "string" &&
      typeof endpointMarkerRaw.operation === "string"
    ) {
      const run = await d.runEndpointRemediation(userId, companyId, approval);
      const status: ExecutionResult["status"] = run.ok
        ? "completed"
        : run.status === "blocked"
          ? "blocked"
          : "failed";
      const result = await recordResult(
        d,
        userId,
        companyId,
        approval,
        identity,
        status,
        run.ok ? undefined : { code: run.status, message: run.message, recoverable: true },
        run.data,
      );
      // The endpoint runtime produced a definitive outcome (job
      // materialized, or a terminal refusal such as a revoked device):
      // the approval is consumed either way, so this is a dispatch.
      // A thrown failure inside the runtime lands in the catch below
      // as resume_exception with dispatched: false — retryable.
      return { ok: run.ok, dispatched: true, error: run.ok ? undefined : run.message, execution_result: result ?? undefined };
    }

    // Work-item dispatch — payload carries a work item id (generic Harmony work).
    if (typeof params.workItemId === "string") {
      const outcome = await d.runWorkItem(userId, params.workItemId);
      const status: ExecutionResult["status"] =
        outcome === "completed"
          ? "completed"
          : outcome === "awaiting_approval"
            ? "pending_approval"
            : "blocked";
      const result = await recordResult(
        d,
        userId,
        companyId,
        approval,
        identity,
        status,
        outcome === "completed"
          ? undefined
          : {
              code: outcome,
              message: `Work item ${params.workItemId} resumed with outcome: ${outcome}.`,
              recoverable: outcome !== "blocked",
            },
        { workItemId: params.workItemId, outcome },
      );
      return {
        ok: outcome === "completed",
        dispatched: true,
        error: outcome === "completed" ? undefined : outcome,
        execution_result: result ?? undefined,
      };
    }

    // No handler for this actor/agent.
    const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
      code: "unsupported_agent",
      message: `No resumption handler for ${approval.original_agent}/${approval.original_domain}.`,
      recoverable: false,
    });
    return { ok: false, dispatched: false, error: "unsupported_agent", execution_result: result ?? undefined };
  } catch (err) {
    const message = err instanceof Error ? err.message : "resume_failed";
    const result = await recordResult(d, userId, companyId, approval, identity, "failed", {
      code: "resume_exception",
      message,
      recoverable: true,
    });
    // A resume that throws before/without its runtime producing a result
    // (resume_exception — classically, the runtime could not be invoked)
    // never dispatched: no flip, payload stays pending and retryable.
    return { ok: false, dispatched: false, error: message, execution_result: result ?? undefined };
  }
}

/**
 * Record a blocked execution_result for a Founder-rejected approval. Called by
 * rejectActionAction after the payload's status is set to rejected.
 */
export async function recordRejectedExecution(
  userId: string,
  approval: ApprovalPayload,
  reason: string,
  companyId: string | null = null,
  deps: Partial<ResumeDeps> = {},
): Promise<ExecutionResult | null> {
  const d: ResumeDeps = { ...defaultDeps(), ...deps };
  const identity = extractExecutionIdentity((approval.original_params ?? {}) as Record<string, unknown>);
  const result = await recordResult(d, userId, companyId, approval, identity, "blocked", {
    code: "rejected",
    message: reason || "Founder rejected the action.",
    recoverable: false,
  });

  // Endpoint lane: a rejected fix is remembered in the endpoint
  // rejection memory (repair plan §2.2 step 4) so it is not re-proposed
  // blindly. Best-effort — the spine record above is the authoritative
  // rejection record, and a memory failure must never break a rejection
  // that has already been recorded.
  const marker = (approval.original_params ?? {}) as Record<string, unknown>;
  if (marker.endpointRemediation) {
    try {
      await d.recordEndpointRejection(userId, approval, reason, companyId);
    } catch (err) {
      console.error("[autonomy/resume] endpoint rejection memory failed", err);
    }
  }

  return result;
}
