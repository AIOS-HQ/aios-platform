import {
  CONNECTORS,
  type ConnectorCapability,
  type RiskClass,
} from "@/lib/integrations/connectors";
import {
  getAgentConnectors,
  isFounderOnlyAgent,
  type AiosAgentKey,
} from "@/lib/workforce/registry";
import {
  createMasonEngineeringFoundation,
  type MasonEngineeringFoundationResult,
  type RepositoryEvidenceRecord,
} from "@/lib/harmony/code/mason-engineering";

export const MASON_AGENT_KEY = "mason" satisfies AiosAgentKey;

export type MasonTaskCategory =
  | "website"
  | "landing_page"
  | "web_app"
  | "mobile_app"
  | "desktop_app"
  | "saas_platform"
  | "api"
  | "backend_service"
  | "database"
  | "ai_system"
  | "ai_agent"
  | "aios_module"
  | "codebase"
  | "integration"
  | "automation"
  | "infrastructure"
  | "devops"
  | "ci_cd"
  | "testing"
  | "documentation"
  | "bug_fix"
  | "refactor"
  | "deployment"
  | "architecture"
  | "performance"
  | "security";

export type MasonCapabilityMode = "inspect" | "plan" | "prepare" | "execute" | "verify" | "report" | "learn";
export type MasonRuntimeRisk = "routine" | "approval" | "destructive";

export interface MasonCapability {
  id: string;
  title: string;
  mode: MasonCapabilityMode;
  description: string;
  requiresApproval: boolean;
  risk: MasonRuntimeRisk;
  connector?: "github" | "vercel";
}

export interface MasonTaskClassification {
  owner: typeof MASON_AGENT_KEY;
  categories: MasonTaskCategory[];
  shouldRouteToMason: boolean;
  requiresFounderApproval: boolean;
  reason: string;
}

export interface MasonExecutionPlan {
  owner: typeof MASON_AGENT_KEY;
  classification: MasonTaskClassification;
  safeBoundary: typeof MASON_SAFE_EXECUTION_BOUNDARY;
  engineeringFoundation: MasonEngineeringFoundationResult;
  implementationPlan: string[];
  patchPlan: string[];
  recommendedFiles: string[];
  validationSteps: string[];
  coordinationAgents: readonly ["qa", "testing", "deployment"];
  approvalCheckpoints: string[];
  prReadySummary: string;
}

export interface MasonConnectorCapability {
  connector: "github" | "vercel";
  capability: ConnectorCapability;
  allowedForMason: boolean;
  reason: string;
}

export type MasonRuntimePhase =
  | "intake"
  | "analysis"
  | "planning"
  | "implementation"
  | "validation"
  | "delivery"
  | "learning";

export interface MasonRuntimeStep {
  id: string;
  title: string;
  phase: MasonRuntimePhase;
  capabilityId: string;
  risk: MasonRuntimeRisk;
  status: "ready" | "pending_approval" | "blocked";
  summary: string;
  connector?: "github" | "vercel";
  delegatesTo?: string[];
}

export interface MasonNativeRuntimePlan {
  provider: typeof MASON_AGENT_KEY;
  objective: string;
  repository: string | null;
  classification: MasonTaskClassification;
  engineeringFoundation: MasonEngineeringFoundationResult;
  executionPlan: MasonExecutionPlan;
  steps: MasonRuntimeStep[];
  automaticSteps: MasonRuntimeStep[];
  approvalGatedSteps: MasonRuntimeStep[];
  blockedSteps: MasonRuntimeStep[];
  memoryPlan: {
    recordObjective: boolean;
    recordRepository: boolean;
    recordFilesChanged: boolean;
    recordValidation: boolean;
    recordLessons: boolean;
    evolveCompanySkills: boolean;
    improveOrganizationalIntelligence: boolean;
  };
  boundarySummary: string;
}

export const MASON_SAFE_EXECUTION_BOUNDARY = {
  branchRequired: true,
  pullRequestRequired: true,
  vercelPreviewRequired: true,
  founderApprovalRequiredForMerge: true,
  directProductionEditingAllowed: false,
  mergeWithoutFounderApprovalAllowed: false,
  destructiveOperationsAllowed: false,
  subscriberFacing: false,
  airbidAccessRequiresExplicitFounderScope: true,
} as const;

