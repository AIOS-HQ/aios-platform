"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth/user";
import { currentUserIsAdmin } from "@/lib/auth/roles";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import { recordAgentChatExchange, sendAgentChat } from "@/lib/workforce/chat";
import {
  classifyMasonMessage,
  isMasonAddressedEngineeringRequest,
  isMasonExecutionRequest,
} from "@/lib/workforce/mason-intent";
import { getAiosAgent } from "@/lib/workforce/registry";
import { handleMasonEngineeringMessage } from "@/lib/workforce/mason-action";
import { masonRuntimeHealth } from "@/lib/harmony/code/mason-production-runtime";
import { masonFounderApproved } from "@/lib/workforce/mason-approval";
import {
  createMasonChatCorrelationId,
  logMasonChatFailure,
  logMasonChatPhase,
  type MasonChatDiagnosticPhase,
} from "@/lib/workforce/chat-diagnostics";
import { LIMITS, exceedsLimits } from "@/lib/limits";
import type { ActionState } from "@/lib/types";



/** Founder sends a message to an AIOS agent; Mason messages enter the engineering runtime path. */
export async function sendAgentChatAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const correlationId = createMasonChatCorrelationId();
  let currentPhase: MasonChatDiagnosticPhase = "mason_chat_server_entered";

  const t = await getTranslations("harmony");
  const agent = String(formData.get("agent") ?? "");
  const message = String(formData.get("message") ?? "").trim();

  let userId: string | null = null;
  let companyId: string | null = null;
  let executionId: string | null = null;

  try {
    const user = await requireUser();
    userId = user.id;

    await logMasonChatPhase(currentPhase, {
      correlationId,
      userId,
      companyId,
      executionId,
      agentKey: agent,
      functionName: "sendAgentChatAction",
      selectedPath: "pending",
    });

    currentPhase = "mason_chat_agent_resolved";
    await logMasonChatPhase(currentPhase, {
      correlationId,
      userId,
      companyId,
      executionId,
      agentKey: agent,
      functionName: "sendAgentChatAction",
      selectedPath: "pending",
    });

    if (!getAiosAgent(agent)) return { status: "error", message: t("errors.generic") };
    if (!message) return { status: "error", message: t("errors.generic") };
    if (exceedsLimits([[message, LIMITS.noteContent]])) {
      return { status: "error", message: t("errors.tooLong") };
    }

    companyId = await resolvePrimaryCompanyId();
    currentPhase = "mason_chat_company_resolved";
    await logMasonChatPhase(currentPhase, {
      correlationId,
      userId,
      companyId,
      executionId,
      agentKey: agent,
      functionName: "sendAgentChatAction",
      selectedPath: "pending",
    });

    if (agent === "mason") {
      const intent = classifyMasonMessage(message);
      const readOnly = intent === "read_only";
      await logMasonChatPhase("mason_chat_readonly_guard_evaluated", {
        correlationId,
        userId,
        companyId,
        executionId,
        agentKey: agent,
        readonlyGuardResult: readOnly,
        functionName: "classifyMasonMessage",
      });

      const intentCategory =
        intent === "read_only"
          ? "conversation_read_only"
          : intent === "execution"
            ? "engineering_mutation"
            : "conversation";
      await logMasonChatPhase("mason_chat_intent_classified", {
        correlationId,
        userId,
        companyId,
        executionId,
        agentKey: agent,
        intentCategory,
        readonlyGuardResult: readOnly,
        functionName: "sendAgentChatAction",
      });

      if (readOnly) {
        await logMasonChatPhase("mason_chat_path_selected", {
          correlationId,
          userId,
          companyId,
          executionId,
          agentKey: agent,
          intentCategory,
          readonlyGuardResult: true,
          selectedPath: "conversation",
          functionName: "sendAgentChatAction",
        });

        const health = await masonRuntimeHealth(userId);
        const assistantMessage =
          health.healthStatus === "operational"
            ? "Mason runtime operational with current evidence."
            : `Mason runtime ${health.healthStatus}: ${health.healthReason}.`;

        const ok = await recordAgentChatExchange({
          userId,
          companyId,
          agent,
          userMessage: message,
          assistantMessage,
          refs: {
            conversation_mode: "read_only",
            correlationId,
            runtime_health_status: health.healthStatus,
            evidence_tier: health.vercelEvidenceTier,
          },
        });
        if (!ok) return { status: "error", message: t("errors.generic") };

        currentPhase = "mason_chat_response_returned";
        await logMasonChatPhase(currentPhase, {
          correlationId,
          userId,
          companyId,
          executionId,
          agentKey: agent,
          intentCategory,
          readonlyGuardResult: true,
          selectedPath: "conversation",
          functionName: "sendAgentChatAction",
        }, {
          actionStatus: "success",
        });

        revalidatePath(`/harmony/workforce/${agent}`);

        return { status: "success", message: "" };
      }

      if (!isMasonExecutionRequest(message)) {
        // Conversation lane: questions and plain code-writing asks are
        // answered in chat exactly like the other agents — no execution, so
        // no founder/approval gate applies. (Before this lane existed, every
        // non-read-only Mason message fell into the engineering path below
        // and non-founder owners got the generic error even for "write a
        // debounce function".)
        await logMasonChatPhase("mason_chat_path_selected", {
          correlationId,
          userId,
          companyId,
          executionId,
          agentKey: agent,
          intentCategory,
          readonlyGuardResult: false,
          selectedPath: "conversation",
          functionName: "sendAgentChatAction",
        });

        const ok = await sendAgentChat({ userId, companyId, agent, message });
        if (!ok) return { status: "error", message: t("errors.generic") };

        currentPhase = "mason_chat_response_returned";
        await logMasonChatPhase(currentPhase, {
          correlationId,
          userId,
          companyId,
          executionId,
          agentKey: agent,
          intentCategory,
          readonlyGuardResult: false,
          selectedPath: "conversation",
          functionName: "sendAgentChatAction",
        }, {
          actionStatus: "success",
        });

        revalidatePath(`/harmony/workforce/${agent}`);
        return { status: "success", message: "" };
      }

      const founderVerified = await currentUserIsAdmin();
      if (!founderVerified) {
        return { status: "error", message: t("errors.generic") };
      }
      const founderApproved = masonFounderApproved(formData.get("founder_approved"));

      await logMasonChatPhase("mason_chat_path_selected", {
        correlationId,
        userId,
        companyId,
        executionId,
        agentKey: agent,
        intentCategory,
        readonlyGuardResult: false,
        selectedPath: "engineering_execution",
        functionName: "sendAgentChatAction",
      });

      await logMasonChatPhase("mason_chat_engineering_handler_called", {
        correlationId,
        userId,
        companyId,
        executionId,
        agentKey: agent,
        intentCategory,
        readonlyGuardResult: false,
        selectedPath: "engineering_execution",
        functionName: "handleMasonEngineeringMessage",
      });

      const result = await handleMasonEngineeringMessage({
        userId,
        companyId,
        message,
        founderApproved,
        correlationId,
        requesterAuthorization: {
          role: "admin",
          verified: true,
          source: "server_session",
        },
      });

      executionId =
        typeof result.diagnostics?.executionId === "string"
          ? result.diagnostics.executionId
          : null;

      await logMasonChatPhase("mason_chat_runtime_called", {
        correlationId,
        userId,
        companyId,
        executionId,
        agentKey: agent,
        intentCategory,
        readonlyGuardResult: false,
        selectedPath: "engineering_execution",
        functionName: "runMasonProductionRuntime",
      });
      await logMasonChatPhase("mason_chat_approval_result_received", {
        correlationId,
        userId,
        companyId,
        executionId,
        agentKey: agent,
        intentCategory,
        readonlyGuardResult: false,
        selectedPath: "engineering_execution",
        approvalId: result.summary.match(/Approval ID:\s*([^\.\s]+)/i)?.[1] ?? null,
        functionName: "determineMasonExecutionReadiness",
      }, {
        masonStatus: result.status,
        retrievalStatus: result.diagnostics?.retrievalStatus,
      });

      const ok = await recordAgentChatExchange({
        userId,
        companyId,
        agent,
        userMessage: message,
        assistantMessage: `Mason runtime: ${result.status}.\n${result.summary}`,
        refs: { runtime: result, correlationId },
      });
      if (!ok) return { status: "error", message: t("errors.generic") };

      currentPhase = "mason_chat_response_returned";
      await logMasonChatPhase(currentPhase, {
        correlationId,
        userId,
        companyId,
        executionId,
        agentKey: agent,
        intentCategory,
        readonlyGuardResult: false,
        selectedPath: "engineering_execution",
        approvalId: result.summary.match(/Approval ID:\s*([^\.\s]+)/i)?.[1] ?? null,
        functionName: "sendAgentChatAction",
      }, {
        actionStatus: result.status === "failed" || (result.status === "blocked" && !founderApproved) ? "error" : "success",
      });

      const isTerminalFailure = result.status === "failed";
      const isBlockedAwaitingApproval = result.status === "blocked" && !founderApproved;

      revalidatePath(`/harmony/workforce/${agent}`);

      return {
        status: isTerminalFailure || isBlockedAwaitingApproval ? "error" : "success",
        message:
          isTerminalFailure || isBlockedAwaitingApproval
            ? `${result.summary} (ref: ${correlationId})`
            : "",
      };
    }

    // Governed-routing screen for every non-Mason agent's chat: a message
    // explicitly addressed to Mason that carries an engineering signal is
    // a work order for Mason's governed runtime, no matter which agent's
    // page received it. Without this screen it would fall through to
    // sendAgentChat below — a free-form persona completion that can
    // narrate an execution that never happened (the latent hole behind
    // the Dec 29, 2026 diagnosis). The predicate is the operator
    // console's own, shared from mason-intent; the routing mirrors the
    // operator route exactly: the runtime's real result, or — when the
    // runtime itself cannot be reached — the honest fallback. Never the
    // persona model.
    if (isMasonAddressedEngineeringRequest(message)) {
      await logMasonChatPhase("mason_chat_path_selected", {
        correlationId,
        userId,
        companyId,
        executionId,
        agentKey: agent,
        intentCategory: "engineering_mutation",
        readonlyGuardResult: false,
        selectedPath: "engineering_execution",
        functionName: "sendAgentChatAction",
      });

      let assistantMessage: string;
      try {
        const founderVerified = await currentUserIsAdmin();
        const mason = await handleMasonEngineeringMessage({
          userId,
          companyId,
          message,
          founderApproved: false,
          requesterAuthorization: {
            role: founderVerified ? "admin" : "system",
            verified: founderVerified,
            source: "server_session",
          },
        });
        executionId =
          typeof mason.diagnostics?.executionId === "string"
            ? mason.diagnostics.executionId
            : null;
        assistantMessage = [
          "Routed to Mason through the Unified Autonomy Policy Engine.",
          mason.summary,
        ]
          .filter(Boolean)
          .join("\n\n");
      } catch (e) {
        console.error("[chat-actions] Mason engineering routing failed", e);
        assistantMessage =
          "I routed this to Mason, but Mason's governed runtime could not be reached, so nothing was executed. No branch, commit, or pull request was created. Please try again in a moment.";
      }

      const ok = await recordAgentChatExchange({
        userId,
        companyId,
        agent,
        userMessage: message,
        assistantMessage,
        refs: { routed_to_mason: true, correlationId },
      });
      if (!ok) return { status: "error", message: t("errors.generic") };

      currentPhase = "mason_chat_response_returned";
      await logMasonChatPhase(currentPhase, {
        correlationId,
        userId,
        companyId,
        executionId,
        agentKey: agent,
        intentCategory: "engineering_mutation",
        readonlyGuardResult: false,
        selectedPath: "engineering_execution",
        functionName: "sendAgentChatAction",
      }, {
        actionStatus: "success",
      });

      revalidatePath(`/harmony/workforce/${agent}`);

      return { status: "success", message: "" };
    }

    const ok = await sendAgentChat({ userId, companyId, agent, message });
    if (!ok) return { status: "error", message: t("errors.generic") };

    currentPhase = "mason_chat_response_returned";
    await logMasonChatPhase(currentPhase, {
      correlationId,
      userId,
      companyId,
      executionId,
      agentKey: agent,
      intentCategory: "non_mason_chat",
      selectedPath: "conversation",
      functionName: "sendAgentChatAction",
    }, {
      actionStatus: "success",
    });

    revalidatePath(`/harmony/workforce/${agent}`);

    return { status: "success", message: "" };
  } catch (error) {
    await logMasonChatFailure(currentPhase, {
      correlationId,
      userId,
      companyId,
      executionId,
      agentKey: agent,
      functionName: "sendAgentChatAction",
    }, error);

    throw error;
  }
}
