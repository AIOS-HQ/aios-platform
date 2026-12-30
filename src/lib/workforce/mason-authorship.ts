import "server-only";

import { getProvider } from "@/lib/ai/provider";
import type { MasonRequestedOutcome } from "@/lib/harmony/code/mason-engineering-task";
import type { MasonLiveFileChange } from "@/lib/harmony/code/mason-live-execution";

/**
 * Mason authorship — the missing step that lets Mason actually write code.
 *
 * Historically every caller of `handleMasonEngineeringMessage` supplied
 * neither `requestedOutcome` nor `fileChanges`, so every task defaulted to
 * `plan_only` with zero file changes and Mason could never mutate a
 * repository through any product path. This module closes that gap: given
 * an engineering objective, the configured AI provider authors a concrete
 * proposal — an outcome plus complete file contents — which then flows
 * through the EXISTING governance unchanged: the engineering task contract
 * classifies risk and protected paths, and the production runtime still
 * parks every mutation behind founder approval and resumes it through the
 * execution spine (whose resumption path re-supplies the file changes
 * explicitly, so authorship never runs twice for one task).
 *
 * Authorship only proposes; it never executes, approves, or bypasses any
 * gate. It runs only when a real provider is configured — with the mock
 * provider (or no key) callers keep the previous plan-only behavior.
 */

export interface MasonAuthorshipProposal {
  requestedOutcome: MasonRequestedOutcome;
  branchName: string | null;
  baseBranch: string | null;
  fileChanges: MasonLiveFileChange[];
  issueTitle: string | null;
  issueBody: string | null;
  issueLabels: string[];
}

const MAX_FILES = 8;
const MAX_FILE_CHARS = 60_000;
const MAX_TOTAL_CHARS = 200_000;

const OUTCOMES: ReadonlySet<string> = new Set([
  "plan_only",
  "create_issue",
  "create_branch",
  "commit_changes",
  "open_pull_request",
]);

const AUTHORSHIP_SYSTEM = [
  "You are Mason, the engineering specialist of the AIOS workforce, authoring a concrete engineering proposal for a GitHub repository.",
  "Respond with a SINGLE JSON object and nothing else — no prose, no markdown fences.",
  "Schema:",
  '{',
  '  "outcome": "plan_only" | "create_issue" | "create_branch" | "commit_changes" | "open_pull_request",',
  '  "branchName": string | null,',
  '  "baseBranch": string | null,',
  '  "issueTitle": string | null,',
  '  "issueBody": string | null,',
  '  "issueLabels": string[],',
  '  "fileChanges": [{ "path": string, "content": string, "message": string | null }]',
  "}",
  "Rules:",
  "- If the objective is a question, an explanation, an investigation, or is too vague to implement safely, use outcome \"plan_only\" with empty fileChanges.",
  "- If the objective asks for a concrete code change, author the COMPLETE new content of every file that must change (full file contents, never diffs or snippets) and use \"open_pull_request\" (or \"commit_changes\" when a pull request is clearly unwanted).",
  "- Keep the change minimal and scoped to the objective: at most 8 files. Never invent files unrelated to the objective.",
  "- fileChanges entries must contain the entire final content of the file at that path.",
  "- branchName: a short kebab-case branch name starting with \"mason/\", or null to use the default.",
  "- baseBranch: the existing branch the new branch is created from and the pull request targets, ONLY when the objective explicitly names one (for example \"from beta-integration\" or \"against beta-integration\"); otherwise null. Never invent a base branch the objective does not name.",
  "- Only fill issueTitle/issueBody when outcome is \"create_issue\" or an issue is explicitly requested.",
].join("\n");

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

const BRANCH_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/**
 * Conservative validation for a branch reference that came from free text
 * (an authorship proposal or a parsed objective): a git-plausible name and
 * nothing else. Anything outside the charset, path-traversal shapes, or
 * ref-format violations is rejected so free text can never manufacture a
 * base the caller did not name. Shared with the deterministic objective
 * parser below so both channels apply the same bar.
 */
export function isValidMasonBranchReference(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 200 &&
    BRANCH_REFERENCE_PATTERN.test(value) &&
    !value.includes("..") &&
    !value.includes("//") &&
    !value.endsWith("/") &&
    !value.endsWith(".") &&
    !value.endsWith(".lock")
  );
}

