/**
 * Unified Autonomy Policy Engine — Connector runtime integration.
 *
 * Replaces scattered risk checks in src/lib/integrations/connector-runtime.ts.
 * All connector capabilities now route through the central policy engine.
 *
 * This is a shim that:
 *  1. Evaluates the policy for the requested connector capability
 *  2. Routes to approval if needed
 *  3. Executes or blocks based on the decision
 */

import "server-only";

import type { ConnectorCapability } from "@/lib/integrations/connectors";
import { evaluateAutonomyPolicy, canExecute, needsApproval, isBlocked } from "./policy-engine";
import { createApprovalPayload, getActiveDirectives } from "./data-access";
import type {
  AutonomyPolicyDecision,
  AutonomyPolicyRequest,
  ActionType,
  AutonomyLevel,
  FounderDirective,
} from "./types";

/**
 * Map connector capability to a policy action type.
 * For now, we classify by mode (read=routine, write=approval-or-destructive).
 * In future, could be more granular per-capability.
 */
function capabilityToAction(connectorId: string, capability: ConnectorCapability): ActionType {
  // For now, treat as generic connector action
  // In practice, could map specific capabilities like "github.merge_pull_request" -> "merge_pull_request"
  return capability.mode === "read" ? "open_pull_request" : "merge_pull_request"; // Placeholder
}

/**
 * Evaluate autonomy policy for a connector capability.
 *
 * This is the NEW entry point that replaces the scattered checks in connector-runtime.ts.
 * Returns a policy decision; the caller decides whether to execute, pause, or block.
 */
export async function evaluateConnectorCapabilityPolicy(
  userId: string,
  companyId: string | null,
  connectorId: string,
  capabilityId: string,
  capability: ConnectorCapability,
  autonomyLevel: AutonomyLevel,
  params?: Record<string, unknown>,
): Promise<AutonomyPolicyDecision> {
  // Determine the action type (could be more granular in future)
  const action = capabilityToAction(connectorId, capability);

  // Get applicable Founder directives. Connector capabilities are
  // orchestrated by Harmony in the operations domain (see the request
  // built below), so the applicable directives are the founder's active
  // directives for that agent + domain — the same lookup every other
  // policy-engine consumer uses.
  const directives: FounderDirective[] = await getActiveDirectives(
    userId,
    companyId,
    "harmony",
    "operations",
  );

  // Build the policy request
  const request: AutonomyPolicyRequest = {
    actor: "agent", // Connector actions are initiated by agents
    agent: "harmony", // For now, all connectors are orchestrated by Harmony
    domain: "operations", // Placeholder; could be more specific per connector
    action,
    current_autonomy_level: autonomyLevel,
    applicable_directives: directives,
    params: params ?? {},
  };

  // Evaluate the policy
  return evaluateAutonomyPolicy(request);
}

/**
 * Integrate with the existing connector runtime.
 *
 * This would be called from connector-runtime.ts instead of the current
 * inline risk check logic. It returns structured guidance on what to do.
 */
export async function validateConnectorCapabilityExecution(
  userId: string,
  companyId: string | null,
  connectorId: string,
  capabilityId: string,
  capability: ConnectorCapability,
  autonomyLevel: AutonomyLevel,
  params?: Record<string, unknown>,
): Promise<{
  can_execute: boolean;
  can_execute_now: boolean; // false if approval_required
  needs_approval: boolean;
  is_blocked: boolean;
  approval_id?: string;
  reason: string;
}> {
  const decision = await evaluateConnectorCapabilityPolicy(
    userId,
    companyId,
    connectorId,
    capabilityId,
    capability,
    autonomyLevel,
    params,
  );

  if (canExecute(decision)) {
    return {
      can_execute: true,
      can_execute_now: true,
      needs_approval: false,
      is_blocked: false,
      reason: decision.reason,
    };
  }

  if (needsApproval(decision)) {
    // Create and persist the approval payload
    if (decision.approval_payload) {
      const approvalPayload = await createApprovalPayload(userId, companyId, decision.approval_payload);
      if (approvalPayload) {
        return {
          can_execute: true,
          can_execute_now: false,
          needs_approval: true,
          is_blocked: false,
          approval_id: approvalPayload.approval_id,
          reason: decision.reason,
        };
      }
    }
  }

  if (isBlocked(decision)) {
    return {
      can_execute: false,
      can_execute_now: false,
      needs_approval: false,
      is_blocked: true,
      reason: decision.reason,
    };
  }

  // Default safe fallback
  return {
    can_execute: false,
    can_execute_now: false,
    needs_approval: false,
    is_blocked: true,
    reason: "Policy decision was indeterminate; blocked for safety.",
  };
}
