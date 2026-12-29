import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Round 15: governed-routing screen at the per-agent chat choke point.
 *
 * sendAgentChatAction used to special-case only agent === "mason"; a
 * Mason-addressed engineering work order typed into any other agent's
 * chat (e.g. Harmony's) fell through to sendAgentChat — a free-form
 * persona completion with no Mason screening that could narrate an
 * execution that never happened. The screen applies the operator
 * console's shared predicate (isMasonAddressedEngineeringRequest) to
 * every agent and routes matches into the governed runtime, with the
 * operator route's honest fallback when the runtime cannot be reached.
 */

const state = {
  userId: "founder-1",
  companyId: "company-1",
};

const masonMock = vi.fn();
const recordMock = vi.fn(async () => true);
const sendChatMock = vi.fn(async () => true);
const healthMock = vi.fn(async () => ({
  healthStatus: "operational",
  healthReason: "github_vercel_deployment_status",
  vercelEvidenceTier: "github_vercel_deployment_status",
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getTranslations: vi.fn(async () => (key: string) => key) }));
vi.mock("@/lib/auth/user", () => ({ requireUser: vi.fn(async () => ({ id: state.userId })) }));
vi.mock("@/lib/auth/roles", () => ({ currentUserIsAdmin: vi.fn(async () => true) }));
vi.mock("@/lib/julius/wiring", () => ({ resolvePrimaryCompanyId: vi.fn(async () => state.companyId) }));
vi.mock("@/lib/workforce/registry", () => ({ getAiosAgent: vi.fn((agent: string) => ({ key: agent })) }));
vi.mock("@/lib/workforce/mason-action", () => ({ handleMasonEngineeringMessage: (...args: unknown[]) => masonMock(...args) }));
vi.mock("@/lib/harmony/code/mason-production-runtime", () => ({ masonRuntimeHealth: (...args: unknown[]) => healthMock(...args) }));
vi.mock("@/lib/workforce/chat", () => ({
  recordAgentChatExchange: (...args: unknown[]) => recordMock(...args),
  sendAgentChat: (...args: unknown[]) => sendChatMock(...args),
}));
vi.mock("@/lib/workforce/mason-approval", () => ({ masonFounderApproved: vi.fn(() => false) }));
vi.mock("@/lib/limits", () => ({ LIMITS: { noteContent: 5000 }, exceedsLimits: vi.fn(() => false) }));
vi.mock("@/lib/workforce/chat-diagnostics", async () => {
  const real = await vi.importActual<typeof import("@/lib/workforce/chat-diagnostics")>("@/lib/workforce/chat-diagnostics");
  return {
    ...real,
    createMasonChatCorrelationId: vi.fn(() => "corr-screening"),
    logMasonChatPhase: vi.fn(async () => {}),
    logMasonChatFailure: vi.fn(async () => {}),
  };
});

// The Dec 29, 2026 live-test phrasing: Mason-addressed, engineering
// signal, and a "do not merge" guardrail.
const WORK_ORDER =
  "Mason: create a branch named mason/live-test-2026-12-29 from beta-integration in AIOS-HQ/aios-platform, add one file docs/mason-live-test-2026-12-29.md containing a short note that this is a governed live test, commit it, and open a pull request against beta-integration. Do not merge the pull request.";

const HONEST_FALLBACK =
  "I routed this to Mason, but Mason's governed runtime could not be reached, so nothing was executed. No branch, commit, or pull request was created. Please try again in a moment.";

describe("sendAgentChatAction Mason screening for non-Mason agents", () => {
  beforeEach(() => {
    masonMock.mockReset();
    recordMock.mockClear();
    sendChatMock.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  async function submit(agent: string, message: string) {
    const { sendAgentChatAction } = await import("@/lib/workforce/chat-actions");
    const fd = new FormData();
    fd.set("agent", agent);
    fd.set("message", message);
    return sendAgentChatAction({ status: "idle", message: "" }, fd);
  }

  it("intercepts a Mason work order sent to Harmony into the governed runtime", async () => {
    masonMock.mockResolvedValue({
      status: "blocked",
      summary: "Awaiting Founder approval. Approval ID: ap-1. Policy requires approval.",
      diagnostics: { executionId: "exec-screen-1" },
    });

    const result = await submit("harmony", WORK_ORDER);

    expect(result.status).toBe("success");
    expect(masonMock).toHaveBeenCalledTimes(1);
    expect(masonMock.mock.calls[0]?.[0]).toMatchObject({
      message: WORK_ORDER,
      founderApproved: false,
      requesterAuthorization: { role: "admin", verified: true, source: "server_session" },
    });
    expect(sendChatMock).not.toHaveBeenCalled();
    expect(recordMock).toHaveBeenCalledTimes(1);
    expect(recordMock.mock.calls[0]?.[0]).toMatchObject({
      agent: "harmony",
      userMessage: WORK_ORDER,
      refs: expect.objectContaining({ routed_to_mason: true }),
    });
    expect(recordMock.mock.calls[0]?.[0].assistantMessage).toContain(
      "Routed to Mason through the Unified Autonomy Policy Engine.",
    );
    expect(recordMock.mock.calls[0]?.[0].assistantMessage).toContain("Awaiting Founder approval.");
  });

  it("answers with the honest fallback — never free-form narration — when the governed runtime throws", async () => {
    masonMock.mockRejectedValue(new Error("runtime exploded"));

    const result = await submit("harmony", WORK_ORDER);

    expect(result.status).toBe("success");
    expect(masonMock).toHaveBeenCalledTimes(1);
    expect(sendChatMock).not.toHaveBeenCalled();
    expect(recordMock).toHaveBeenCalledTimes(1);
    expect(recordMock.mock.calls[0]?.[0].assistantMessage).toBe(HONEST_FALLBACK);
  });

  it("leaves an ordinary Harmony message on the persona path, byte-for-byte as before", async () => {
    const result = await submit("harmony", "How should we price the new plan tiers?");

    expect(result.status).toBe("success");
    expect(masonMock).not.toHaveBeenCalled();
    expect(sendChatMock).toHaveBeenCalledTimes(1);
    expect(sendChatMock.mock.calls[0]?.[0]).toMatchObject({
      agent: "harmony",
      message: "How should we price the new plan tiers?",
    });
    expect(recordMock).not.toHaveBeenCalled();
  });

  it("leaves a Mason-addressed non-engineering message on the persona path", async () => {
    const result = await submit("harmony", "Mason: good morning, how are you today?");

    expect(result.status).toBe("success");
    expect(masonMock).not.toHaveBeenCalled();
    expect(sendChatMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the Mason agent lane working: conversation stays in chat, execution reaches the runtime", async () => {
    const conversational = await submit("mason", "Write a debounce function in TypeScript");
    expect(conversational.status).toBe("success");
    expect(masonMock).not.toHaveBeenCalled();
    expect(sendChatMock).toHaveBeenCalledTimes(1);

    sendChatMock.mockClear();
    masonMock.mockResolvedValue({
      status: "blocked",
      summary: "Awaiting Founder approval. Approval ID: ap-2. Policy requires approval.",
      diagnostics: { executionId: "exec-screen-2" },
    });
    const execution = await submit("mason", "Create a branch and open a PR");
    expect(masonMock).toHaveBeenCalledTimes(1);
    expect(sendChatMock).not.toHaveBeenCalled();
    expect(execution.status).toBe("error");
    expect(execution.message).toContain("Awaiting Founder approval.");
  });
});
