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
  "- Only fill issueTitle/issueBody when outcome is \"create_issue\" or an issue is explicitly requested.",
].join("\n");

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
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
      fileChanges: [],
      issueTitle: null,
      issueBody: null,
      issueLabels: [],
    };
  }

  const branchName = asString(obj.branchName);
  return {
    requestedOutcome: outcome,
    branchName: branchName && branchName.startsWith("mason/") ? branchName : null,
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
