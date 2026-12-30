/**
 * Unified Autonomy Policy Engine — Database layer.
 *
 * Typed data-access functions for persisting and querying:
 *  - Founder directives (permissions)
 *  - Approval payloads (paused executions)
 *  - Execution results (audit trail)
 *
 * Uses Supabase server client (RLS enforces owner/company scoping).
 * All functions are server-only.
 */

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createWorkforceClient } from "@/lib/event-mesh/workforce-client";
import type {
  FounderDirective,
  ApprovalPayload,
  ExecutionResult,
  AutonomyActor,
  AutonomyAgent,
  AutonomyDomain,
  ActionType,
} from "./types";

/**
 * Database schema expectations:
 * - founder_directives: id, user_id, company_id, agent, domain, allowed_actions[], denied_actions[], status, granted_at, expires_at, delegated_to_approver, created_at, updated_at
 * - approval_payloads: id, user_id, company_id, approval_id, original_agent, original_action, original_params, required_context, created_at, expires_at, status, founder_approved_at, rejection_reason
 * - execution_results: id, user_id, company_id, execution_id, agent, domain, action, status, approval_id, completed_at, result_data, error, created_at, expires_at, emitted_to[]
 *
 * All tables have RLS that scopes rows to (user_id, company_id).
 */

/**
 * Create a new Founder directive.
 */
export async function createFounderDirective(
  userId: string,
  companyId: string | null,
  directive: Omit<FounderDirective, "id" | "founder_id" | "created_at" | "updated_at">,
): Promise<FounderDirective | null> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("founder_directives")
    .insert({
      user_id: userId,
      company_id: companyId,
      founder_id: userId,
      agent: directive.agent,
      domain: directive.domain,
      allowed_actions: directive.allowed_actions,
      denied_actions: directive.denied_actions,
      max_concurrent_actions: directive.max_concurrent_actions,
      rate_limit_per_minute: directive.rate_limit_per_minute,
      status: directive.status,
      granted_at: directive.granted_at,
      expires_at: directive.expires_at,
      delegated_to_approver: directive.delegated_to_approver,
    })
    .select()
    .single();

  if (error) {
    console.error("[autonomy/db] createFounderDirective", error.message);
    return null;
  }

  return (data as FounderDirective) ?? null;
}

/**
 * Get active Founder directives for an agent + domain.
 */
export async function getActiveDirectives(
  userId: string,
  companyId: string | null,
  agent: AutonomyAgent,
  domain: AutonomyDomain,
): Promise<FounderDirective[]> {
  const supabase = await createWorkforceClient();

  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("founder_directives")
    .select("*")
    .eq("user_id", userId)
    .eq("company_id", companyId)
    .eq("agent", agent)
    .eq("domain", domain)
    .eq("status", "active")
    .or(`expires_at.is.null,expires_at.gt.${now}`)
    .order("granted_at", { ascending: false });

  if (error) {
    console.error("[autonomy/db] getActiveDirectives", error.message);
    return [];
  }

  return (data as FounderDirective[]) ?? [];
}

/**
 * Revoke a Founder directive.
 */
export async function revokeDirective(
  userId: string,
  directiveId: string,
): Promise<boolean> {
  const supabase = await createClient();

  const { error } = await supabase
    .from("founder_directives")
    .update({ status: "revoked", updated_at: new Date().toISOString() })
    .eq("id", directiveId)
    .eq("user_id", userId);

  if (error) {
    console.error("[autonomy/db] revokeDirective", error.message);
    return false;
  }

  return true;
}

/**
 * Save an approval payload (pause execution, await approval).
 */
