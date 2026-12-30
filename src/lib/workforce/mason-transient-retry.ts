/**
 * Mason transient-execution-failure classification (Round 18, design §1.3).
 *
 * The closed loop may retry a failed EXECUTION operation exactly once when
 * the failure is transient — a transport/infrastructure hiccup (network
 * error, 5xx, rate limit, timeout) that says nothing about the work itself.
 * Everything else is never retried: a policy refusal, a protected-path
 * block, an approval/kill-switch state, a permission or validation error,
 * and any unrecognized failure all fail closed to "not transient". A
 * returned blocked/failed RESULT is a verdict, not an operation failure,
 * and never reaches this classifier — only thrown adapter errors do.
 *
 * Pure and dependency-free: the classification is a conservative allowlist
 * over the error's message, with an explicit refusal screen applied first
 * so a message that merely mentions a transient token inside a refusal
 * ("503 while applying policy_blocked") can never be retried.
 */

export type MasonTransientClassification =
  | { transient: true; kind: string }
  | { transient: false };

/**
 * Refusals and deterministic failures: never transient, checked first.
 * A match here vetoes any transient token later in the same message.
 */
const NON_TRANSIENT_PATTERNS: ReadonlyArray<RegExp> = [
  /policy/i,
  /protected[_\s-]?path/i,
  /approval/i,
  /kill[_\s-]?switch/i,
  /lockdown/i,
  /forbidden/i,
  /unauthori[sz]ed/i,
  /permission/i,
  /merge[_\s-]?authority/i,
  /not[_\s-]?found/i,
  /\b401\b/,
  /\b403\b/,
  /\b404\b/,
  /\b422\b/,
  /invalid/i,
  /validation/i,
];

/**
 * Transient signals, in the order they are named in the ledger record.
 * Each entry pairs the pattern with the stable kind token recorded for it.
 */
const TRANSIENT_PATTERNS: ReadonlyArray<{ kind: string; pattern: RegExp }> = [
  { kind: "rate_limit", pattern: /rate[_\s-]?limit|\b429\b|too many requests/i },
  { kind: "gateway", pattern: /bad gateway|gateway timeout/i },
  { kind: "service_unavailable", pattern: /service unavailable|temporarily unavailable/i },
  {
    kind: "server_error",
    pattern: /(?:status|http|error|code|responded|returned)[^\d]{0,16}5\d{2}\b/i,
  },
  { kind: "timeout", pattern: /timed?[_\s-]?out|timeout|deadline exceeded/i },
  {
    kind: "network",
    pattern:
      /econnreset|econnrefused|econnaborted|etimedout|enotfound|eai_again|epipe|socket|network|fetch failed|dns/i,
  },
];

export function classifyMasonTransientError(error: unknown): MasonTransientClassification {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (!message) return { transient: false };
  if (NON_TRANSIENT_PATTERNS.some((pattern) => pattern.test(message))) {
    return { transient: false };
  }
  for (const { kind, pattern } of TRANSIENT_PATTERNS) {
    if (pattern.test(message)) return { transient: true, kind };
  }
  return { transient: false };
}
