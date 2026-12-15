import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ai/provider", () => ({
  getProvider: vi.fn(() => ({
    name: "test",
    generate: async () =>
      JSON.stringify({
        outcome: "open_pull_request",
        branchName: "mason/fix-readme",
        issueTitle: null,
        issueBody: null,
        issueLabels: [],
        fileChanges: [
          { path: "README.md", content: "# Updated\n", message: "docs: refresh readme" },
        ],
      }),
  })),
  isRealProviderConfigured: vi.fn(() => true),
}));

import {
  authorMasonFileChanges,
  parseMasonAuthorshipResponse,
} from "@/lib/workforce/mason-authorship";

describe("parseMasonAuthorshipResponse", () => {
  it("parses a well-formed proposal", () => {
    const proposal = parseMasonAuthorshipResponse(
      JSON.stringify({
        outcome: "commit_changes",
        branchName: "mason/add-thing",
        fileChanges: [{ path: "src/a.ts", content: "export {};", message: null }],
        issueLabels: ["mason"],
      }),
    );
    expect(proposal?.requestedOutcome).toBe("commit_changes");
    expect(proposal?.branchName).toBe("mason/add-thing");
    expect(proposal?.fileChanges).toHaveLength(1);
    expect(proposal?.issueLabels).toEqual(["mason"]);
  });

  it("extracts JSON from surrounding prose", () => {
    const proposal = parseMasonAuthorshipResponse(
      'Here is the plan: {"outcome":"plan_only","fileChanges":[]} — done.',
    );
    expect(proposal?.requestedOutcome).toBe("plan_only");
    expect(proposal?.fileChanges).toEqual([]);
  });

  it("returns null for unparseable output", () => {
    expect(parseMasonAuthorshipResponse("no json here")).toBeNull();
    expect(parseMasonAuthorshipResponse("{not json}")).toBeNull();
  });

  it("degrades a mutation outcome without file changes to plan_only", () => {
    const proposal = parseMasonAuthorshipResponse(
      JSON.stringify({ outcome: "open_pull_request", fileChanges: [] }),
    );
    expect(proposal?.requestedOutcome).toBe("plan_only");
    expect(proposal?.fileChanges).toEqual([]);
  });

  it("drops invalid file change entries and unknown outcomes", () => {
    const proposal = parseMasonAuthorshipResponse(
      JSON.stringify({
        outcome: "nonsense",
        fileChanges: [
          { path: "", content: "x" },
          { path: "ok.ts", content: "" },
          { content: "no path" },
        ],
      }),
    );
    expect(proposal?.requestedOutcome).toBe("plan_only");
    expect(proposal?.fileChanges).toEqual([]);
  });

  it("rejects branch names outside the mason/ prefix", () => {
    const proposal = parseMasonAuthorshipResponse(
      JSON.stringify({
        outcome: "create_branch",
        branchName: "feature/sneaky",
        fileChanges: [],
      }),
    );
    expect(proposal?.requestedOutcome).toBe("create_branch");
    expect(proposal?.branchName).toBeNull();
  });

  it("caps the number of authored files", () => {
    const fileChanges = Array.from({ length: 12 }, (_, i) => ({
      path: `src/f${i}.ts`,
      content: "x",
    }));
    const proposal = parseMasonAuthorshipResponse(
      JSON.stringify({ outcome: "commit_changes", fileChanges }),
    );
    expect(proposal?.fileChanges.length).toBeLessThanOrEqual(8);
  });
});

describe("authorMasonFileChanges", () => {
  it("returns the provider's parsed proposal", async () => {
    const proposal = await authorMasonFileChanges({
      objective: "Update the README",
      repository: "AIOS-HQ/aios-platform",
    });
    expect(proposal?.requestedOutcome).toBe("open_pull_request");
    expect(proposal?.fileChanges[0]?.path).toBe("README.md");
  });
});
