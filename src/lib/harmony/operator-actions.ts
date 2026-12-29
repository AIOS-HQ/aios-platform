"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { requireUser } from "@/lib/auth/user";
import { currentUserIsAdmin } from "@/lib/auth/roles";
import { detectIntent } from "@/lib/ai/intents";
import { getProvider, isRealProviderConfigured } from "@/lib/ai/provider";
import { buildRecommendations } from "@/lib/harmony/advisor";
import { resolvePrimaryCompanyId, getJuliusAwareness } from "@/lib/julius/wiring";
import { buildHarmonyReflection } from "@/lib/harmony/reflection";
import { buildExecutiveWorkspace } from "@/lib/harmony/executive-workspace";
import {
  buildAutonomousExecutionOrchestration,
  isMajorExecutionSequence,
  recordAeoLaunchContext,
} from "@/lib/harmony/autonomous-execution-orchestrator";
import { LIMITS } from "@/lib/limits";
import { requiresApproval, type AutonomyLevel } from "@/lib/harmony/os/autonomy";
import { delegateToHarmony } from "@/lib/harmony/os/delegate-actions";
import { internalRuntimeHealthApi } from "@/lib/runtime/health-api";
import type { ProbeScope } from "@/lib/runtime/probes/types";
import { createWorkItem } from "@/lib/workforce/work-queue";
import {
  isOversizedOperatorInput,
  saveOversizedInstructionAsWork,
} from "@/lib/harmony/operator-intake";
import {
  harmonyClarifyExecution,
  consumePendingHarmonyClarification,
} from "@/lib/harmony/clarification";
import { buildEnvelopePromptContext } from "@/lib/harmony/envelope-context";
import { handleMasonEngineeringMessage } from "@/lib/workforce/mason-action";
import { masonOwnsEngineeringTask } from "@/lib/harmony/code/mason";
import { isMasonAddressedMessage } from "@/lib/workforce/mason-intent";
import type { OperatorResult } from "@/lib/ai/types";
import type { PersonalGoal, PersonalNote, PersonalTask } from "@/types/database";

/**
 * Harmony reads the shared Julius brain before composing a free-form reply, so
 * she always responds with the latest cross-workforce context (objectives,
 * decisions, recent activity, knowledge). Company-scoped and fail-open: any
 * issue resolving context simply falls back to the base system prompt.
 */
async function juliusSystemPrompt(base: string, userId: string): Promise<string> {
  try {
    const companyId = await resolvePrimaryCompanyId();
    if (!companyId) return base;
    const a = await getJuliusAwareness(userId, companyId);
    if (a.total === 0) return base;
    const fmt = (items: { title: string }[]) =>
      items.slice(0, 5).map((i) => `- ${i.title}`).join("\n");
    const blocks: string[] = [];
    if (a.objectives.length) blocks.push(`Objectives:\n${fmt(a.objectives)}`);
    if (a.decisions.length) blocks.push(`Recent decisions:\n${fmt(a.decisions)}`);
    if (a.activities.length) blocks.push(`Recent activity:\n${fmt(a.activities)}`);
    if (a.knowledge.length) blocks.push(`Knowledge:\n${fmt(a.knowledge)}`);
    if (!blocks.length) return base;
    return `${base}\n\nShared context from Julius (the AIOS organizational brain) — use it to inform your answer:\n${blocks.join("\n\n")}`;
  } catch {
    return base;
  }
}

async function harmonySystemPrompt(base: string, userId: string, input?: string): Promise<string> {
  try {
    const companyId = await resolvePrimaryCompanyId();
    if (companyId && (await currentUserIsAdmin())) {
      // Foundation 2 (Law 5): reason from the Company Context Envelope.
      const envCtx = await buildEnvelopePromptContext(companyId);
      const baseWithEnv = envCtx ? `${base}\n\n${envCtx}` : base;
      if (input && isMajorExecutionSequence(input)) {
        const orchestration = await buildAutonomousExecutionOrchestration({
          userId,
          companyId,
          objective: input,
        });
        return `${baseWithEnv}\n\n${orchestration.executiveWorkspace.promptContext}\n\n${orchestration.promptContext}`;
      }
      const workspace = await buildExecutiveWorkspace(userId, companyId);
      return `${baseWithEnv}\n\n${workspace.promptContext}`;
    }
  } catch (e) {
    console.error("[operator-actions] executive workspace context failed", e);
  }

  return juliusSystemPrompt(base, userId);
}