const MASON_NATIVE_CAPABILITIES: readonly MasonCapability[] = [
  {
    id: "inspect_repositories",
    title: "Inspect repositories",
    mode: "inspect",
    description: "Review repository structure, code context, issues, branches, pull requests, builds, and previews.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "classify_engineering_tasks",
    title: "Classify engineering tasks",
    mode: "plan",
    description: "Identify software, application, database, integration, testing, documentation, and infrastructure work.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "create_implementation_plans",
    title: "Create implementation plans",
    mode: "plan",
    description: "Translate founder objectives into scoped engineering plans with dependencies and safe execution order.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "generate_patch_plans",
    title: "Generate patch plans",
    mode: "prepare",
    description: "Prepare file-level change plans and PR-ready instructions before code execution begins.",
    requiresApproval: true,
    risk: "approval",
  },
  {
    id: "recommend_files_to_change",
    title: "Recommend files to change",
    mode: "prepare",
    description: "Identify likely implementation, test, documentation, configuration, and validation files.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "prepare_validation_steps",
    title: "Prepare validation steps",
    mode: "prepare",
    description: "Define typecheck, test, lint, build, preview, and regression validation before handoff.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "coordinate_code_agents",
    title: "Coordinate QA, Testing, and Deployment",
    mode: "plan",
    description: "Route quality review, automated testing, and deployment preparation to the existing Code department agents.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "create_pr_ready_summaries",
    title: "Create PR-ready execution summaries",
    mode: "prepare",
    description: "Summarize changes, validation, known risks, and founder approval gates for pull requests.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "analyze_architecture",
    title: "Analyze architecture",
    mode: "inspect",
    description: "Assess architecture, dependencies, system boundaries, technical debt, and implementation risk.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "decompose_engineering_work",
    title: "Decompose engineering work",
    mode: "plan",
    description: "Break objectives into implementation, validation, documentation, and delivery work packages.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "generate_patches",
    title: "Generate patches",
    mode: "execute",
    description: "Prepare concrete code changes on an isolated branch after Founder approval.",
    requiresApproval: true,
    risk: "approval",
  },
  {
    id: "modify_files_on_branch",
    title: "Modify files on branch",
    mode: "execute",
    description: "Change repository files only on a scoped branch with approved implementation boundaries.",
    requiresApproval: true,
    risk: "approval",
  },
  {
    id: "run_validation_commands",
    title: "Run validation commands",
    mode: "verify",
    description: "Run typecheck, tests, lint, build, and focused regression verification.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "prepare_pull_request",
    title: "Prepare pull request",
    mode: "execute",
    description: "Create a PR-ready branch, summary, validation evidence, risks, and review notes.",
    requiresApproval: true,
    risk: "approval",
  },
  {
    id: "verify_vercel_preview",
    title: "Verify Vercel preview",
    mode: "verify",
    description: "Inspect preview deployment and build status before Founder merge approval.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "produce_engineering_reports",
    title: "Produce engineering reports",
    mode: "report",
    description: "Generate implementation, architecture, technical debt, refactoring, security, and performance reports.",
    requiresApproval: false,
    risk: "routine",
  },
  {
    id: "record_engineering_memory",
    title: "Record engineering memory",
    mode: "learn",
    description: "Persist objective, repository, changed files, validation, lessons, patterns, and metrics through Julius.",
    requiresApproval: false,
    risk: "routine",
  },
] as const;

function connectorCapabilityToMason(entry: MasonConnectorCapability): MasonCapability {
  const risk = connectorRisk(entry.capability);
  const allowedRoutineRead = entry.allowedForMason && entry.capability.mode === "read";
  return {
    id: `${entry.connector}.${entry.capability.id}`,
    title: `${entry.connector.toUpperCase()} ${entry.capability.id.replaceAll("_", " ")}`,
    mode: entry.capability.mode === "read" ? "inspect" : "execute",
    description: entry.reason,
    requiresApproval: !allowedRoutineRead,
    risk: entry.allowedForMason ? risk : "destructive",
    connector: entry.connector,
  };
}

