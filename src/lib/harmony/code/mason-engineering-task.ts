import "server-only";

import type { MasonLiveFileChange } from "@/lib/harmony/code/mason-live-execution";
import type { MasonExecutionIdentity } from "@/lib/harmony/code/mason-execution-identity";
import {
  classifyMasonProtectedPaths,
  protectedPathApprovalRequired,
  type MasonProtectedResource,
} from "@/lib/harmony/code/mason-protected-paths";
import {
  getGithubCheckAliasesForRequirements,
  normalizeMasonValidationRequirements,
  type MasonValidationRequirementId,
} from "@/lib/harmony/code/mason-validation-policy";

export type MasonEngineeringRisk = "low" | "medium" | "high" | "critical";
export type MasonRequesterAuthorization = {
  role: "founder" | "admin" | "system";
  verified: boolean;
  source: "server_session" | "approved_payload" | "trusted_runtime";
};
export type MasonRequestedOutcome =
  | "plan_only"
  | "create_issue"
  | "create_branch"
  | "commit_changes"
  | "open_pull_request";

export interface MasonEngineeringTaskContract {
  version: "mason.engineering-task.v1";
  objective: string;
  repository: string;
  repositoryEvidenceReferences: string[];
  requestedOutcome: MasonRequestedOutcome;
  riskClassification: MasonEngineeringRisk;
  protectedResources: MasonProtectedResource[];
  expectedDeliverables: string[];
  validationRequirements: MasonValidationRequirementId[];
  requiredCheckAliases: string[];
  approvalRequirements: {
    required: boolean;
    level: "founder" | null;
    reasons: string[];
  };
  executionIdentity: MasonExecutionIdentity;
  runtimeRequest: {
    baseBranch: string | null;
    branchName: string;
    fileChanges: MasonLiveFileChange[];
    openPullRequest: boolean;
    issueTitle: string | null;
    issueBody: string | null;
    issueLabels: string[];
  };
}

function riskFor(input: {
  protectedResources: readonly MasonProtectedResource[];
  requestedOutcome: MasonRequestedOutcome;
  fileChanges: readonly MasonLiveFileChange[];
}): MasonEngineeringRisk {
  if (input.protectedResources.some((resource) => ["payments", "migrations", "github_workflows", "environment_handling"].includes(resource.kind))) return "critical";
  if (input.protectedResources.length > 0) return "high";
  if (input.fileChanges.length > 0 || input.requestedOutcome === "open_pull_request") return "medium";
  return "low";
}

function deliverablesFor(input: {
  requestedOutcome: MasonRequestedOutcome;
  branchName: string;
  fileChanges: readonly MasonLiveFileChange[];
}): string[] {
  switch (input.requestedOutcome) {
    case "create_issue": return ["One scoped GitHub issue with repository evidence."];
    case "create_branch": return [`Branch ${input.branchName} at the verified base.`];
    case "commit_changes": return input.fileChanges.map((change) => `Committed update to ${change.path}.`);
    case "open_pull_request": return [
      ...input.fileChanges.map((change) => `Committed update to ${change.path}.`),
      "One Draft pull request with validation requirements and Founder approval boundary.",
    ];
    default: return ["Grounded engineering plan; no repository mutation."];
  }
}

export function createMasonEngineeringTaskContract(input: {
  objective: string;
  repository: string;
  executionIdentity: MasonExecutionIdentity;
  requestedOutcome?: MasonRequestedOutcome;
  repositoryEvidenceReferences?: readonly string[];
  baseBranch?: string | null;
  branchName?: string | null;
  fileChanges?: readonly MasonLiveFileChange[];
  validationRequirements?: readonly string[];
  issueTitle?: string | null;
  issueBody?: string | null;
  issueLabels?: readonly string[];
}): MasonEngineeringTaskContract {
  const objective = input.objective.trim();
  const repository = input.repository.trim();
  if (!objective) throw new Error("mason_task_objective_required");
  if (!repository) throw new Error("mason_task_repository_required");

  const requestedOutcome = input.requestedOutcome ?? "plan_only";
  const fileChanges = [...(input.fileChanges ?? [])].map((change) => ({ ...change, path: change.path.trim() })).filter((change) => change.path && change.content.length > 0);
  const protectedResources = classifyMasonProtectedPaths([
    ...fileChanges.map((change) => change.path),
    ...(input.repositoryEvidenceReferences ?? []),
  ]);
  const branchName = input.branchName?.trim() || `mason/${input.executionIdentity.correlationId.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(-36) || "engineering-task"}`;
  const riskClassification = riskFor({ protectedResources, requestedOutcome, fileChanges });
  const approvalReasons = [
    // Round 18 (the autonomy raise): under the standing autonomy level,
    // ordinary repository mutation no longer requires a per-action
    // Founder approval — it executes and lands at the merge gate. What
    // still requires approval, absolutely and regardless of level, is
    // work that touches protected resources (design §1.2): the parts of
    // the system that govern Mason and the money.
    ...(protectedResources.length > 0
      ? ["Repository mutation touches protected resources and requires Founder approval."]
      : []),
    ...protectedResources.map((resource) => `${resource.kind}:${resource.path}`),
  ];

  return Object.freeze({
    version: "mason.engineering-task.v1",
    objective,
    repository,
    repositoryEvidenceReferences: [...new Set(input.repositoryEvidenceReferences ?? [])].sort(),
    requestedOutcome,
    riskClassification,
    protectedResources,
    expectedDeliverables: deliverablesFor({ requestedOutcome, branchName, fileChanges }),
    validationRequirements: normalizeMasonValidationRequirements(input.validationRequirements),
    requiredCheckAliases: getGithubCheckAliasesForRequirements(
      normalizeMasonValidationRequirements(input.validationRequirements),
    ),
    approvalRequirements: {
      // Round 18: approval is required exactly when the work touches
      // protected resources — the protected-path override the autonomy
      // raise keeps absolute. (Before the raise, every non-plan outcome
      // required approval; plan_only never mutates and still never does.)
      required: protectedPathApprovalRequired(protectedResources),
      level: protectedResources.length > 0 ? ("founder" as const) : null,
      reasons: approvalReasons,
    },
    executionIdentity: input.executionIdentity,
    runtimeRequest: {
      // No base specified means NO base: the GitHub client's own
      // getDefaultBranch() lookup supplies the repository's real default
      // at execution time. A hardcoded literal here ("main") silently
      // manufactured the wrong base for any repo whose default differs.
      baseBranch: input.baseBranch?.trim() || null,
      branchName,
      fileChanges,
      openPullRequest: requestedOutcome === "open_pull_request",
      issueTitle: input.issueTitle?.trim() || null,
      issueBody: input.issueBody?.trim() || null,
      issueLabels: [...new Set(input.issueLabels ?? [])],
    },
  });
}

export function assertMasonTaskExecutable(task: MasonEngineeringTaskContract): void {
  if (task.requestedOutcome === "plan_only") {
    throw new Error("mason_task_has_no_execution_request");
  }
  if (
    (task.requestedOutcome === "commit_changes" || task.requestedOutcome === "open_pull_request") &&
    task.runtimeRequest.fileChanges.length === 0
  ) {
    throw new Error("mason_task_file_changes_required");
  }
}