/**
 * True when the founder is asking Harmony to reflect / report what she has
 * learned. Handled in-conversation (no navigation) by the Reflection Engine,
 * so it must NOT be treated as a streamable free-form prompt.
 */
function isReflectionRequest(input: string): boolean {
  const lower = (input ?? "").trim().toLowerCase();
  if (!lower) return false;
  if (lower.startsWith("reflect")) return true;
  return [
    "what have you learned",
    "what have we learned",
    "lessons learned",
    "reflect on",
    "your reflection",
    "what patterns",
    "what have you observed",
  ].some((p) => lower.includes(p));
}

/**
 * True when the founder explicitly addresses Mason AND the message carries a
 * software-engineering signal Mason owns. Such requests must ALWAYS reach
 * Mason's governed runtime (handleMasonEngineeringMessage) — never the
 * free-form chat model.
 *
 * Why this check runs before detectIntent: detectIntent's negation guard
 * ("do not merge", "do not deploy", …) vetoes the whole message, so an
 * execution request carrying a scoped guardrail — exactly how the Dec 29
 * live test was phrased ("…open a pull request. Do not merge the pull
 * request.") — classified as "general", streamed as free-form chat, and the
 * chat model narrated a branch/commit/PR completion that never happened. No
 * approval payload, no ledger, no GitHub writes. The runtime owns every
 * reply for these requests: plan, approval pause, execution evidence, or a
 * blocked reason.
 */
function isMasonAddressedEngineeringRequest(text: string): boolean {
  return isMasonAddressedMessage(text) && masonOwnsEngineeringTask(text);
}

/**
 * Invoke Mason's governed runtime for an engineering request and shape its
 * real result as the operator reply. Returns null when the runtime itself
 * could not be reached (threw) so each caller decides its own fallback —
 * the execution branch keeps its legacy delegation fallback, while the
 * Mason-addressed route must NOT fall back to free-form chat (see
 * isMasonAddressedEngineeringRequest).
 */
async function routeMasonEngineering(args: {
  userId: string;
  companyId: string;
  text: string;
  title: string;
}): Promise<OperatorResult | null> {
  try {
    const founderVerified = await currentUserIsAdmin();
    const mason = await handleMasonEngineeringMessage({
      userId: args.userId,
      companyId: args.companyId,
      message: args.text,
      founderApproved: false,
      requesterAuthorization: {
        role: founderVerified ? "admin" : "system",
        verified: founderVerified,
        source: "server_session",
      },
    });
    return {
      intent: "execution_request",
      reply: ["Routed to Mason through the Unified Autonomy Policy Engine.", mason.summary]
        .filter(Boolean)
        .join("\n\n"),
      actionTaken: { type: "work_delegated", label: args.title },
    };
  } catch (e) {
    console.error("[operator-actions] Mason engineering routing failed", e);
    return null;
  }
}

async function getOrCreateOperatorConversation(supabase: Awaited<ReturnType<typeof createClient>>, userId: string) {
  const { data: existing } = await supabase
    .from("conversations")
    .select("id")
    .eq("user_id", userId)
    .eq("contact", "life-operator")
    .maybeSingle();

  if (existing?.id) return existing.id;

const { data: channel, error: channelError } = await supabase
    .from("channels")
    .insert({
      user_id: userId,
      kind: "web_chat",
      name: "Life Operator",
      status: "connected",
    })
    .select("id")
    .single();

  if (channelError || !channel?.id) {
    console.error("[operator-actions] channel insert failed", channelError);
    return null;
  }

  const { data: conversation, error: conversationError } = await supabase
    .from("conversations")
    .insert({
      user_id: userId,
      channel_id: channel.id,
      contact: "life-operator",
      subject: "Life Operator",
      status: "open",
      last_message_at: new Date().toISOString(),
    })
    .select("id")
    .single();

  if (conversationError || !conversation?.id) {
    console.error("[operator-actions] conversation insert failed", conversationError);
    return null;
  }

  return conversation.id;
}

