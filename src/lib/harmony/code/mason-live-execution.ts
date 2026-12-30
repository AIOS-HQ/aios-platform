import {
  MASON_REQUIRED_VALIDATION_COMMANDS,
  canMasonMerge,
  canMasonOpenPullRequest,
  createMasonExecutionBridge,
  type MasonExecutionBridge,
  type MasonRequesterRole,
  type MasonValidationCommand,
} from "@/lib/harmony/code/mason-execution-bridge";
import type { MasonNativeRuntimePlan } from "@/lib/harmony/code/mason";
import {
  classifyMasonOperation,
  resolveMasonOperationApproval,
} from "@/lib/harmony/autonomy/mason-policy";
import {
  normalizeMasonRuntimeState,
  toMasonBridgeStatus,
} from "@/lib/harmony/code/mason-runtime-state";
import type { MasonEngineeringTaskContract, MasonRequestedOutcome } from "@/lib/harmony/code/mason-engineering-task";
import type { MasonExecutionIdentity } from "@/lib/harmony/code/mason-execution-identity";

export interface MasonLiveFileChange {
  path: string;
  content: string;
  message?: string | null;
}

export type MasonLiveConnectorOperationKind =
  | "github_create_branch"
  | "github_commit_file"
  | "validation_request"
  | "github_open_pull_request"
  | "github_create_issue"
  | "vercel_check_preview"
  | "harmony_report_outcome"
  | "activity_record"
  | "review_queue_update"
  | "julius_memory_update"
  | "company_skill_update";

export interface MasonLiveConnectorOperation {
  kind: MasonLiveConnectorOperationKind;
  connectorId: "github" | "vercel" | "harmony";
  capabilityId: string;
  params: Record<string, unknown>;
  approved: boolean;
  summary: string;
}

export interface MasonLiveExecutionPlanInput {
  objective: string;
  repository: string;
  founderApproved: boolean;
  requesterRole: MasonRequesterRole;
  requestedOutcome: MasonRequestedOutcome;
  executionIdentity?: MasonExecutionIdentity;
  runtimePlan?: MasonNativeRuntimePlan;
  taskContract?: MasonEngineeringTaskContract;
  baseBranch?: string | null;
  branchName?: string | null;
  fileChanges?: MasonLiveFileChange[];
  openPullRequest?: boolean;
  issueTitle?: string | null;
  issueBody?: string | null;
  issueLabels?: string[] | null;
  pullRequestUrl?: string | null;
  vercelPreviewUrl?: string | null;
}

export interface MasonLiveExecutionPlan {
  bridge: MasonExecutionBridge;
  status: "ready" | "approval_required" | "blocked";
  operations: MasonLiveConnectorOperation[];
  validationCommands: MasonValidationCommand[];
  validationRequest: string;
  prBody: string;
  reportingTargets: ["Activity", "Review Queue", "Outcomes", "Julius", "Company Skills"];
  outcomeSummary: string;
  blockedReason: string | null;
}

function liveStatusFromCanonical(
  state: "blocked" | "awaiting_founder_approval" | "ready",
): MasonLiveExecutionPlan["status"] {
  const bridgeStatus = toMasonBridgeStatus(normalizeMasonRuntimeState(state));
  if (bridgeStatus === "ready") return "ready";
  if (bridgeStatus === "paused_for_founder_approval") return "approval_required";
  return "blocked";
}

function cleanFileChanges(fileChanges?: MasonLiveFileChange[]): MasonLiveFileChange[] {
  return (fileChanges ?? []).filter((change) => change.path.trim() && change.content.length > 0);
}

function wantsDirectIssue(input: MasonLiveExecutionPlanInput, fileChanges: MasonLiveFileChange[]): boolean {
  return fileChanges.length === 0 && input.requestedOutcome === "create_issue";
}

function wantsBranchOnly(input: MasonLiveExecutionPlanInput, fileChanges: MasonLiveFileChange[]): boolean {
  return (
    input.openPullRequest === false &&
    fileChanges.length === 0 &&
    input.requestedOutcome === "create_branch"
  );
}

function shouldOpenPullRequest(input: MasonLiveExecutionPlanInput): boolean {
  return input.openPullRequest === true;
}

