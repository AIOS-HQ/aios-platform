/**
 * Mason structural branch wall (Divergence Round, 2026-12-31 — audit D-1).
 *
 * Design §1.2 / CAP §8: Mason may mutate a repository ONLY on his own
 * working branches (`mason/*`); direct edits to the base/default branch or
 * any other shared branch are barred. Until this round the bar was
 * conventional: the `mason/` prefix was applied where the LLM authors
 * changes, but the engineering handler accepted any caller-supplied
 * `branchName` (only `.trim()`), so a caller passing `branchName: "main"`
 * plus approval would have committed straight to main through the ordinary
 * path.
 *
 * This module is the structural check. It is enforced at every layer of
 * Mason's own GitHub-write path — the runtime executor before any adapter
 * runs, the production connector adapters before the connector call, and
 * the closed loop's self-repair commit adapter — so no Mason caller can
 * bypass it by choosing a different entry route. A refusal is a stable,
 * greppable error string; the executor records it in the execution ledger
 * (mason_execution_events) as the blocked operation's summary, and the
 * connector runtime records its own audit row for adapter-level refusals
 * that surface as connector failures.
 */

export const MASON_WORKING_BRANCH_PREFIX = "mason/";

/** True only for a non-empty branch name inside Mason's working namespace. */
export function isMasonWorkingBranch(branch: unknown): branch is string {
  if (typeof branch !== "string") return false;
  const name = branch.trim();
  return name.startsWith(MASON_WORKING_BRANCH_PREFIX) && name.length > MASON_WORKING_BRANCH_PREFIX.length;
}

/** The stable refusal reason for a branch the wall rejects. */
export function masonBranchWallRefusal(branch: unknown): string {
  const name = typeof branch === "string" && branch.trim() ? branch.trim() : "(missing)";
  return `mason_branch_wall_refused: branch "${name}" is not a Mason working branch (mason/*); commits to shared or protected branches are structurally refused`;
}

/** Throw the wall refusal unless `branch` is a Mason working branch. */
export function assertMasonWorkingBranch(branch: unknown): void {
  if (!isMasonWorkingBranch(branch)) {
    throw new Error(masonBranchWallRefusal(branch));
  }
}