async function saveOperatorMessage(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  conversationId: string,
  direction: "inbound" | "outbound",
  body: string,
  status: "received" | "sent" = direction === "inbound" ? "received" : "sent",
) {
  await supabase.from("messages").insert({
  user_id: userId,
  conversation_id: conversationId,
  direction,
  body,
  status,
  read_at: direction === "outbound" ? null : new Date().toISOString(),
});

  await supabase
    .from("conversations")
    .update({ last_message_at: new Date().toISOString() })
    .eq("id", conversationId)
    .eq("user_id", userId);
}

async function persistOperatorReply(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  conversationId: string,
  result: OperatorResult,
) {
  await saveOperatorMessage(
    supabase,
    userId,
    conversationId,
    "outbound",
    result.reply,
  );

  return result;
}

export async function loadOperatorMessages() {
  const user = await requireUser();
  const supabase = await createClient();
  const conversationId = await getOrCreateOperatorConversation(
    supabase,
    user.id,
  );
await supabase
  .from("messages")
  .update({ read_at: new Date().toISOString() })
  .eq("user_id", user.id)
  .eq("conversation_id", conversationId)
  .eq("direction", "outbound")
  .is("read_at", null);
  const { data } = await supabase
    .from("messages")
    .select("id,direction,body,created_at")
    .eq("user_id", user.id)
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
.limit(100);

 const messages = (data ?? []).reverse();

return messages.map((message) => {
  return {
    id: message.id,
    role: message.direction === "inbound" ? "user" : "assistant",
    text: message.body,
  };
});
}

/**
 * The Life Operator. Detects intent and either performs a concrete action
 * (create task/goal), produces a transparent rule-based answer (summarize /
 * suggest / reflect), or — only when a real provider is configured — calls the
 * AI for free-form questions. With no provider configured it stays fully
 * functional via the rule-based paths.
 */