const BASE_BRANCH_REFERENCE_PATTERNS: readonly RegExp[] = [
  /\bbase\s+branch\s+([A-Za-z0-9][A-Za-z0-9._/-]*)/i,
  /\bfrom\s+([A-Za-z0-9][A-Za-z0-9._/-]*)/i,
  /\bagainst\s+([A-Za-z0-9][A-Za-z0-9._/-]*)/i,
  /\binto\s+([A-Za-z0-9][A-Za-z0-9._/-]*)/i,
];

/**
 * Deterministic backstop for the base branch: extract an explicitly named
 * base from the objective's own words ("create … from beta-integration",
 * "open a pull request against beta-integration", "base branch develop").
 * Conservative by construction — the candidate must survive the same
 * branch-reference validation the authorship channel applies, sentence
 * punctuation is stripped, and two different named bases are ambiguity,
 * which resolves to null (the repository default), never to a guess. This
 * runs only when neither the caller nor authorship supplied a base; the
 * Dec 29 live run proved the need: the branch NAME was extracted from the
 * work order's sentence while its BASE was dropped, and a hardcoded
 * fallback silently replaced it.
 *
 * This helper lives here, not in mason-action.ts: that module is a
 * Next.js Server Actions module ("use server"), where every export must
 * be an async function, so a synchronous export breaks the production
 * build. This module carries no such directive.
 */
export function parseBaseBranchFromObjective(objective: string): string | null {
  const found = new Set<string>();
  for (const pattern of BASE_BRANCH_REFERENCE_PATTERNS) {
    const match = pattern.exec(objective);
    const raw = match?.[1];
    if (!raw) continue;
    const candidate = raw.replace(/[.,;:!?]+$/, "");
    if (candidate && isValidMasonBranchReference(candidate)) found.add(candidate);
  }
  return found.size === 1 ? [...found][0]! : null;
}

/**
 * Parse and validate a provider response into a proposal. Pure and total:
 * any malformed or unsafe output degrades to a plan-only proposal or null
 * (unparseable), never to a partial mutation.
 */
export function parseMasonAuthorshipResponse(text: string): MasonAuthorshipProposal | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  let outcome = typeof obj.outcome === "string" && OUTCOMES.has(obj.outcome)
    ? (obj.outcome as MasonRequestedOutcome)
    : "plan_only";

  const fileChanges: MasonLiveFileChange[] = [];
  if (Array.isArray(obj.fileChanges)) {
    let total = 0;
    for (const entry of obj.fileChanges) {
      if (fileChanges.length >= MAX_FILES) break;
      if (!entry || typeof entry !== "object") continue;
      const change = entry as Record<string, unknown>;
      const path = asString(change.path);
      const content = typeof change.content === "string" ? change.content : null;
      if (!path || !content) continue;
      if (content.length > MAX_FILE_CHARS) continue;
      total += content.length;
      if (total > MAX_TOTAL_CHARS) break;
      fileChanges.push({
        path,
        content,
        message: asString(change.message),
      });
    }
  }

  // A mutation outcome without authored changes cannot execute (the task
  // contract rejects it); degrade to a plan instead of failing the task.
  if ((outcome === "commit_changes" || outcome === "open_pull_request") && fileChanges.length === 0) {
    outcome = "plan_only";
  }
  if (outcome === "plan_only") {
    return {
      requestedOutcome: "plan_only",
      branchName: null,
      baseBranch: null,
      fileChanges: [],
      issueTitle: null,
      issueBody: null,
      issueLabels: [],
    };
  }

  const branchName = asString(obj.branchName);
  const authoredBase = asString(obj.baseBranch)?.trim() ?? null;
  return {
    requestedOutcome: outcome,
    branchName: branchName && branchName.startsWith("mason/") ? branchName : null,
    baseBranch: authoredBase && isValidMasonBranchReference(authoredBase) ? authoredBase : null,
    fileChanges,
    issueTitle: asString(obj.issueTitle),
    issueBody: asString(obj.issueBody),
    issueLabels: Array.isArray(obj.issueLabels)
      ? obj.issueLabels.filter((label): label is string => typeof label === "string" && label.trim().length > 0).slice(0, 10)
      : [],
  };
}

/**
 * Ask the configured provider to author a proposal for the objective.
 * Returns null on any provider/parse failure — the caller then proceeds
 * with the previous plan-only behavior.
 */
export async function authorMasonFileChanges(input: {
  objective: string;
  repository: string;
}): Promise<MasonAuthorshipProposal | null> {
  const prompt = [
    `Repository: ${input.repository}`,
    "",
    "Engineering objective:",
    input.objective,
  ].join("\n");
  const text = await getProvider().generate(prompt, AUTHORSHIP_SYSTEM);
  return parseMasonAuthorshipResponse(text);
}