export function getMasonCapabilityRegistry(): MasonCapability[] {
  return [
    ...MASON_NATIVE_CAPABILITIES,
    ...getMasonConnectorCapabilities().map(connectorCapabilityToMason),
  ];
}

export const MASON_CAPABILITIES: readonly MasonCapability[] = getMasonCapabilityRegistry();

// Keyword matching is word-boundary based (see includesAny), so regular
// plural forms are listed explicitly next to their singulars: under the old
// substring matching "apis" matched "api" and "secrets" matched "secret";
// the plurals carry the same engineering signal and are kept as keywords in
// their own right. Accidental substrings inside unrelated words ("ios" in
// "aios", "ci" in "decide", "pr" in "production") are NOT keywords and no
// longer match.
const TASK_CATEGORY_KEYWORDS: Record<MasonTaskCategory, readonly string[]> = {
  website: ["website", "site", "sites", "homepage", "marketing page"],
  landing_page: ["landing page", "landing pages", "sales page", "sales pages"],
  web_app: ["web app", "web apps", "app", "apps", "frontend", "react", "next.js", "nextjs", "component", "components", "page", "pages"],
  mobile_app: ["mobile app", "mobile apps", "ios", "android", "react native", "expo"],
  desktop_app: ["desktop app", "desktop apps", "electron", "mac app", "mac apps", "windows app", "windows apps"],
  saas_platform: ["saas", "platform", "tenant", "tenants", "subscription", "subscriptions", "workspace", "workspaces"],
  api: ["api", "apis", "endpoint", "endpoints", "route", "routes", "server action", "server actions", "webhook", "webhooks"],
  backend_service: ["backend", "service", "services", "worker", "workers", "queue", "queues", "server", "servers"],
  database: ["database", "db", "supabase", "migration", "migrations", "table", "tables", "column", "columns", "rls", "index", "indexes"],
  ai_system: ["ai system", "ai systems", "llm", "model", "models", "prompt", "prompts", "inference", "rag"],
  ai_agent: ["ai agent", "ai agents", "agent", "agents", "workforce member", "workforce members"],
  aios_module: ["aios module", "harmony", "julius", "auditor", "workforce", "objective", "objectives"],
  codebase: ["code", "repo", "repos", "repository", "repositories", "github", "branch", "branches", "pull request", "pull requests", "pr", "typescript"],
  integration: ["integration", "integrations", "connector", "connectors", "oauth", "provider", "providers"],
  automation: ["automation", "script", "scripts", "job", "jobs", "cron", "workflow", "workflows"],
  infrastructure: ["infrastructure", "config", "configs", "environment", "environments", "vercel", "deployment", "deployments", "ci", "build", "builds"],
  devops: ["devops", "release", "releases", "pipeline", "pipelines", "ops"],
  ci_cd: ["ci/cd", "ci", "cd", "github actions", "workflow", "workflows"],
  testing: ["test", "tests", "testing", "qa", "vitest", "eslint", "typecheck", "regression"],
  documentation: ["documentation", "docs", "readme", "runbook", "runbooks"],
  bug_fix: ["bug", "bugs", "fix", "error", "errors", "failure", "failures", "broken", "regression"],
  refactor: ["refactor", "cleanup", "technical debt", "simplify"],
  deployment: ["deploy", "deployment", "deployments", "release", "releases", "preview", "production readiness"],
  architecture: ["architecture", "system design", "technical design"],
  performance: ["performance", "latency", "slow", "optimize", "speed"],
  security: ["security", "csp", "token", "tokens", "secret", "secrets", "auth", "authorization", "permission", "permissions"],
};

const APPROVAL_KEYWORDS = [
  "code",
  "commit",
  "merge",
  "production",
  "deploy",
  "deployment",
  "deployments",
  "database",
  "migration",
  "migrations",
  "secret",
  "secrets",
  "token",
  "tokens",
  "security",
  "delete",
  "remove",
  "destructive",
  "environment",
  "environments",
] as const;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9.+#]+/g, " ").trim();
}

function tokenize(text: string): string[] {
  return normalize(text)
    .split(" ")
    .map((token) => token.replace(/^\.+|\.+$/g, ""))
    .filter((token) => token.length > 0);
}