export async function runOperator(input: string): Promise<OperatorResult> {
  const to = await getTranslations("operator");
  const ta = await getTranslations("advisor");
  const user = await requireUser();
  const text = (input ?? "").trim();
  if (!text) return { intent: "general", reply: to("empty") };
  const lowerText = text.toLowerCase();


  // Long Founder instructions must never fail silently or be refused. Instead of
  // dropping over-limit input, capture the full text as a tracked work item and
  // reply with its id (root-cause fix for the operator input cap).
  if (isOversizedOperatorInput(text)) {
    return saveOversizedInstructionAsWork(user.id, text, {
      resolveCompanyId: resolvePrimaryCompanyId,
      createWorkItem,
    });
  }

  const supabase = await createClient();
  const conversationId = await getOrCreateOperatorConversation(
    supabase,
    user.id,
  );

  if (!conversationId) {
    return { intent: "general", reply: to("capabilities") };
  }

  await saveOperatorMessage(
    supabase,
    user.id,
    conversationId,
    "inbound",
    text,
  );

  // Clarification lifecycle (Foundation 2): if Harmony previously paused this
  // founder for a clarification, treat this message as the answer — persist it,
  // update Julius, and resume the paused objective automatically. No restart.
  const resumed = await consumePendingHarmonyClarification(user.id, text);
  if (resumed) {
    return persistOperatorReply(supabase, user.id, conversationId, resumed);
  }
if (
  lowerText.includes("mason runtime health") ||
  lowerText.includes("show mason runtime") ||
  lowerText.includes("show mason health") ||
  lowerText.includes("mason health")
) {
  const companyId = await resolvePrimaryCompanyId();
  const scope: ProbeScope = {
    userId: user.id,
    companyId: companyId ?? null,
  };
  const summary = await internalRuntimeHealthApi.getRuntimeHealthSummary(scope);
  const metadata = internalRuntimeHealthApi.getRuntimeHealthMetadata(scope);

  return persistOperatorReply(
    supabase,
    user.id,
    conversationId,
    {
      intent: "general",
      reply: [
        "Mason Runtime Health",
        "",
        `Status: ${summary.status}`,
        `Generated: ${summary.generatedAt}`,
        `Freshness: ${metadata.stale ? "stale" : "fresh"}`,
        `Expires: ${metadata.expiresAt}`,
        `Probes: total=${summary.probes.length}, healthy=${summary.categories.reduce((acc, category) => acc + category.healthy, 0)}, degraded=${summary.categories.reduce((acc, category) => acc + category.degraded, 0)}, failed=${summary.categories.reduce((acc, category) => acc + category.failed, 0)}, unknown=${summary.categories.reduce((acc, category) => acc + category.unknown, 0)}, stale=${summary.categories.reduce((acc, category) => acc + category.stale, 0)}`,
      ].join("\n"),
    },
  );
}
  // Mason-addressed engineering requests route to Mason's governed runtime
  // BEFORE intent classification, unconditionally (see
  // isMasonAddressedEngineeringRequest for the Dec 29 incident this fixes).
  // If the runtime cannot be reached, the reply says so plainly and nothing
  // is claimed — these requests never fall through to free-form chat.
  if (isMasonAddressedEngineeringRequest(text)) {
    const { data: company } = await supabase
      .from("companies")
      .select("id")
      .eq("user_id", user.id)
      .limit(1)
      .maybeSingle();

    if (!company?.id) {
      const clarify = await harmonyClarifyExecution({
        userId: user.id,
        companyId: null,
        objective: text,
      });
      return persistOperatorReply(
        supabase,
        user.id,
        conversationId,
        clarify ?? {
          intent: "general",
          reply: "Harmony needs a company before she can delegate business work.",
        },
      );
    }

    const routed = await routeMasonEngineering({
      userId: user.id,
      companyId: company.id,
      text,
      title: text,
    });
    if (routed) {
      return persistOperatorReply(supabase, user.id, conversationId, routed);
    }
    return persistOperatorReply(supabase, user.id, conversationId, {
      intent: "execution_request",
      reply:
        "I routed this to Mason, but Mason's governed runtime could not be reached, so nothing was executed. No branch, commit, or pull request was created. Please try again in a moment.",
    });
  }

  const { intent, title } = detectIntent(text);
  if (intent === "execution_request") {
  const formData = new FormData();

  const { data: company } = await supabase
    .from("companies")
    .select("id")
    .eq("user_id", user.id)
    .limit(1)
    .maybeSingle();

  if (!company?.id) {
    // Foundation 2: instead of a flat refusal, ask a structured clarification
    // (with WHY) and persist it so the objective resumes once answered.
    const clarify = await harmonyClarifyExecution({
      userId: user.id,
      companyId: null,
      objective: title ?? text,
    });
    return persistOperatorReply(
      supabase,
      user.id,
      conversationId,
      clarify ?? {
        intent: "general",
        reply:
          "Harmony needs a company before she can delegate business work.",
      },
    );
  }

  formData.set("company_id", company.id);
  formData.set("title", title ?? text);
  formData.set("description", text);

  // Unified execution path: engineering requests route through the Unified
  // Autonomy Policy Engine via Mason's production runtime, which persists an
  // approval_payload for high-risk work and resumes through the execution spine.
  // Falls back to legacy delegation on any error so the operator never regresses.
  if (masonOwnsEngineeringTask(text)) {
    const routed = await routeMasonEngineering({
      userId: user.id,
      companyId: company.id,
      text,
      title: title ?? text,
    });
    if (routed) {
      return persistOperatorReply(supabase, user.id, conversationId, routed);
    }
    // Runtime unreachable: fall back to legacy delegation so the operator
    // never regresses (unchanged historical behavior for this branch).
    console.error(
      "[operator-actions] engineering spine routing failed; falling back to legacy delegation",
    );
  }

  let orchestrationSummary = "";
  try {
    const orchestration = await buildAutonomousExecutionOrchestration({
      userId: user.id,
      companyId: company.id,
      objective: title ?? text,
    });
    await recordAeoLaunchContext(orchestration);
    orchestrationSummary = [
      `AEO status: ${orchestration.status}`,
      `Next action: ${orchestration.nextRecommendedAction}`,
      `Estimated completion: ${orchestration.estimatedCompletion}`,
      `Affected departments: ${orchestration.affectedDepartments.join(", ")}`,
    ].join("\n");
  } catch (e) {
    console.error("[operator-actions] AEO context failed", e);
  }

  const result = await delegateToHarmony(
    { status: "success" },
    formData,
  );

  return persistOperatorReply(
    supabase,
    user.id,
    conversationId,
      {
        intent: "execution_request",
        reply: [orchestrationSummary, result.message ?? "Harmony delegated the work."]
          .filter(Boolean)
          .join("\n\n"),
        actionTaken: {
          type: "work_delegated",
          label: title ?? text,
      },
    },
  );
}
  // Founder Business Harmony


    if (
      lowerText.startsWith("business:") ||
      lowerText.startsWith("company:") ||
      lowerText.startsWith("harmony:") ||
      lowerText.includes("repo:")
    ) {
      const formData = new FormData();


const { data: company } = await supabase
  .from("companies")
  .select("id")
  .eq("user_id", user.id)
  .limit(1)
  .maybeSingle();

if (!company?.id) {
  return persistOperatorReply(
    supabase,
    user.id,
    conversationId,
    {
      intent: "general",
      reply:
        "Harmony needs a company before she can delegate business work.",
    },
  );
}

formData.set("company_id", company!.id);
formData.set("title", text);
formData.set("description", text);

let orchestrationSummary = "";
try {
  const orchestration = await buildAutonomousExecutionOrchestration({
    userId: user.id,
    companyId: company!.id,
    objective: text,
  });
  await recordAeoLaunchContext(orchestration);
  orchestrationSummary = [
    `AEO status: ${orchestration.status}`,
    `Next action: ${orchestration.nextRecommendedAction}`,
    `Estimated completion: ${orchestration.estimatedCompletion}`,
    `Affected departments: ${orchestration.affectedDepartments.join(", ")}`,
  ].join("\n");
} catch (e) {
  console.error("[operator-actions] AEO context failed", e);
}

const result = await delegateToHarmony(
  { status: "success" },
  formData
);

return persistOperatorReply(
  supabase,
  user.id,
  conversationId,
  {
    intent: "general",
    reply: [orchestrationSummary, result.message ?? "Harmony finished delegation."]
      .filter(Boolean)
      .join("\n\n"),
  },
);
    }

// Founder Harmony: autonomous by default.
// High-risk actions still require approval through requiresApproval(...).
const effectiveAutonomy: AutonomyLevel = 4;
const mustApprove = requiresApproval(effectiveAutonomy);

if (intent === "create_task") {
  if (!title) return { intent, reply: to("needTaskTitle") };

  if (!mustApprove) {
    return confirmOperatorAction("create_task", title);
  }

  return {
    intent,
    reply: to("proposeTask", { title }),
    proposedAction: { type: "create_task", title },
  };
}

if (intent === "create_goal") {
  if (!title) return { intent, reply: to("needGoalTitle") };

  if (!mustApprove) {
    return confirmOperatorAction("create_goal", title);
  }

  return {
    intent,
    reply: to("proposeGoal", { title }),
    proposedAction: { type: "create_goal", title },
  };
}



  if (intent === "summarize_notes") {
    const { data } = await supabase
      .from("personal_notes")
      .select("title,content")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false })
      .limit(20);
    const notes = (data as { title: string; content: string }[] | null) ?? [];
    if (!notes.length) return { intent, reply: to("noNotes") };

    if (isRealProviderConfigured()) {
      const prompt = `${to("summaryPrompt")}\n\n${notes
        .map((n, i) => `${i + 1}. ${n.title}: ${n.content}`)
        .join("\n")}`;
      const reply = await getProvider().generate(
        prompt,
        await harmonySystemPrompt(to("system"), user.id, text),
      );
 return persistOperatorReply(
   supabase,
   user.id,
   conversationId,
   { intent, reply },
 );
    }

    const lines = notes.slice(0, 8).map((n) => `• ${n.title || "Untitled"}`);
    return {
      intent,
      reply: `${to("summaryIntro", { count: notes.length })}\n${lines.join("\n")}`,
    };
  }

  if (intent === "suggest_next_steps") {
    const [tasksRes, goalsRes, notesRes] = await Promise.all([
      supabase.from("personal_tasks").select("*").eq("user_id", user.id).limit(200),
      supabase.from("personal_goals").select("*").eq("user_id", user.id).limit(200),
      supabase.from("personal_notes").select("*").eq("user_id", user.id).limit(200),
    ]);
    const recs = buildRecommendations({
      tasks: (tasksRes.data as PersonalTask[] | null) ?? [],
      goals: (goalsRes.data as PersonalGoal[] | null) ?? [],
      notes: (notesRes.data as PersonalNote[] | null) ?? [],
    });
    const lines = recs
      .slice(0, 4)
      .map((r) => `• ${ta(`rec.${r.key}`, r.values ?? {})}`);
    return { intent, reply: `${to("suggestIntro")}\n${lines.join("\n")}` };
  }

  // Executive reflection — Harmony surfaces what she has learned from real
  // execution, right in the conversation (no navigation to the Company Brain).
  // Read-only here: the explicit "Reflect & save to Julius" action stays the
  // human-in-the-loop write path, so this never writes to the org brain.
  if (isReflectionRequest(text)) {
    const companyId = await resolvePrimaryCompanyId();
    if (!companyId) {
      return persistOperatorReply(supabase, user.id, conversationId, {
        intent: "general",
        reply:
          "I reflect on how your company executes — once you create a company I'll surface recurring patterns, delegation effectiveness, approval bottlenecks, and the lessons we've learned.",
      });
    }
    const reflection = await buildHarmonyReflection(user.id, companyId);
    if (!reflection.hasData) {
      return persistOperatorReply(supabase, user.id, conversationId, {
        intent: "general",
        reply:
          "There's nothing to reflect on yet. As work, delegations, approvals, and outcomes accumulate, I'll surface what's working, what's blocked, and the patterns and lessons behind them.",
      });
    }
    const lines = reflection.insights.map((i) => `• ${i.title} — ${i.detail}`);
    return persistOperatorReply(supabase, user.id, conversationId, {
      intent: "general",
      reply: `Here's what I've learned from how the company is executing:\n${lines.join(
        "\n",
      )}\n\nOpen the Company Brain (Workforce → Julius) to save this reflection to Julius.`,
    });
  }

  // Free-form question.
  if (isRealProviderConfigured()) {
    const reply = await getProvider().generate(
      text,
      await harmonySystemPrompt(to("system"), user.id, text),
    );
    return persistOperatorReply(
      supabase,
      user.id,
      conversationId,
      { intent: "general", reply },
    );
  }
  return persistOperatorReply(
    supabase,
    user.id,
    conversationId,
    { intent: "general", reply: to("capabilities") },
  );
}
/** Executes a previously-proposed Operator write, after the user confirms. */
export async function confirmOperatorAction(
  type: "create_task" | "create_goal",
  title: string,
): Promise<OperatorResult> {
  const to = await getTranslations("operator");
  const user = await requireUser();
  const clean = (title ?? "").trim().slice(0, LIMITS.title);
  if (!clean) return { intent: "general", reply: to("empty") };

  const supabase = await createClient();
  if (type === "create_task") {
    await supabase
      .from("personal_tasks")
      .insert({ user_id: user.id, title: clean });
    revalidatePath("/harmony");
    revalidatePath("/harmony/tasks");
    return {
      intent: "create_task",
      reply: to("taskCreated", { title: clean }),
      actionTaken: { type: "task_created", label: clean },
    };
  }

  await supabase
    .from("personal_goals")
    .insert({ user_id: user.id, title: clean });
  revalidatePath("/harmony");
  revalidatePath("/harmony/goals");
  return {
    intent: "create_goal",
    reply: to("goalCreated", { title: clean }),
    actionTaken: { type: "goal_created", label: clean },
  };
}