export async function createApprovalPayload(
  userId: string,
  companyId: string | null,
  payload: ApprovalPayload,
): Promise<ApprovalPayload | null> {
  const supabase = await createWorkforceClient();

  const { data, error } = await supabase
    .from("approval_payloads")
    .insert({
      user_id: userId,
      company_id: companyId,
      approval_id: payload.approval_id,
      original_actor: payload.original_actor,
      original_agent: payload.original_agent,
      original_domain: payload.original_domain,
      original_action: payload.original_action,
      original_params: payload.original_params,
      required_context: payload.required_context,
      created_at: payload.created_at,
      expires_at: payload.expires_at,
      status: "pending",
    })
    .select()
    .single();

  if (error) {
    console.error("[autonomy/db] createApprovalPayload", error.message);
    return null;
  }

  return (data as ApprovalPayload) ?? null;
}

/**
 * Get a pending approval payload by ID.
 */
export async function getApprovalPayload(
  userId: string,
  approvalId: string,
): Promise<ApprovalPayload | null> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("approval_payloads")
    .select("*")
    .eq("user_id", userId)
    .eq("approval_id", approvalId)
    .eq("status", "pending")
    .maybeSingle();

  if (error) {
    console.error("[autonomy/db] getApprovalPayload", error.message);
    return null;
  }

  return (data as ApprovalPayload) ?? null;
}

/**
 * Load a payload by ID only once it is marked approved.
 *
 * NOTE: execution resumption does NOT use this loader. Resume runs on the
 * still-pending payload (see getApprovalPayload) and callers flip the payload
 * to approved only after a successful resume (flip-after-success), so this
 * loader serves post-decision reads only.
 */
export async function getApprovedApprovalPayload(
  userId: string,
  approvalId: string,
): Promise<ApprovalPayload | null> {
  const supabase = await createWorkforceClient();

  const { data, error } = await supabase
    .from("approval_payloads")
    .select("*")
    .eq("user_id", userId)
    .eq("approval_id", approvalId)
    .eq("status", "approved")
    .maybeSingle();

  if (error) {
    console.error("[autonomy/db] getApprovedApprovalPayload", error.message);
    return null;
  }

  return (data as ApprovalPayload | null) ?? null;
}

export async function getApprovalById(
  userId: string,
  approvalId: string,
): Promise<{ approval_id: string; status: string; founder_approved_at: string | null } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("approval_payloads")
    .select("approval_id,status,founder_approved_at")
    .eq("user_id", userId)
    .eq("approval_id", approvalId)
    .maybeSingle();

  if (error) {
    console.error("[autonomy/db] getApprovalById", error.message);
    return null;
  }
  return (data as { approval_id: string; status: string; founder_approved_at: string | null } | null) ?? null;
}

/**
 * List pending approvals for a user/company (for Review Queue).
 */
export async function listPendingApprovals(
  userId: string,
  companyId: string | null,
): Promise<ApprovalPayload[]> {
  const supabase = await createWorkforceClient();

  const { data, error } = await supabase
    .from("approval_payloads")
    .select("*")
    .eq("user_id", userId)
    .eq("company_id", companyId)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) {
    console.error("[autonomy/db] listPendingApprovals", error.message);
    return [];
  }

  return (data as ApprovalPayload[]) ?? [];
}

/**
 * Approve a pending approval payload.
 */
export async function approveApproval(
  userId: string,
  approvalId: string,
): Promise<boolean> {
  const supabase = await createClient();

  const { error } = await supabase
    .from("approval_payloads")
    .update({
      status: "approved",
      founder_approved_at: new Date().toISOString(),
    })
    .eq("user_id", userId)
    .eq("approval_id", approvalId)
    .eq("status", "pending");

  if (error) {
    console.error("[autonomy/db] approveApproval", error.message);
    return false;
  }

  return true;
}

/**
 * Reject a pending approval payload.
 */
export async function rejectApproval(
  userId: string,
  approvalId: string,
  reason: string,
): Promise<boolean> {
  const supabase = await createClient();

  const { error } = await supabase
    .from("approval_payloads")
    .update({
      status: "rejected",
      rejection_reason: reason,
      founder_approved_at: new Date().toISOString(),
    })
    .eq("user_id", userId)
    .eq("approval_id", approvalId)
    .eq("status", "pending");

  if (error) {
    console.error("[autonomy/db] rejectApproval", error.message);
    return false;
  }

  return true;
}