function inferIssueTitle(input: MasonLiveExecutionPlanInput): string {
  const explicit = input.issueTitle?.trim();
  if (explicit) return explicit;
  return input.objective.slice(0, 160);
}

function inferIssueBody(input: MasonLiveExecutionPlanInput): string {
  const explicit = input.issueBody?.trim();
  if (explicit) return explicit;
  return [
    "Created by Mason via Harmony autonomous execution.",
    "",
    `Original request: ${input.objective}`,
  ].join("\n");
}

function prBody(input: {
  bridge: MasonExecutionBridge;
  fileChanges: MasonLiveFileChange[];
  validationCommands: MasonValidationCommand[];
}): string {
  return [
    "## Summary",
    input.bridge.pullRequest.summary,
    "",
    "## Files changed",
    input.fileChanges.length
      ? input.fileChanges.map((change) => `- ${change.path}`).join("\n")
      : "- No file mutations were supplied to Mason for this execution.",
    "",
    "## Validation requested",
    input.validationCommands.map((command) => `- ${command}`).join("\n"),
    "",
    "## Risks and gates",
    input.bridge.pullRequest.risks.map((risk) => `- ${risk}`).join("\n"),
    "- Mason cannot merge this PR; Founder approval is still required.",
  ].join("\n");
}

function validationRequest(commands: MasonValidationCommand[]): string {
  return `Run or verify: ${commands.join(", ")}.`;
}

function outcomeSummary(input: {
  bridge: MasonExecutionBridge;
  status: MasonLiveExecutionPlan["status"];
  pullRequestUrl?: string | null;
  vercelPreviewUrl?: string | null;
  issueTitle?: string | null;
  branchOnly?: boolean;
  commitOnly?: boolean;
}): string {
  return [
    `Mason live execution status: ${input.status}.`,
    `Repository: ${input.bridge.scopedPlan.repository}.`,
    `Branch: ${input.bridge.scopedPlan.branchName}.`,
    input.branchOnly
      ? "Branch-only execution: no pull request requested."
      : input.commitOnly
        ? "Commit-only execution: no pull request requested."
        : input.issueTitle
          ? `Issue: ${input.issueTitle}.`
          : `PR: ${input.pullRequestUrl ?? "not opened yet"}.`,
    `Preview: ${input.vercelPreviewUrl ?? "not inspected yet"}.`,
  ].join(" ");
}

function reportingOperations(input: {
  bridge: MasonExecutionBridge;
  summary: string;
  executionIdentity?: MasonExecutionIdentity;
}): MasonLiveConnectorOperation[] {
  const params = {
    repository: input.bridge.scopedPlan.repository,
    branch: input.bridge.scopedPlan.branchName,
    objective: input.bridge.scopedPlan.objective,
    summary: input.summary,
    targets: input.bridge.reporting.targets,
    executionId: input.executionIdentity?.executionId ?? null,
    correlationId: input.executionIdentity?.correlationId ?? null,
  };

  return [
    {
      kind: "harmony_report_outcome",
      connectorId: "harmony",
      capabilityId: "report_mason_execution_outcome",
      approved: true,
      params,
      summary: "Report Mason execution status through Harmony.",
    },
    {
      kind: "activity_record",
      connectorId: "harmony",
      capabilityId: "emit_activity",
      approved: true,
      params,
      summary: "Record Mason execution activity.",
    },
  ];
}

/**
 * Route every emitted operation through the Unified Autonomy Policy Engine:
 * drop actions Mason may never perform (e.g., repository deletion) and let the
 * engine — not local flags — decide each operation's final approval state.
 * Governed routine writes inherit the Founder-approved execution scope;
 * approval- or destructive-class actions are never auto-approved by scope.
 */
function governMasonOperations(
  operations: MasonLiveConnectorOperation[],
): MasonLiveConnectorOperation[] {
  return operations
    .filter(
      (operation) =>
        classifyMasonOperation(operation.kind, operation.capabilityId).allowedForMason,
    )
    .map((operation) => ({
      ...operation,
      approved: resolveMasonOperationApproval(
        operation.kind,
        operation.capabilityId,
        operation.approved,
        true,
      ),
    }));
}