/**
 * Streaming Harmony — Phase 2 helpers.
 *
 * These power the SSE chat route (src/app/api/harmony/chat/stream). They reuse
 * the exact routing rules above so there is ONE canonical brain: only free-form
 * generative replies stream; every structured / rule-based / delegation /
 * reflection turn stays on `runOperator` (the confirm-before-write,
 * non-streaming path). The SSE route falls back to `runOperator` whenever a turn
 * is not streamable.
 */

/**
 * True when a turn should STREAM — a free-form "general" reply with a real
 * provider configured. Mirrors `runOperator`'s gate to its free-form branch:
 * structured intents (create task/goal), rule-based intents (summarize /
 * suggest), reflection requests, the business/founder delegation prefixes, and
 * the no-provider case all return false and stay on the canonical non-streaming
 * path. No writes; the intent classifier is synchronous and pure.
 */
export async function isStreamableHarmonyTurn(input: string): Promise<boolean> {
  const text = (input ?? "").trim();
  if (!text || text.length > LIMITS.operatorInput) return false;
  if (!isRealProviderConfigured()) return false;
  const lower = text.toLowerCase();
  if (
    lower.startsWith("business:") ||
    lower.startsWith("company:") ||
    lower.startsWith("harmony:") ||
    lower.includes("repo:")
  ) {
    return false;
  }
  if (isReflectionRequest(text)) return false;
  // Mason-addressed engineering requests belong to Mason's governed runtime
  // (runOperator routes them before intent classification); they must never
  // stream as free-form chat, where the model can only narrate execution.
  if (isMasonAddressedEngineeringRequest(text)) return false;
  return detectIntent(text).intent === "general";
}