function includesAny(text: string, keywords: readonly string[]): boolean {
  // Word-boundary matching: a keyword counts only when its token sequence
  // appears verbatim in the text's token sequence — never as a substring
  // inside a longer word ("ios" in "aios", "ci" in "decide", "pr" in
  // "production" no longer count). normalize() collapses separator runs to
  // single spaces but preserves "." (for tokens like "next.js"), so edge
  // dots are trimmed per token: "webhook." at the end of a sentence is the
  // token "webhook", while the internal dot in "next.js" is untouched.
  // Multi-word keywords ("landing page", "ci cd" from "ci/cd") match as
  // consecutive token sequences.
  const tokens = tokenize(text);
  return keywords.some((keyword) => {
    const needle = tokenize(keyword);
    if (needle.length === 0 || needle.length > tokens.length) return false;
    return tokens.some((_, start) => needle.every((token, offset) => tokens[start + offset] === token));
  });
}

export function isMasonFounderOnly(): boolean {
  return isFounderOnlyAgent(MASON_AGENT_KEY);
}

export function isMasonSubscriberFacing(): boolean {
  return MASON_SAFE_EXECUTION_BOUNDARY.subscriberFacing;
}

export function getMasonConnectorIds(): string[] {
  return getAgentConnectors(MASON_AGENT_KEY);
}

function isDestructiveEngineeringText(input: string): boolean {
  return /delete|destroy|drop|wipe|remove repository|remove database|delete env|delete secret|production deploy|merge to main/.test(
    normalize(input),
  );
}

export function classifyMasonEngineeringTask(input: string): MasonTaskClassification {
  const text = normalize(input);
  const categories = Object.entries(TASK_CATEGORY_KEYWORDS)
    .filter(([, keywords]) => includesAny(text, keywords))
    .map(([category]) => category as MasonTaskCategory);
  const shouldRouteToMason = categories.length > 0;
  const requiresFounderApproval =
    shouldRouteToMason && (includesAny(text, APPROVAL_KEYWORDS) || isDestructiveEngineeringText(text));

  return {
    owner: MASON_AGENT_KEY,
    categories,
    shouldRouteToMason,
    requiresFounderApproval,
    reason: shouldRouteToMason
      ? `Mason owns ${categories.join(", ")} work through branch, PR, preview, and Founder approval gates.`
      : "No software engineering signal was strong enough to route this task to Mason.",
  };
}

export function masonOwnsEngineeringTask(input: string): boolean {
  return classifyMasonEngineeringTask(input).shouldRouteToMason;
}

export function requiresMasonFounderApproval(input: string): boolean {
  return classifyMasonEngineeringTask(input).requiresFounderApproval;
}

export function isMasonRuntimeCapabilityAutonomous(capability: MasonCapability): boolean {
  return capability.risk === "routine" && !capability.requiresApproval;
}

function connectorRisk(capability: ConnectorCapability): RiskClass {
  if (capability.risk) return capability.risk;
  return capability.mode === "read" ? "routine" : "approval";
}

function isAllowedMasonConnectorCapability(connector: string, capability: ConnectorCapability): boolean {
  if (connector === "github") {
    return !["merge_pull_request", "delete_repository"].includes(capability.id);
  }
  if (connector === "vercel") {
    return capability.mode === "read";
  }
  return false;
}

export function getMasonConnectorCapabilities(): MasonConnectorCapability[] {
  return CONNECTORS
    .filter((connector) => connector.id === "github" || connector.id === "vercel")
    .flatMap((connector) =>
      connector.capabilities.map((capability) => {
        const allowedForMason = isAllowedMasonConnectorCapability(connector.id, capability);
        const risk = connectorRisk(capability);
        return {
          connector: connector.id as "github" | "vercel",
          capability,
          allowedForMason,
          reason: allowedForMason
            ? `Allowed inside Mason's PR/preview boundary with ${risk} connector policy.`
            : "Excluded from Mason because it can bypass Founder approval, mutate production, or destroy assets.",
        };
      }),
    );
}