export function createMasonLiveExecutionPlan(input: MasonLiveExecutionPlanInput): MasonLiveExecutionPlan {
  const fileChanges = cleanFileChanges(input.fileChanges);
  const bridge = createMasonExecutionBridge({
    objective: input.objective,
    repository: input.repository,
    requesterRole: input.requesterRole,
    founderApproved: input.founderApproved,
    baseBranch: input.baseBranch,
    branchName: input.branchName,
    changedFiles: fileChanges.map((change) => change.path),
    runtimePlan: input.runtimePlan,
    taskContract: input.taskContract,
  });
  const validationCommands = MASON_REQUIRED_VALIDATION_COMMANDS;
  const body = prBody({ bridge, fileChanges, validationCommands });
  const reportingTargets = bridge.reporting.targets;

  if (!bridge.access.allowed || !bridge.scopedPlan.engineeringPromptRoutesToMason) {
    const status = liveStatusFromCanonical("blocked");
    return {
      bridge,
      status,
      operations: [],
      validationCommands,
      validationRequest: validationRequest(validationCommands),
      prBody: body,
      reportingTargets,
      outcomeSummary: outcomeSummary({ bridge, status, pullRequestUrl: input.pullRequestUrl, vercelPreviewUrl: input.vercelPreviewUrl }),
      blockedReason: "Mason live execution is blocked because access or engineering routing failed.",
    };
  }

  if (!bridge.mutation.allowed || !canMasonOpenPullRequest(bridge)) {
    const status = liveStatusFromCanonical("awaiting_founder_approval");
    return {
      bridge,
      status,
      operations: [],
      validationCommands,
      validationRequest: validationRequest(validationCommands),
      prBody: body,
      reportingTargets,
      outcomeSummary: outcomeSummary({ bridge, status, pullRequestUrl: input.pullRequestUrl, vercelPreviewUrl: input.vercelPreviewUrl }),
      blockedReason: "Founder approval is required before Mason can create a branch, mutate files, open a PR, or create a GitHub issue.",
    };
  }

  if (canMasonMerge(bridge)) {
    const status = "blocked" as const;
    return {
      bridge,
      status,
      operations: [],
      validationCommands,
      validationRequest: validationRequest(validationCommands),
      prBody: body,
      reportingTargets,
      outcomeSummary: outcomeSummary({ bridge, status, pullRequestUrl: input.pullRequestUrl, vercelPreviewUrl: input.vercelPreviewUrl }),
      blockedReason: "Mason live execution cannot proceed with merge authority enabled.",
    };
  }

  const status = liveStatusFromCanonical("ready");
  const issueTitle = inferIssueTitle(input);
  const issueBody = inferIssueBody(input);
  const openPr = shouldOpenPullRequest(input);

  if (input.requestedOutcome === "plan_only") {
    const summary = outcomeSummary({
      bridge,
      status,
      vercelPreviewUrl: input.vercelPreviewUrl,
    });
    return {
      bridge,
      status,
      operations: governMasonOperations(reportingOperations({ bridge, summary, executionIdentity: input.executionIdentity })),
      validationCommands,
      validationRequest: validationRequest(validationCommands),
      prBody: body,
      reportingTargets,
      outcomeSummary: summary,
      blockedReason: null,
    };
  }

  if (wantsDirectIssue(input, fileChanges)) {
    const summary = outcomeSummary({
      bridge,
      status,
      issueTitle,
      vercelPreviewUrl: input.vercelPreviewUrl,
    });
    const operations: MasonLiveConnectorOperation[] = [
      {
        kind: "github_create_issue",
        connectorId: "github",
        capabilityId: "create_issue",
        approved: true,
        params: {
          repo: bridge.scopedPlan.repository,
          title: issueTitle,
          body: issueBody,
          labels: input.issueLabels ?? [],
        },
        summary: `Create GitHub issue: ${issueTitle}.`,
      },
      ...reportingOperations({ bridge, summary, executionIdentity: input.executionIdentity }),
    ];

    return {
      bridge,
      status,
      operations: governMasonOperations(operations),
      validationCommands,
      validationRequest: validationRequest(validationCommands),
      prBody: body,
      reportingTargets,
      outcomeSummary: summary,
      blockedReason: null,
    };
  }

  if (wantsBranchOnly(input, fileChanges)) {
    const summary = outcomeSummary({
      bridge,
      status,
      branchOnly: true,
      vercelPreviewUrl: input.vercelPreviewUrl,
    });
    const operations: MasonLiveConnectorOperation[] = [
      {
        kind: "github_create_branch",
        connectorId: "github",
        capabilityId: "create_branch",
        approved: true,
        params: {
          repo: bridge.scopedPlan.repository,
          branch: bridge.scopedPlan.branchName,
          base: bridge.scopedPlan.baseBranch ?? undefined,
        },
        summary: `Create branch ${bridge.scopedPlan.branchName} from ${bridge.scopedPlan.baseBranch ?? "the repository default branch"}.`,
      },
      ...reportingOperations({ bridge, summary, executionIdentity: input.executionIdentity }),
    ];

    return {
      bridge,
      status,
      operations: governMasonOperations(operations),
      validationCommands,
      validationRequest: validationRequest(validationCommands),
      prBody: body,
      reportingTargets,
      outcomeSummary: summary,
      blockedReason: null,
    };
  }

  const summary = outcomeSummary({
    bridge,
    status,
    pullRequestUrl: input.pullRequestUrl,
    vercelPreviewUrl: input.vercelPreviewUrl,
    commitOnly: fileChanges.length > 0 && !openPr,
  });
  const operations: MasonLiveConnectorOperation[] = [
    {
      kind: "github_create_branch",
      connectorId: "github",
      capabilityId: "create_branch",
      approved: true,
      params: {
        repo: bridge.scopedPlan.repository,
        branch: bridge.scopedPlan.branchName,
        base: bridge.scopedPlan.baseBranch ?? undefined,
      },
      summary: `Create scoped execution branch ${bridge.scopedPlan.branchName}.`,
    },
    ...fileChanges.map((change) => ({
      kind: "github_commit_file" as const,
      connectorId: "github" as const,
      capabilityId: "commit_file_to_branch",
      approved: true,
      params: {
        repo: bridge.scopedPlan.repository,
        branch: bridge.scopedPlan.branchName,
        path: change.path,
        content: change.content,
        message: change.message?.trim() || `Mason update ${change.path}`,
      },
      summary: `Commit ${change.path} to ${bridge.scopedPlan.branchName}.`,
    })),
    {
      kind: "validation_request",
      connectorId: "harmony",
      capabilityId: "request_validation_commands",
      approved: true,
      params: {
        repo: bridge.scopedPlan.repository,
        branch: bridge.scopedPlan.branchName,
        commands: validationCommands,
        executionId: input.executionIdentity?.executionId ?? null,
        correlationId: input.executionIdentity?.correlationId ?? null,
      },
      summary: validationRequest(validationCommands),
    },
  ];

  if (openPr) {
    operations.push({
      kind: "github_open_pull_request",
      connectorId: "github",
      capabilityId: "open_pull_request",
      approved: true,
      params: {
        repo: bridge.scopedPlan.repository,
        title: bridge.pullRequest.title,
        head: bridge.scopedPlan.branchName,
        base: bridge.scopedPlan.baseBranch ?? undefined,
        body,
      },
      summary: "Open a PR with summary, risks, validation request, and Founder approval boundary.",
    });

    operations.push({
      kind: "vercel_check_preview",
      connectorId: "vercel",
      capabilityId: "deployment_status",
      approved: false,
      params: {
        repo: bridge.scopedPlan.repository,
        branch: bridge.scopedPlan.branchName,
        objective: bridge.scopedPlan.objective,
        previewUrl: input.vercelPreviewUrl ?? null,
      },
      summary: "Request Vercel preview/build status after PR creation.",
    });
  }

  operations.push(...reportingOperations({ bridge, summary, executionIdentity: input.executionIdentity }));

  return {
    bridge,
    status,
    operations: governMasonOperations(operations),
    validationCommands,
    validationRequest: validationRequest(validationCommands),
    prBody: body,
    reportingTargets,
    outcomeSummary: summary,
    blockedReason: null,
  };
}
