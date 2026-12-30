import "server-only";

import { getValidAccessToken } from "@/lib/integrations/token-refresh";
import type {
  GitHubVercelEvidence,
  VercelDeploymentEnvironment,
} from "@/lib/integrations/vercel/deployment-status";

/**
 * GitHub read client (PR 6c).
 *
 * Read-only GitHub REST access using the owner's stored token (fetched +
 * refreshed via getValidAccessToken). Every function degrades gracefully: a
 * missing token or API error returns { ok:false } rather than throwing. Writes
 * are NOT implemented here — they remain governed by the policy engine and land
 * in the GitHub write-client PR.
 */

const API = "https://api.github.com";

export interface GitHubReadResult {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

async function gh(userId: string, path: string): Promise<unknown | null> {
  const token = await getValidAccessToken(userId, "github", "github");
  if (!token) return null;
  try {
    const res = await fetch(`${API}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch (e) {
    console.error("[github] api", e);
    return null;
  }
}

type GithubCheckRun = {
  id?: number | string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  head_sha?: string;
  started_at?: string;
  completed_at?: string;
  details_url?: string;
};

/**
 * Fetch one commit's check runs and map them into the run shape the CI
 * normalizer consumes. Shared by the PR-head read (review_build_result)
 * and the branch-head read (review_branch_build_result) so both evidence
 * surfaces are mapped identically — including the details_url the
 * self-repair adapters parse the workflow run id from for the one
 * flaky re-run. Returns null when the API read fails.
 */
async function fetchCheckRunsForSha(
  userId: string,
  repoEnc: string,
  headSha: string,
): Promise<Record<string, unknown>[] | null> {
  const j = (await gh(
    userId,
    `/repos/${repoEnc}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`,
  )) as { check_runs?: GithubCheckRun[] } | null;
  if (!j || !Array.isArray(j.check_runs)) return null;
  return j.check_runs
    // The normalizer refuses any run with neither an id nor a
    // workflow id; check runs carry no workflow_id, so a run
    // without an id could never be consumed. Drop it here so an
    // id-less run is impossible in this client's own output.
    .filter(
      (r) =>
        (typeof r.id === "number" || (typeof r.id === "string" && r.id.length > 0)) &&
        typeof r.name === "string" &&
        r.name.length > 0,
    )
    .map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      conclusion: r.conclusion ?? null,
      head_sha: typeof r.head_sha === "string" && r.head_sha ? r.head_sha : headSha,
      started_at: r.started_at,
      completed_at: r.completed_at,
      details_url: typeof r.details_url === "string" && r.details_url ? r.details_url : null,
      // The normalizer orders/dedupes by updated_at; check runs
      // carry started_at/completed_at instead, so project the
      // freshest real timestamp onto it.
      updated_at: r.completed_at ?? r.started_at,
    }));
}

/** Dispatch a GitHub read capability. `params.repo` is "owner/name" where needed. */
export async function runGithubRead(
  userId: string,
  capabilityId: string,
  params: Record<string, unknown>,
): Promise<GitHubReadResult> {
  const repo = typeof params.repo === "string" ? params.repo.trim() : "";
  const repoEnc = repo
    .split("/")
    .map((p) => encodeURIComponent(p))
    .join("/");

  switch (capabilityId) {
    case "list_repos": {
      const j = (await gh(userId, "/user/repos?per_page=30&sort=updated")) as
        | { full_name?: string }[]
        | null;
      if (!Array.isArray(j)) return { ok: false, error: "unavailable" };
      return {
        ok: true,
        data: { count: j.length, repos: j.map((r) => r.full_name).filter(Boolean) },
      };
    }
    case "list_issues": {
      if (!repo) return { ok: false, error: "repo_required" };
      const j = (await gh(userId, `/repos/${repoEnc}/issues?per_page=30&state=open`)) as
        | { number?: number; title?: string; pull_request?: unknown }[]
        | null;
      if (!Array.isArray(j)) return { ok: false, error: "unavailable" };
      const issues = j
        .filter((i) => !i.pull_request)
        .map((i) => ({ number: i.number, title: i.title }));
      return { ok: true, data: { count: issues.length, issues } };
    }
    case "list_pull_requests": {
      if (!repo) return { ok: false, error: "repo_required" };
      const j = (await gh(userId, `/repos/${repoEnc}/pulls?per_page=30&state=open`)) as
        | { number?: number; title?: string }[]
        | null;
      if (!Array.isArray(j)) return { ok: false, error: "unavailable" };
      return {
        ok: true,
        data: {
          count: j.length,
          pulls: j.map((p) => ({ number: p.number, title: p.title })),
        },
      };
    }
    case "list_branches": {
      if (!repo) return { ok: false, error: "repo_required" };
      const j = (await gh(userId, `/repos/${repoEnc}/branches?per_page=50`)) as
        | { name?: string }[]
        | null;
      if (!Array.isArray(j)) return { ok: false, error: "unavailable" };
      return { ok: true, data: { count: j.length, branches: j.map((br) => br.name).filter(Boolean) } };
    }
    case "list_workflows": {
      if (!repo) return { ok: false, error: "repo_required" };
      const j = (await gh(userId, `/repos/${repoEnc}/actions/workflows`)) as
        | { workflows?: { name?: string; state?: string }[] }
        | null;
      if (!j || !Array.isArray(j.workflows)) return { ok: false, error: "unavailable" };
      return {
        ok: true,
        data: {
          count: j.workflows.length,
          workflows: j.workflows.map((w) => ({ name: w.name, state: w.state })),
        },
      };
    }
    case "review_build_result": {
      if (!repo) return { ok: false, error: "repo_required" };
      const prNumber = typeof params.prNumber === "number" ? params.prNumber : Number(params.prNumber);
      if (!Number.isFinite(prNumber) || prNumber <= 0) {
        return { ok: false, error: "pr_number_required" };
      }
      // CI evidence lives on the CHECK-RUNS surface, keyed by the PR's head
      // SHA — not on workflow runs. Workflow runs carry the *workflow's*
      // name ("Launch Validation") and no per-job identity, while the
      // checks the CI policy names ("validate") are jobs, published only as
      // check runs; and the previous mapping dropped the run ids the CI
      // normalizer requires, so every observed run was discarded before
      // classification (Dec 29, 2026: a green "validate" check was
      // invisible to Mason's CI gate for exactly these two reasons).
      // Resolve the head SHA from the PR itself (the binding to the PR is
      // inherent in that read), then fetch that commit's check runs.
      const pr = (await gh(userId, `/repos/${repoEnc}/pulls/${prNumber}`)) as
        | { head?: { sha?: string } }
        | null;
      const headSha = typeof pr?.head?.sha === "string" && pr.head.sha ? pr.head.sha : null;
      if (!headSha) return { ok: false, error: "head_sha_unavailable" };
      const runs = await fetchCheckRunsForSha(userId, repoEnc, headSha);
      if (!runs) return { ok: false, error: "unavailable" };
      return { ok: true, data: { runs, head_sha: headSha } };
    }
    case "review_branch_build_result": {
      if (!repo) return { ok: false, error: "repo_required" };
      // Check runs for a BRANCH's head commit — the self-repair
      // classifier's pre-existing check reads the base branch through
      // this surface ("does the same check fail without this run's
      // change?"). The branch defaults to the repository's default
      // branch when the caller names none.
      let branch = typeof params.branch === "string" ? params.branch.trim() : "";
      if (!branch) {
        const repoInfo = (await gh(userId, `/repos/${repoEnc}`)) as
          | { default_branch?: string }
          | null;
        branch = typeof repoInfo?.default_branch === "string" ? repoInfo.default_branch : "";
        if (!branch) return { ok: false, error: "branch_unavailable" };
      }
      const branchInfo = (await gh(
        userId,
        `/repos/${repoEnc}/branches/${encodeURIComponent(branch)}`,
      )) as { commit?: { sha?: string } } | null;
      const headSha =
        typeof branchInfo?.commit?.sha === "string" && branchInfo.commit.sha
          ? branchInfo.commit.sha
          : null;
      if (!headSha) return { ok: false, error: "head_sha_unavailable" };
      const runs = await fetchCheckRunsForSha(userId, repoEnc, headSha);
      if (!runs) return { ok: false, error: "unavailable" };
      return { ok: true, data: { runs, head_sha: headSha, branch } };
    }
    case "monitor_deployment": {
      if (!repo) return { ok: false, error: "repo_required" };
      const j = (await gh(userId, `/repos/${repoEnc}/actions/runs?per_page=5`)) as
        | { workflow_runs?: { name?: string; status?: string; conclusion?: string; head_sha?: string }[] }
        | null;
      if (!j || !Array.isArray(j.workflow_runs)) return { ok: false, error: "unavailable" };
      return {
        ok: true,
        data: {
          runs: j.workflow_runs.map((r) => ({
            name: r.name,
            status: r.status,
            conclusion: r.conclusion,
            head_sha: r.head_sha,
          })),
        },
      };
    }
    default:
      return { ok: false, error: "unsupported_read" };
  }
}

interface GitHubCommitStatusPayload {
  statuses?: Array<{
    context?: string;
    state?: string;
    target_url?: string;
    created_at?: string;
    updated_at?: string;
  }>;
}

interface GitHubDeploymentPayload {
  id?: number;
  sha?: string;
  environment?: string;
  created_at?: string;
  updated_at?: string;
}

interface GitHubDeploymentStatusPayload {
  state?: string;
  environment_url?: string;
  created_at?: string;
  updated_at?: string;
}

function githubDeploymentState(value: string | null | undefined): GitHubVercelEvidence["status"] {
  const state = value?.toLowerCase();
  if (state === "success") return "success";
  if (state === "pending" || state === "queued" || state === "in_progress") return "pending";
  if (state === "failure" || state === "error" || state === "inactive") return "failure";
  return "unavailable";
}

/**
 * Read-only fallback evidence emitted by the installed GitHub/Vercel
 * integration. This is deliberately labeled GitHub evidence and never
 * represented as direct Vercel API proof.
 */
export async function readGitHubVercelDeploymentEvidence(
  userId: string,
  input: {
    repository: string;
    gitSha: string;
    environment: VercelDeploymentEnvironment;
  },
): Promise<GitHubVercelEvidence | null> {
  const repo = input.repository
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  const sha = encodeURIComponent(input.gitSha);
  const [combined, deploymentList] = await Promise.all([
    gh(userId, `/repos/${repo}/commits/${sha}/status`) as Promise<GitHubCommitStatusPayload | null>,
    gh(userId, `/repos/${repo}/deployments?sha=${sha}&per_page=30`) as Promise<GitHubDeploymentPayload[] | null>,
  ]);

  const vercelStatus = combined?.statuses?.find((status) =>
    status.context?.toLowerCase().includes("vercel"),
  );
  const requestedEnvironment = input.environment.toLowerCase();
  const deployment = Array.isArray(deploymentList)
    ? deploymentList.find((item) => {
        const environment = item.environment?.toLowerCase() ?? "";
        return item.sha === input.gitSha &&
          (requestedEnvironment === "production"
            ? environment === "production"
            : environment !== "production");
      })
    : undefined;

  // A generic successful Vercel commit status may support preview readiness,
  // but it cannot prove a production deployment or alias without an explicit
  // GitHub deployment record for the requested SHA/environment.
  if (input.environment === "production" && !deployment) return null;

  const deploymentStatuses = deployment?.id
    ? ((await gh(userId, `/repos/${repo}/deployments/${deployment.id}/statuses?per_page=10`)) as
        | GitHubDeploymentStatusPayload[]
        | null)
    : null;
  const deploymentStatus = Array.isArray(deploymentStatuses) ? deploymentStatuses[0] : undefined;
  const deploymentState = githubDeploymentState(deploymentStatus?.state);
  const commitState = githubDeploymentState(vercelStatus?.state);
  const status =
    deploymentState !== "unavailable"
      ? deploymentState
      : commitState;
  if (status === "unavailable") return null;

  return {
    status,
    deploymentId: deployment?.id ?? null,
    deploymentUrl: deploymentStatus?.environment_url ?? vercelStatus?.target_url ?? null,
    environment: deployment?.environment ?? input.environment,
    gitSha: deployment?.sha ?? input.gitSha,
    createdAt: deployment?.created_at ?? vercelStatus?.created_at ?? null,
    completedAt: deploymentStatus?.updated_at ?? deployment?.updated_at ?? vercelStatus?.updated_at ?? null,
    sources: [
      ...(vercelStatus ? ["github_vercel_status"] : []),
      ...(deployment ? ["github_vercel_deployment"] : []),
      ...(deploymentStatus ? ["github_vercel_deployment_status"] : []),
    ],
  };
}
