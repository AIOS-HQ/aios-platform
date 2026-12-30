import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/integrations/token-refresh", () => ({
  getValidAccessToken: vi.fn(async () => "github-test-token"),
}));

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GitHub Vercel deployment fallback", () => {
  it("reads the matching Vercel status and deployment without exposing auth", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/commits/sha-1/status")) {
        return response({
          statuses: [{
            context: "Vercel",
            state: "success",
            target_url: "https://vercel.com/team/project/deployment",
            created_at: "2026-07-21T05:00:00.000Z",
            updated_at: "2026-07-21T05:01:00.000Z",
          }],
        });
      }
      if (url.includes("/deployments?sha=sha-1")) {
        return response([{ id: 42, sha: "sha-1", environment: "Preview", created_at: "2026-07-21T05:00:00.000Z" }]);
      }
      if (url.includes("/deployments/42/statuses")) {
        return response([{ state: "success", environment_url: "https://preview.vercel.app", updated_at: "2026-07-21T05:01:00.000Z" }]);
      }
      throw new Error(`unexpected:${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { readGitHubVercelDeploymentEvidence } = await import("@/lib/integrations/clients/github");
    const result = await readGitHubVercelDeploymentEvidence("founder-1", {
      repository: "AIOS-HQ/aios-platform",
      gitSha: "sha-1",
      environment: "preview",
    });

    expect(result).toMatchObject({
      status: "success",
      deploymentId: 42,
      deploymentUrl: "https://preview.vercel.app",
      gitSha: "sha-1",
    });
    expect(result?.sources).toEqual(expect.arrayContaining([
      "github_vercel_status",
      "github_vercel_deployment",
      "github_vercel_deployment_status",
    ]));
    expect(JSON.stringify(result)).not.toContain("github-test-token");
  });

  it("returns check runs for the PR head SHA in the shape the CI normalizer consumes", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/pulls/77")) {
        return response({ head: { sha: "sha-1", ref: "mason/runtime-evidence-founder-1" } });
      }
      if (url.includes("/commits/sha-1/check-runs")) {
        return response({
          total_count: 2,
          check_runs: [
            {
              id: 9001,
              name: "validate",
              status: "completed",
              conclusion: "success",
              head_sha: "sha-1",
              started_at: "2026-07-21T05:00:00.000Z",
              completed_at: "2026-07-21T05:02:00.000Z",
            },
            // No id: the CI normalizer could never consume this run, so
            // the client must not emit it.
            {
              name: "id-less",
              status: "completed",
              conclusion: "success",
              head_sha: "sha-1",
            },
          ],
        });
      }
      throw new Error(`unexpected:${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { runGithubRead } = await import("@/lib/integrations/clients/github");
    const result = await runGithubRead("founder-1", "review_build_result", {
      repo: "AIOS-HQ/aios-platform",
      prNumber: 77,
      branch: "mason/runtime-evidence-founder-1",
    });

    expect(result.ok).toBe(true);
    expect(result.data?.runs).toEqual([
      {
        id: 9001,
        name: "validate",
        status: "completed",
        conclusion: "success",
        head_sha: "sha-1",
        started_at: "2026-07-21T05:00:00.000Z",
        completed_at: "2026-07-21T05:02:00.000Z",
        // Carried since Round 17 for the self-repair adapters (the
        // workflow run id is parsed from it for the flaky re-run);
        // null when GitHub reports none. The normalizer ignores it.
        details_url: null,
        updated_at: "2026-07-21T05:02:00.000Z",
      },
    ]);
    // The evidence comes from the check-runs surface, never workflow runs.
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/actions/runs"))).toBe(false);
  });

  it("fails closed when review_build_result identity is incomplete", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({})));
    const { runGithubRead } = await import("@/lib/integrations/clients/github");

    const missingPr = await runGithubRead("founder-1", "review_build_result", {
      repo: "AIOS-HQ/aios-platform",
      branch: "mason/runtime-evidence-founder-1",
    });
    expect(missingPr.ok).toBe(false);
    expect(missingPr.error).toBe("pr_number_required");

    // The PR read yields no head SHA → no evidence surface to read → the
    // read fails closed instead of inventing runs.
    const missingHeadSha = await runGithubRead("founder-1", "review_build_result", {
      repo: "AIOS-HQ/aios-platform",
      prNumber: 77,
    });
    expect(missingHeadSha.ok).toBe(false);
    expect(missingHeadSha.error).toBe("head_sha_unavailable");
  });

  it("does not treat a generic Vercel status as production deployment proof", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/commits/sha-1/status")) {
        return response({ statuses: [{ context: "Vercel", state: "success" }] });
      }
      if (url.includes("/deployments?sha=sha-1")) return response([]);
      throw new Error(`unexpected:${url}`);
    }));
    const { readGitHubVercelDeploymentEvidence } = await import("@/lib/integrations/clients/github");
    await expect(readGitHubVercelDeploymentEvidence("founder-1", {
      repository: "AIOS-HQ/aios-platform",
      gitSha: "sha-1",
      environment: "production",
    })).resolves.toBeNull();
  });
});
