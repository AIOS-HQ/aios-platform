import { describe, expect, it, vi } from "vitest";
import { handleMasonEngineeringMessage } from "@/lib/workforce/mason-action";

vi.mock("@/lib/harmony/code/mason-production-runtime", () => ({
  runMasonProductionRuntime: vi.fn(async (input) => ({
    status: input.founderApproved ? "completed" : "blocked",
    summary: "Founder approval required before execution.",
    pullRequestUrl: null,
    previewUrl: null,
  })),
}));

vi.mock("@/lib/workforce/autonomy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workforce/autonomy")>();
  return {
    ...actual,
    // Round 16: Mason's execution path now consults the workforce kill
    // switch. These tests exercise that path with the switch in its
    // current (allowed) state; the halt behavior itself is covered by
    // mason-kill-switch-round16.test.ts.
    assertMasonExecutionAllowed: vi.fn(async () => ({ allowed: true as const })),
    recordMasonExecutionHalt: vi.fn(async () => undefined),
  };
});

describe("Mason action wrapper", () => {
  it("routes founder Mason messages into the production runtime with approval gated off", async () => {
    const result = await handleMasonEngineeringMessage({
      userId: "founder-1",
      message: "Mason, fix the Founder Dashboard sidebar.",
    });

    expect(result.status).toBe("blocked");
    expect(result.summary).toContain("Founder approval");
  });
});