/**
 * Record an execution result (audit trail).
 *
 * execution_results.execution_id is UNIQUE, so recording upserts on that
 * column: when a recoverable failure is re-dispatched and records a new
 * outcome for the same execution, the new row supersedes the stale one
 * instead of the insert failing on the unique constraint and silently
 * leaving the audit trail pointing at the old outcome. Recording stays
 * non-fatal by design — a persistence failure logs and returns null.
 */
export async function recordExecutionResult(
  userId: string,
  companyId: string | null,
  result: ExecutionResult,
): Promise<ExecutionResult | null> {
  const supabase = await createWorkforceClient();

  const { data, error } = await supabase
    .from("execution_results")
    .upsert(
      {
        user_id: userId,
        company_id: companyId,
        execution_id: result.execution_id,
        request_id: result.request_id ?? null,
        correlation_id: result.correlation_id ?? null,
        agent: result.agent,
        domain: result.domain,
        action: result.action,
        status: result.status,
        required_approval: result.required_approval,
        approval_id: result.approval_id ?? null,
        // Clearable columns are written as explicit nulls: the Supabase
        // client serializes with JSON.stringify, which drops undefined
        // values from the payload, and an upsert that omits a column
        // leaves the superseded row's value in place (Dec 29, 2026: a
        // completed row kept a prior attempt's error). Nulls make a
        // superseding record supersede in full.
        founder_approved_at: result.founder_approved_at ?? null,
        completed_at: result.completed_at ?? null,
        result_data: result.result_data ?? null,
        error: result.error ?? null,
        created_at: result.created_at,
        expires_at: result.expires_at,
        emitted_to: result.emitted_to,
      },
      { onConflict: "execution_id" },
    )
    .select()
    .single();

  if (error) {
    console.error("[autonomy/db] recordExecutionResult", error.message);
    return null;
  }

  return (data as ExecutionResult) ?? null;
}

/**
 * List execution results for audit/visibility (last 100, most recent first).
 */
export async function listExecutionResults(
  userId: string,
  companyId: string | null,
): Promise<ExecutionResult[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("execution_results")
    .select("*")
    .eq("user_id", userId)
    .eq("company_id", companyId)
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) {
    console.error("[autonomy/db] listExecutionResults", error.message);
    return [];
  }

  return (data as ExecutionResult[]) ?? [];
}

function nonEmptyIdentity(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function findExecutionResultByIdentity(input: {
  userId: string;
  companyId: string | null;
  column: "execution_id" | "request_id" | "correlation_id";
  value: string;
}): Promise<ExecutionResult | null> {
  const identity = nonEmptyIdentity(input.value);
  if (!identity) return null;

  const supabase = await createWorkforceClient();
  const { data, error } = await supabase
    .from("execution_results")
    .select("*")
    .eq("user_id", input.userId)
    .eq("company_id", input.companyId)
    .eq(input.column, identity)
    .maybeSingle();

  if (error) {
    console.error(`[autonomy/db] findExecutionResultBy${input.column}`, error.message);
    return null;
  }

  return (data as ExecutionResult | null) ?? null;
}

export async function findExecutionResultByExecutionId(
  userId: string,
  companyId: string | null,
  executionId: string,
): Promise<ExecutionResult | null> {
  return findExecutionResultByIdentity({
    userId,
    companyId,
    column: "execution_id",
    value: executionId,
  });
}

export async function findExecutionResultByRequestId(
  userId: string,
  companyId: string | null,
  requestId: string,
): Promise<ExecutionResult | null> {
  return findExecutionResultByIdentity({
    userId,
    companyId,
    column: "request_id",
    value: requestId,
  });
}

export async function findExecutionResultByCorrelationId(
  userId: string,
  companyId: string | null,
  correlationId: string,
): Promise<ExecutionResult | null> {
  return findExecutionResultByIdentity({
    userId,
    companyId,
    column: "correlation_id",
    value: correlationId,
  });
}
