import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Mason × GitHub certification — regression tests for the Jan 1, 2027 defect
 * where Mason's Workforce card showed Blocked ("github: Missing runtime
 * capability: read_repo, write_repo, create_pr, merge_pr") even though the
 * GitHub connector was connected and its handlers registered.
 *
 * Root cause: Mason's runtime contract names capabilities in contract
 * vocabulary (read_repo, …) while the connector catalog / capability runtime
 * register them under catalog ids (list_repos, commit_file_to_branch,
 * open_pull_request, merge_pull_request). The implemented set built from
 * provider health could never contain the contract ids.
 *
 * The health stub below is NOT hand-waved: its capabilityDetails are derived
 * from the real connector registry and the real GitHub handler registration
 * (registerGitHubCapabilities + hasCapabilityHandler), exactly like
 * getProviderHealth builds them in production.
 */

vi.mock("@/lib/integrations/connector-health", () => ({
  getProviderHealth: vi.fn(),
  getConnectorHealth: vi.fn(async () => []),
}));

import { getProviderHealth, type NormalizedConnectorHealth } from "@/lib/integrations/connector-health";
import { getConnectorDefinition } from "@/lib/integrations/registry";
import { registerGitHubCapabilities } from "@/lib/integrations/providers/github";
import { hasCapabilityHandler } from "@/lib/integrations/runtime/runtime";
import {
  certifyWorkforceAgent,
  githubContractCapabilityImplemented,
} from "@/lib/workforce/certification";
import { AIOS_WORKFORCE } from "@/lib/workforce/registry";

/** Catalog ids a test wants to force to "no handler registered". */
const forcedMissing = new Set<string>();

function buildHealth(provider: string): NormalizedConnectorHealth {
  const def = getConnectorDefinition(provider);
  const capabilityDetails = (def?.capabilities ?? []).map((cap) => ({
    id: cap.id,
    mode: cap.mode,
    risk: cap.risk ?? (cap.mode === "write" ? "approval" : "routine"),
    implemented:
      provider === "github"
        ? hasCapabilityHandler("github", cap.id) && !forcedMissing.has(cap.id)
        : false,
  }));
  return {
    provider,
    name: def?.name ?? provider,
    connectionMode: def?.auth ?? "unknown",
    configured: true,
    connected: true,
    healthy: true,
    identity: "AirBid-app",
    workspace: "AirBid-app",
    requiredScopes: def?.scopes ?? [],
    grantedScopes: def?.scopes ?? [],
    token: { present: true, valid: true, expiresAt: null, expired: false, refreshable: false },
    capabilities: Object.fromEntries(capabilityDetails.map((cap) => [cap.id, cap.implemented])),
    capabilityDetails,
    checkedAt: new Date().toISOString(),
    warnings: [],
    blockers: [],
    diagnostics: {},
  } as unknown as NormalizedConnectorHealth;
}

const mason = AIOS_WORKFORCE.find((agent) => agent.key === "mason")!;

describe("githubContractCapabilityImplemented", () => {
  const fullRuntime = new Set([
    "list_repos",
    "list_branches",
    "list_pull_requests",
    "list_issues",
    "create_branch",
    "commit_file_to_branch",
    "open_pull_request",
    "merge_pull_request",
  ]);

  it("resolves every Mason contract capability from its genuine backing handlers", () => {
    for (const capability of ["read_repo", "write_repo", "create_pr", "merge_pr"]) {
      expect(githubContractCapabilityImplemented(capability, fullRuntime)).toBe(true);
    }
  });

  it("grants nothing when the runtime set is empty", () => {
    for (const capability of ["read_repo", "write_repo", "create_pr", "merge_pr"]) {
      expect(githubContractCapabilityImplemented(capability, new Set())).toBe(false);
    }
  });

  it("degrades per-capability when a backing handler disappears", () => {
    const withoutMerge = new Set(fullRuntime);
    withoutMerge.delete("merge_pull_request");
    expect(githubContractCapabilityImplemented("merge_pr", withoutMerge)).toBe(false);
    expect(githubContractCapabilityImplemented("create_pr", withoutMerge)).toBe(true);

    const withoutCommit = new Set(fullRuntime);
    withoutCommit.delete("commit_file_to_branch");
    expect(githubContractCapabilityImplemented("write_repo", withoutCommit)).toBe(false);
    expect(githubContractCapabilityImplemented("read_repo", withoutCommit)).toBe(true);
  });

  it("does not invent mappings for unknown contract capabilities", () => {
    expect(githubContractCapabilityImplemented("delete_everything", fullRuntime)).toBe(false);
  });
});

describe("Mason certification with a connected GitHub connector", () => {
  beforeEach(() => {
    forcedMissing.clear();
    process.env.GITHUB_OAUTH_CLIENT_ID = "test-client-id";
    process.env.GITHUB_OAUTH_CLIENT_SECRET = "test-client-secret";
    registerGitHubCapabilities();
    vi.mocked(getProviderHealth).mockImplementation(async (_userId: string, provider: string) =>
      buildHealth(provider),
    );
  });

  it("certifies Mason's GitHub dependency as fully implemented — no Blocked", async () => {
    const certification = await certifyWorkforceAgent(mason, { userId: "founder-1" });
    const github = certification.dependencyReadiness.find((dep) => dep.provider === "github");

    expect(github).toBeDefined();
    expect(github!.implementedCapabilities).toEqual(
      expect.arrayContaining(["read_repo", "write_repo", "create_pr", "merge_pr"]),
    );
    expect(github!.missingCapabilities).toEqual([]);
    expect(github!.blockers.join(" ")).not.toContain("Missing runtime capability");
    expect(certification.status).toBe("operational_with_approval");
    expect(certification.health).not.toBe("blocked");
  });

  it("still reports merge_pr missing if its backing handler is ever removed", async () => {
    forcedMissing.add("merge_pull_request");

    const certification = await certifyWorkforceAgent(mason, { userId: "founder-1" });
    const github = certification.dependencyReadiness.find((dep) => dep.provider === "github");

    expect(github!.implementedCapabilities).toEqual(
      expect.arrayContaining(["read_repo", "write_repo", "create_pr"]),
    );
    expect(github!.missingCapabilities).toEqual(["merge_pr"]);
    expect(github!.blockers.join(" ")).toContain("Missing runtime capability: merge_pr.");
    expect(certification.status).toBe("configuration_required");
  });
});