function stepStatusFor(capability: MasonCapability, input: string): MasonRuntimeStep["status"] {
  if (capability.risk === "destructive" || isDestructiveEngineeringText(input)) return "blocked";
  return isMasonRuntimeCapabilityAutonomous(capability) ? "ready" : "pending_approval";
}

export function createMasonExecutionPlan(input: {
  title: string;
  detail?: string | null;
  repository?: string | null;
  repositoryEvidence?: readonly RepositoryEvidenceRecord[];
  rootCauseEvidence?: string | null;
  alternatives?: readonly string[];
  architectureNotes?: readonly string[];
  historicalPatternMatches?: number;
}): MasonExecutionPlan {
  const objective = `${input.title}\n${input.detail ?? ""}`.trim();
  const classification = classifyMasonEngineeringTask(objective);
  const validationSteps = [
    "npm run typecheck",
    "npm test",
    "npm run i18n:check",
    "targeted ESLint on changed files",
    "git diff --check",
    "npm run build",
    "Verify the Vercel preview before Founder approval.",
  ];
  const engineeringFoundation = createMasonEngineeringFoundation({
    objective,
    repository: input.repository,
    evidenceSnapshot: input.repositoryEvidence,
    rootCauseEvidence: input.rootCauseEvidence,
    alternatives: input.alternatives,
    architectureNotes: input.architectureNotes,
    validationTargets: validationSteps,
    historicalPatternMatches: input.historicalPatternMatches,
  });
  const groundedPlan = engineeringFoundation.groundedPlan;
  const recommendedFiles = groundedPlan.filesExpectedToChange.length > 0
    ? groundedPlan.filesExpectedToChange
    : engineeringFoundation.contextPackage.relatedFiles;
  const implementationPlan = [
    `Current state: ${groundedPlan.currentState}`,
    `Desired state: ${groundedPlan.desiredState}`,
    `Root cause: ${groundedPlan.rootCause}`,
    `Chosen solution: ${groundedPlan.chosenSolution}`,
    `Rollback strategy: ${groundedPlan.rollbackStrategy}`,
  ];
  const patchPlan = recommendedFiles.length > 0
    ? recommendedFiles.map((file) => `Review and patch ${file} only if required by grounded repository evidence.`)
    : ["No file mutation is planned until affected files are verified."];
  const approvalCheckpoints = [
    "Founder scopes the repository and objective before Mason begins execution.",
    "Risky code, database, infrastructure, security, production, or secret-adjacent work requires explicit approval.",
    "Merge requires an approved pull request, passing checks, Vercel preview validation, and explicit Founder approval.",
  ];

  return {
    owner: MASON_AGENT_KEY,
    classification,
    safeBoundary: MASON_SAFE_EXECUTION_BOUNDARY,
    engineeringFoundation,
    implementationPlan,
    patchPlan,
    recommendedFiles,
    validationSteps,
    coordinationAgents: ["qa", "testing", "deployment"],
    approvalCheckpoints,
    prReadySummary: [
      `Mason plan for "${input.title}".`,
      classification.reason,
      `Grounded plan status: ${groundedPlan.status}.`,
      `Evidence confidence: ${groundedPlan.engineeringConfidenceScore.score}/100.`,
      `Recommended files: ${recommendedFiles.join(", ") || "UNKNOWN"}.`,
      "Execution remains branch -> PR -> Vercel preview -> Founder approval -> merge.",
    ].join(" "),
  };
}

