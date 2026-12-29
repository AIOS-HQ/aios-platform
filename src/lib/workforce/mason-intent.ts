/**
 * Mason chat intent classification — three lanes:
 *
 *  - "read_only"    — status / health / explain-only turns, answered from
 *                     runtime evidence without executing anything.
 *  - "execution"    — the message asks Mason to ACT: on the codebase or the
 *                     deployment (deploy, branch, PR, commit, merge, push,
 *                     edit a file in the repo), or as a direct work order to
 *                     the engineering agent ("Ship a safe fix", "Run Mason
 *                     objective", "Implement a risky change"). Only these
 *                     enter the engineering runtime, with its founder +
 *                     approval gates.
 *  - "conversation" — everything else: questions, explanations, and plain
 *                     code-writing asks ("write a debounce function") whose
 *                     deliverable is the reply itself. Answered in chat like
 *                     every other agent's.
 *
 * Before this split existed, ANY message that wasn't read-only — including a
 * plain code question, because "write code" counted as a mutation signal —
 * was forced down the engineering path, where a non-founder company owner
 * immediately hit the founder check and got the generic error. Conversation
 * is the default; execution requires a clear act-on-the-codebase signal or
 * an imperative work order.
 */

import { masonOwnsEngineeringTask } from "@/lib/harmony/code/mason";

export type MasonChatIntent = "read_only" | "execution" | "conversation";

const READ_ONLY_SIGNALS: readonly RegExp[] = [
  /\brespond\s+only\b/,
  /\backnowledge\b/,
  /\bexplain\b/,
  /\bstatus\b/,
  /\bhealth\b/,
  /\bread[- ]?only\b/,
  /\bdiagnostic\s+only\b/,
  /\bdo\s+not\s+execute\b/,
  /\bdo\s+not\s+use\s+tools\b/,
  /\bdo\s+not\s+deploy\b/,
];

/**
 * Hard execution signals: acting on the repository or the deployment.
 * Deliberately narrower than "mentions code" — writing or explaining code
 * in the reply is conversation, not execution.
 */
const HARD_EXECUTION_SIGNALS: readonly RegExp[] = [
  /\bdeploy(ing|ed|s)?\b[^.]*\b(production|prod|staging|vercel)\b/,
  /\bdeploy\s+to\b/,
  /\bcreate\s+(?:a\s+)?branch\b/,
  /\bopen\s+(?:a\s+)?(?:pr|pull\s+request)\b/,
  /\bcreate\s+(?:a\s+)?pull\s+request\b/,
  /\bcommit\s+(?:the\s+|these\s+|this\s+)?changes?\b/,
  /\bcommit\s+to\b/,
  /\bmerge\s+(the\s+)?(branch|pr|pull\s+request)\b/,
  /\bpush\s+(to|the)\s+(branch|repo|repository|github|main|master)\b/,
  /\b(?:edit|modify|update|delete|rename)\s+(?:the\s+)?file\b/,
  /\bapply\s+(?:the\s+)?(?:patch|changes?)\s+(?:to|in)\b/,
  /\bchange\s+the\s+codebase\b/,
  /\bmodify\s+the\s+codebase\b/,
  /\brun\s+(?:the\s+)?migration\b/,
];

/**
 * Imperative work orders to the engineering agent: a leading execution verb
 * ("Run…", "Ship…", "Implement…") or a work verb aimed at a work object
 * (change / fix / feature / objective) anywhere in the message.
 */
const WORK_ORDER_SIGNALS: readonly RegExp[] = [
  /^(run|ship|implement|execute|apply|launch|refactor|migrate)\b(?!\s+me\s+through\b)/,
  /\b(implement|ship|execute|apply)\b[^.]{0,60}\b(change|fix|feature|objective|task)\b/,
];

/**
 * Production asks: the deliverable is text in the reply (a function, code,
 * an example). These are conversation even when phrased imperatively —
 * unless a hard execution signal rides along ("write the file and open a
 * PR" is execution, handled by checking hard signals first).
 */
const PRODUCTION_ASK_SIGNALS: readonly RegExp[] = [
  /\bwrite\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?[\w\s]{0,40}?\b(function|code|script|query|regex|class|method|component|snippet)\b/,
  /\bcode\s+only\b/,
  /\b(show|give)\s+me\s+an?\s+example\b/,
  /\bexample\s+code\b/,
];

function anyMatch(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((p) => p.test(text));
}

export function classifyMasonMessage(message: string): MasonChatIntent {
  const text = message.toLowerCase();
  const hardExecution = anyMatch(HARD_EXECUTION_SIGNALS, text);
  if (!hardExecution && anyMatch(READ_ONLY_SIGNALS, text)) return "read_only";
  if (hardExecution) return "execution";
  if (anyMatch(PRODUCTION_ASK_SIGNALS, text)) return "conversation";
  if (anyMatch(WORK_ORDER_SIGNALS, text)) return "execution";
  return "conversation";
}

export function isMasonExecutionRequest(message: string): boolean {
  return classifyMasonMessage(message) === "execution";
}

/**
 * True when a message in a SHARED chat surface (e.g. the Harmony operator
 * console, where Mason is not the selected agent) is explicitly addressed to
 * Mason: his name opens the message ("Mason: …", "Mason, …", "@mason …",
 * "Hey Mason …") or the sender explicitly delegates to him ("ask Mason to …").
 * Mere mentions ("what did Mason do yesterday?") do not count — the name must
 * be the addressee, not the topic. The operator router combines this with the
 * engineering-signal check (masonOwnsEngineeringTask) so an explicitly
 * Mason-addressed engineering request always reaches Mason's governed
 * runtime instead of the free-form chat model.
 */
const MASON_ADDRESSEE_PATTERNS: readonly RegExp[] = [
  /^\s*@?mason\b/i,
  /^\s*(?:hey|hi|hello)\s+@?mason\b/i,
  /\bask\s+mason\s+to\b/i,
  /\bhave\s+mason\b/i,
  /\btell\s+mason\s+to\b/i,
];

export function isMasonAddressedMessage(message: string): boolean {
  const text = (message ?? "").trim();
  if (!text) return false;
  return MASON_ADDRESSEE_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * The shared governed-routing predicate for every chat surface: the
 * founder explicitly addresses Mason AND the message carries a
 * software-engineering signal Mason owns (masonOwnsEngineeringTask).
 * Such requests must ALWAYS reach Mason's governed runtime
 * (handleMasonEngineeringMessage) — never a free-form chat model,
 * regardless of which surface or which selected agent received them.
 *
 * Why the check must run before intent detection on surfaces that have
 * it: a negation guard ("do not merge", "do not deploy", …) vetoes the
 * whole message, so an execution request carrying a scoped guardrail —
 * exactly how the Dec 29, 2026 live test was phrased ("…open a pull
 * request. Do not merge the pull request.") — classifies as "general",
 * streams as free-form chat, and the chat model narrates a
 * branch/commit/PR completion that never happened. No approval payload,
 * no ledger, no GitHub writes. The runtime owns every reply for these
 * requests: plan, approval pause, execution evidence, or a blocked
 * reason.
 *
 * This is the single implementation of the addressed∧owns test: the
 * operator console and the per-agent workforce chat both import it from
 * here so the surfaces can never drift apart.
 */
export function isMasonAddressedEngineeringRequest(message: string): boolean {
  return isMasonAddressedMessage(message) && masonOwnsEngineeringTask(message);
}

export function isReadOnlyMasonConversation(message: string): boolean {
  return classifyMasonMessage(message) === "read_only";
}
