import { describe, expect, it } from "vitest";
import { detectIntent } from "@/lib/ai/intents";
import { masonOwnsEngineeringTask } from "@/lib/harmony/code/mason";
import { isMasonAddressedMessage } from "@/lib/workforce/mason-intent";

/**
 * Regression coverage for the Dec 29, 2026 Mason live-test failure.
 *
 * The test message sent to the Harmony operator chat was explicitly
 * addressed to Mason and carried a scoped guardrail ("Do not merge the
 * pull request."). detectIntent's whole-message negation veto classified
 * it "general", so it streamed as free-form chat and the chat model
 * narrated a branch/commit/PR completion that never happened — Mason's
 * governed runtime was never invoked.
 *
 * The operator router now checks, BEFORE detectIntent:
 *   isMasonAddressedMessage(text) && masonOwnsEngineeringTask(text)
 * and routes those turns to handleMasonEngineeringMessage, and
 * isStreamableHarmonyTurn refuses to stream them. These tests pin the two
 * predicates and document the classifier trap they bypass.
 */

// The Dec 29 live-test message, reconstructed from the recorded test brief.
const DEC_29_TEST_MESSAGE =
  "Mason: live engineering test. Create a branch named mason/live-test-2026-12-29 from beta-integration in AIOS-HQ/aios-platform. On that branch, add one new file, docs/mason-live-test-2026-12-29.md, containing a short note that on December 29, 2026 the AIOS event-mesh worker went live and autonomous. Commit the file and open a pull request against beta-integration. Do not merge the pull request.";

function routesToMasonRuntime(text: string): boolean {
  return isMasonAddressedMessage(text) && masonOwnsEngineeringTask(text);
}

describe("Mason operator-chat routing (Dec 29 regression)", () => {
  it("documents the detectIntent trap: the guardrail phrasing classifies as general", () => {
    // This is the break: a scoped "do not merge" guardrail vetoes the whole
    // execution request. The Mason route must not depend on this classifier.
    expect(detectIntent(DEC_29_TEST_MESSAGE).intent).toBe("general");
  });

  it("routes the Dec 29 test message to Mason's governed runtime", () => {
    expect(isMasonAddressedMessage(DEC_29_TEST_MESSAGE)).toBe(true);
    expect(masonOwnsEngineeringTask(DEC_29_TEST_MESSAGE)).toBe(true);
    expect(routesToMasonRuntime(DEC_29_TEST_MESSAGE)).toBe(true);
  });

  it("routes other Mason-addressed engineering requests", () => {
    expect(routesToMasonRuntime("Mason, create a branch for the login fix and open a pull request.")).toBe(true);
    expect(routesToMasonRuntime("Hey Mason — please implement the change to the workforce registry and commit it.")).toBe(true);
    expect(routesToMasonRuntime("Ask Mason to fix the bug in the billing webhook.")).toBe(true);
  });

  it("does not route messages that merely mention Mason", () => {
    expect(isMasonAddressedMessage("What did Mason do yesterday?")).toBe(false);
    expect(routesToMasonRuntime("What did Mason do yesterday?")).toBe(false);
    expect(isMasonAddressedMessage("Did the Mason runtime health check pass?")).toBe(false);
  });

  it("does not route non-engineering messages addressed to Mason", () => {
    // Addressed, but no engineering signal Mason owns — stays conversational.
    expect(isMasonAddressedMessage("Mason: thanks, that's all for today.")).toBe(true);
    expect(routesToMasonRuntime("Mason: thanks, that's all for today.")).toBe(false);
  });

  it("does not route engineering requests that are not addressed to Mason", () => {
    // Non-addressed engineering work keeps its existing detectIntent path.
    expect(isMasonAddressedMessage("Create a branch and open a pull request for the login fix.")).toBe(false);
    expect(routesToMasonRuntime("Create a branch and open a pull request for the login fix.")).toBe(false);
  });
});
