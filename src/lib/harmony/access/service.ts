import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { executeWorkItem } from "@/lib/harmony/os/execution";
import type { WorkItem } from "@/types/database";
import type { AccessIdentity, AccessInboundMessage, AccessReply } from "./types";

/**
 * User-explicit Harmony turn for bearer/bridge identities.
 *
 * Session-mode callers get the canonical conversational brain
 * (runOperator) in the route. Bearer/bridge callers have no cookie
 * session, and the codebase's conversational layer is session-scoped
 * throughout — so their instruction is executed through the governed
 * work path instead: a work item is created for the caller's company
 * (service-role client, explicitly user-scoped) and run through
 * executeWorkItem, the same governed execution the web delegation ends
 * in, with its autonomy/approval gates fully intact. The reply reports
 * the real outcome, including when execution parks for approval.
 */
export async function handleAccessMessage(
  identity: AccessIdentity,
  message: AccessInboundMessage,
): Promise<AccessReply> {
  const text = message.text.trim();
  if (!text) {
    return { reply: "Empty message.", intent: "general", outcome: null };
  }
  if (!identity.companyId) {
    return {
      reply: "No company workspace is associated with this identity yet.",
      intent: "general",
      outcome: "blocked",
    };
  }

  const admin = createAdminClient();
  if (!admin) {
    return {
      reply: "Harmony access is not configured on this deployment.",
      intent: "general",
      outcome: "blocked",
    };
  }

  const title = text.split("\n")[0].slice(0, 200);
  const { data, error } = await admin
    .from("work_items")
    .insert({
      user_id: identity.userId,
      company_id: identity.companyId,
      department_id: null,
      title,
      description: text.slice(0, 20_000),
      status: "pending",
      priority: "medium",
    })
    .select("*")
    .single();

  if (error || !data) {
    console.error("[harmony/access] work item insert failed", error);
    return {
      reply: "Harmony could not record this instruction.",
      intent: "execution_request",
      outcome: "blocked",
    };
  }

  const item = data as WorkItem;
  const outcome = await executeWorkItem(admin, identity.userId, item);
  const reply =
    outcome === "completed"
      ? `Done — Harmony executed your instruction (work item ${item.id}).`
      : outcome === "awaiting_approval"
        ? `Your instruction is recorded (work item ${item.id}) and is waiting for approval before Harmony executes it.`
        : `Harmony recorded your instruction (work item ${item.id}) but execution was blocked by policy or configuration.`;

  return {
    reply,
    intent: "execution_request",
    actionTaken: { type: "work_delegated", label: title },
    outcome,
    workItemId: item.id,
  };
}