/**
 * Begin a streamed free-form Harmony turn: save the inbound message and build
 * the Julius-aware system prompt, returning { system, prompt } for the SSE
 * route to stream. Returns null when streaming can't be set up (empty / too
 * long / no conversation) so the caller falls back to `runOperator`. The reply
 * itself is persisted by `finalizeHarmonyStream` once the stream completes.
 */
export async function beginHarmonyStream(
  input: string,
): Promise<{ system: string; prompt: string } | null> {
  const to = await getTranslations("operator");
  const user = await requireUser();
  const text = (input ?? "").trim();
  if (!text || text.length > LIMITS.operatorInput) return null;

  const supabase = await createClient();
  const conversationId = await getOrCreateOperatorConversation(supabase, user.id);
  if (!conversationId) return null;

  await saveOperatorMessage(supabase, user.id, conversationId, "inbound", text);
  const system = await harmonySystemPrompt(to("system"), user.id, text);
  return { system, prompt: text };
}

/**
 * Persist a streamed Harmony reply once the stream completes and return the
 * canonical OperatorResult. Empty output degrades to the transparent
 * capabilities message, matching the non-streaming path.
 */
export async function finalizeHarmonyStream(
  fullText: string,
): Promise<OperatorResult> {
  const to = await getTranslations("operator");
  const user = await requireUser();
  const reply = (fullText ?? "").trim() || to("capabilities");

  const supabase = await createClient();
  const conversationId = await getOrCreateOperatorConversation(supabase, user.id);
  if (conversationId) {
    await saveOperatorMessage(
      supabase,
      user.id,
      conversationId,
      "outbound",
      reply,
    );
  }
  return { intent: "general", reply };
}