export function createMasonNativeRuntimePlan(input: {
  objective: string;
  detail?: string | null;
  repository?: string | null;
  repositoryEvidence?: readonly RepositoryEvidenceRecord[];
  rootCauseEvidence?: string | null;
  alternatives?: readonly string[];
  architectureNotes?: readonly string[];
  historicalPatternMatches?: number;
}): MasonNativeRuntimePlan {
  const objective = `${input.objective}\n${input.detail ?? ""}`.trim();
  const classification = classifyMasonEngineeringTask(objective);
  const executionPlan = createMasonExecutionPlan({
    title: input.objective,
    detail: input.detail,
    repository: input.repository,
    repositoryEvidence: input.repositoryEvidence,
    rootCauseEvidence: input.rootCauseEvidence,
    alternatives: input.alternatives,
    architectureNotes: input.architectureNotes,
    historicalPatternMatches: input.historicalPatternMatches,
  });
  const capabilities = getMasonCapabilityRegistry();
  const capability = (id: string) => capabilities.find((candidate) => candidate.id === id)!;
  const steps: MasonRuntimeStep[] = [
    {
      id: "intake",
      title: "Founder scope and task classification",
      phase: "intake",
      capabilityId: "classify_engineering_tasks",
      risk: "routine",
      status: "ready",
      summary: classification.reason,
    },
    {
      id: "repository_inspection",
      title: "Repository and dependency inspection",
      phase: "analysis",
      capabilityId: input.repository ? "github.list_branches" : "github.list_repos",
      risk: "routine",
      status: "ready",
      connector: "github",
      summary: input.repository
        ? `Inspect repository ${input.repository}, branches, PRs, issues, workflows, and dependency signals.`
        : "Inspect available Founder-authorized repositories before selecting execution scope.",
    },
    {
      id: "architecture_analysis",
      title: "Architecture and risk analysis",
      phase: "analysis",
      capabilityId: "analyze_architecture",
      risk: "routine",
      status: "ready",
      summary: "Analyze architecture, dependencies, security posture, performance risk, and technical debt.",
    },
    {
      id: "adaptive_plan",
      title: "Adaptive execution plan",
      phase: "planning",
      capabilityId: "decompose_engineering_work",
      risk: "routine",
      status: "ready",
      delegatesTo: ["engineering_manager"],
      summary: "Reuse Adaptive Planning, Company Skills, and Organizational Intelligence to create execution phases.",
    },
    {
      id: "patch_generation",
      title: "Patch generation and file modification",
      phase: "implementation",
      capabilityId: "generate_patches",
      risk: capability("generate_patches").risk,
      status: stepStatusFor(capability("generate_patches"), objective),
      summary: "Generate and apply patches only on a scoped branch after Founder approval.",
    },
    {
      id: "validation",
      title: "Validation and regression verification",
      phase: "validation",
      capabilityId: "run_validation_commands",
      risk: "routine",
      status: "ready",
      delegatesTo: ["qa", "testing"],
      summary: executionPlan.validationSteps.join("; "),
    },
    {
      id: "pull_request",
      title: "Pull request and review preparation",
      phase: "delivery",
      capabilityId: "prepare_pull_request",
      risk: capability("prepare_pull_request").risk,
      status: stepStatusFor(capability("prepare_pull_request"), objective),
      connector: "github",
      delegatesTo: ["deployment"],
      summary: "Prepare PR summary, review notes, risk report, and validation evidence.",
    },
    {
      id: "preview_verification",
      title: "Vercel preview verification",
      phase: "delivery",
      capabilityId: "vercel.deployment_status",
      risk: "routine",
      status: "ready",
      connector: "vercel",
      delegatesTo: ["deployment"],
      summary: "Verify preview/build status before Founder merge approval.",
    },
    {
      id: "learning",
      title: "Engineering memory and adaptive learning",
      phase: "learning",
      capabilityId: "record_engineering_memory",
      risk: "routine",
      status: "ready",
      summary: "Record objective, repository, files changed, validation, metrics, lessons, and reusable skills through Julius.",
    },
  ];

  return {
    provider: MASON_AGENT_KEY,
    objective: input.objective,
    repository: input.repository?.trim() || null,
    classification,
    engineeringFoundation: executionPlan.engineeringFoundation,
    executionPlan,
    steps,
    automaticSteps: steps.filter((step) => step.status === "ready"),
    approvalGatedSteps: steps.filter((step) => step.status === "pending_approval"),
    blockedSteps: steps.filter((step) => step.status === "blocked"),
    memoryPlan: {
      recordObjective: true,
      recordRepository: true,
      recordFilesChanged: true,
      recordValidation: true,
      recordLessons: true,
      evolveCompanySkills: true,
      improveOrganizationalIntelligence: true,
    },
    boundarySummary:
      "Mason may autonomously analyze, plan, validate, report, and learn. Code mutation, commits, pushes, PR creation, preview delivery, production deployment, and merge remain branch/PR/preview/Founder-approval gated.",
  };
}
