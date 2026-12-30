import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMasonClosedLoopIdempotencyKey,
  buildMasonLedgerIdempotencyKey,
  MASON_LEDGER_IDEMPOTENCY_KEY_MAX,
} from "@/lib/harmony/code/mason-ledger";
import type { MasonClosedLoopState } from "@/lib/workforce/mason-closed-loop";

/**
 * Round 15 regression suite for the Dec 29, 2026 retest failure.
 *
 * Root cause: the closed loop built ledger idempotency keys as
 * `${executionId}:closed_loop:${state}:${detail}` and plan_ready's detail
 * is the full plan summary — a ≥352-char key against the table's
 * char_length(idempotency_key) BETWEEN 8 AND 255 check. The insert failed,
 * the appendLedger adapter threw ledger_append_failed:plan_ready, and the
 * run died before its approval payload existed.
 */

const ALL_CLOSED_LOOP_STATES: MasonClosedLoopState[] = [
  "objective_received",
  "context_retrieved",
  "planning",
  "plan_ready",
  "execution_started",
  "approval_pending",
  "validation_requested",
  "validation_running",
  "validation_failed",
  "correction_planned",
  "correction_running",
  "validation_passed",
  "commit_created",
  "branch_pushed",
  "pull_request_created",
  "ci_pending",
  "ci_failed",
  "remediation_running",
  "ci_passed",
  "merge_blocked",
  "merge_ready",
  "merged",
  "escalated",
  "failed",
  "completed",
];

// The verbatim execution ID of the Dec 29, 2026 production run (166 chars).
const DEC29_EXECUTION_ID =
  "mason:ea5dec85:38758ae7-b752-48:aios-hq/aios-platform:mason/live-test-2026-12-29:mason-create-a-branch-named-mason-live-test-2026:b4af0450-b8da-4186-a067-e9105e047fbf";

// A plan summary at the long end of what grounded planning produces.
const LONG_PLAN_SUMMARY =
  "Grounded plan ready. Context mason-context-0123456789abcdef. Build the smallest safe change inside the existing architecture, reuse the current execution spine, and keep every irreversible step behind the founder approval gate while preserving the full audit trail for later review and rollback.";

const EXTRA_LONG_EXECUTION_ID = `mason:${"x".repeat(600)}`;
const EXTRA_LONG_DETAIL = `free text summary ${"y".repeat(1_000)}`;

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

describe("buildMasonLedgerIdempotencyKey", () => {
  it("passes short keys through verbatim (legacy formats unchanged)", () => {
    expect(buildMasonLedgerIdempotencyKey("exec-1", "policy_evaluated")).toBe("exec-1:policy_evaluated");
    expect(buildMasonLedgerIdempotencyKey("exec-1", "approval_requested")).toBe("exec-1:approval_requested");
    expect(buildMasonLedgerIdempotencyKey("exec-1", "execution_failed_blocked")).toBe("exec-1:execution_failed_blocked");
    expect(buildMasonLedgerIdempotencyKey("exec-1", "execution_failed_health")).toBe("exec-1:execution_failed_health");
    expect(buildMasonLedgerIdempotencyKey("exec-1", "execution_started")).toBe("exec-1:execution_started");
    expect(buildMasonLedgerIdempotencyKey("exec-1", "op_started", "github_create_branch", "0")).toBe(
      "exec-1:op_started:github_create_branch:0",
    );
    expect(buildMasonLedgerIdempotencyKey("exec-1", "op_done", "github_commit_file", "3")).toBe(
      "exec-1:op_done:github_commit_file:3",
    );
    expect(buildMasonLedgerIdempotencyKey("exec-1", "closed_loop_snapshot", "plan_ready", "1", "2")).toBe(
      "exec-1:closed_loop_snapshot:plan_ready:1:2",
    );
  });

  it("keeps every production-runtime and executor key within the cap for an extra-long execution ID", () => {
    const fixedKeys: string[][] = [
      ["policy_evaluated"],
      ["approval_requested"],
      ["execution_failed_blocked"],
      ["execution_failed_health"],
      ["execution_started"],
      ["op_started", "github_open_pull_request", "12"],
      ["op_done", "github_open_pull_request", "12"],
      ["closed_loop_snapshot", "validation_running", "3", "2"],
    ];
    for (const components of fixedKeys) {
      const key = buildMasonLedgerIdempotencyKey(EXTRA_LONG_EXECUTION_ID, ...components);
      expect(key.length).toBeLessThanOrEqual(MASON_LEDGER_IDEMPOTENCY_KEY_MAX);
      expect(key.length).toBeGreaterThanOrEqual(8);
    }
  });

  it("is deterministic and stays unique when over-long keys are digested", () => {
    const a1 = buildMasonLedgerIdempotencyKey(EXTRA_LONG_EXECUTION_ID, "policy_evaluated");
    const a2 = buildMasonLedgerIdempotencyKey(EXTRA_LONG_EXECUTION_ID, "policy_evaluated");
    const b = buildMasonLedgerIdempotencyKey(EXTRA_LONG_EXECUTION_ID, "approval_requested");
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
  });
});

describe("buildMasonClosedLoopIdempotencyKey", () => {
  it("reproduces the Dec 29 failure shape and shows the fixed key fits", () => {
    const legacyKey = `${DEC29_EXECUTION_ID}:closed_loop:plan_ready:${LONG_PLAN_SUMMARY}`;
    expect(legacyKey.length).toBeGreaterThan(MASON_LEDGER_IDEMPOTENCY_KEY_MAX);

    const key = buildMasonClosedLoopIdempotencyKey(DEC29_EXECUTION_ID, "plan_ready", LONG_PLAN_SUMMARY);
    expect(key).toBe(`${DEC29_EXECUTION_ID}:closed_loop:plan_ready`);
    expect(key.length).toBeLessThanOrEqual(MASON_LEDGER_IDEMPOTENCY_KEY_MAX);
  });

  it("never embeds free-text detail in the key, for every state", () => {
    for (const state of ALL_CLOSED_LOOP_STATES) {
      const key = buildMasonClosedLoopIdempotencyKey(DEC29_EXECUTION_ID, state, EXTRA_LONG_DETAIL);
      expect(key.length).toBeLessThanOrEqual(MASON_LEDGER_IDEMPOTENCY_KEY_MAX);
      expect(key).not.toContain("free text summary");
      expect(key).not.toContain("yyyy");
    }
  });

  it("keeps every state's key within the cap for an extra-long execution ID and detail", () => {
    for (const state of ALL_CLOSED_LOOP_STATES) {
      const key = buildMasonClosedLoopIdempotencyKey(EXTRA_LONG_EXECUTION_ID, state, EXTRA_LONG_DETAIL);
      expect(key.length).toBeLessThanOrEqual(MASON_LEDGER_IDEMPOTENCY_KEY_MAX);
      expect(key.length).toBeGreaterThanOrEqual(8);
    }
  });

  it("gives distinct keys to distinct states of the same run", () => {
    const keys = new Set(
      ALL_CLOSED_LOOP_STATES.map((state) => buildMasonClosedLoopIdempotencyKey("exec-1", state, "some detail")),
    );
    expect(keys.size).toBe(ALL_CLOSED_LOOP_STATES.length);
  });

  it("uses the attempt counter — and only the counter — as discriminator for re-appended states", () => {
    expect(buildMasonClosedLoopIdempotencyKey("exec-1", "validation_running")).toBe(
      "exec-1:closed_loop:validation_running",
    );
    expect(buildMasonClosedLoopIdempotencyKey("exec-1", "validation_running", "post_correction_attempt_2")).toBe(
      "exec-1:closed_loop:validation_running:attempt_2",
    );
    expect(buildMasonClosedLoopIdempotencyKey("exec-1", "ci_pending", "post_remediation_attempt_1")).toBe(
      "exec-1:closed_loop:ci_pending:attempt_1",
    );
    expect(buildMasonClosedLoopIdempotencyKey("exec-1", "correction_running", "attempt_3")).toBe(
      "exec-1:closed_loop:correction_running:attempt_3",
    );
    // Distinct attempts must not collide on the unique index.
    expect(buildMasonClosedLoopIdempotencyKey("exec-1", "validation_running", "post_correction_attempt_1")).not.toBe(
      buildMasonClosedLoopIdempotencyKey("exec-1", "validation_running", "post_correction_attempt_2"),
    );
  });

  it("drops non-attempt free text entirely (branch names, SHAs, summaries stay out of the key)", () => {
    expect(buildMasonClosedLoopIdempotencyKey("exec-1", "branch_pushed", `mason/${"b".repeat(200)}`)).toBe(
      "exec-1:closed_loop:branch_pushed",
    );
    expect(buildMasonClosedLoopIdempotencyKey("exec-1", "approval_pending", `Awaiting Founder approval. ${"r".repeat(500)}`)).toBe(
      "exec-1:closed_loop:approval_pending",
    );
    expect(buildMasonClosedLoopIdempotencyKey("exec-1", "failed", `Execution failed: ${"e".repeat(500)}`)).toBe(
      "exec-1:closed_loop:failed",
    );
  });
});

// ---------------------------------------------------------------------------
// Adapter-level regression: drive the real adapters that
// handleMasonEngineeringMessage wires into the closed loop, with the ledger
// module mocked at its boundary.
// ---------------------------------------------------------------------------

const appendLedgerMock = vi.fn();
const capturedInputs: Record<string, unknown>[] = [];

vi.mock("@/lib/harmony/code/mason-ledger", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/harmony/code/mason-ledger")>();
  return {
    ...actual,
    appendMasonLedgerEvent: (input: Record<string, unknown>) => {
      capturedInputs.push(input);
      return appendLedgerMock(input);
    },
    listMasonExecutionTimeline: vi.fn(async () => []),
  };
});

vi.mock("@/lib/julius/mason-retrieval", () => ({
  retrieveMasonExecutionContext: vi.fn(async (input: Record<string, unknown>) => ({
    status: "found",
    context: {
      company_id: (input.context as Record<string, unknown>).company_id,
      user_id: (input.context as Record<string, unknown>).user_id,
      actor_id: "mason",
      execution_id: (input.context as Record<string, unknown>).execution_id,
      correlation_id: (input.context as Record<string, unknown>).correlation_id,
      causation_id: null,
      worker_id: "mason",
      source_type: "mason_runtime",
      source_id: (input.context as Record<string, unknown>).source_id,
      timestamp: new Date().toISOString(),
      trace: (input.context as Record<string, unknown>).trace,
    },
    entries: [],
    degraded: false,
    error: null,
  })),
}));

vi.mock("@/lib/julius/writeback", () => ({
  writeVerifiedJuliusOutcome: vi.fn(async () => ({ status: "written", identity: "id", deduplicated: false })),
}));

const runLoopMock = vi.fn();
vi.mock("@/lib/workforce/mason-closed-loop", () => ({
  runMasonClosedLoopExecution: (...args: unknown[]) => runLoopMock(...args),
}));

vi.mock("@/lib/harmony/code/mason-production-runtime", () => ({
  runMasonProductionRuntime: vi.fn(async () => ({
    status: "completed",
    summary: "runtime completed",
    pullRequestUrl: null,
    previewUrl: null,
    diagnostics: {},
  })),
}));

async function captureAdapters() {
  let adapters: Record<string, (...args: never[]) => Promise<unknown>> | null = null;
  runLoopMock.mockImplementation(async (input: Record<string, unknown>, loopAdapters: never) => {
    adapters = loopAdapters as typeof adapters;
    await (loopAdapters as { runExecution: (i: Record<string, unknown>) => Promise<unknown> }).runExecution({
      ...input,
      plan: { summary: "grounded" },
    });
    return { terminalState: "completed", report: { terminalState: "completed" }, states: [] };
  });
  const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");
  await handleMasonEngineeringMessage({
    userId: "founder-1",
    companyId: "co-1",
    message: "Create branch mason/test and open PR",
    founderApproved: true,
    requesterAuthorization: { role: "admin", verified: true, source: "server_session" },
    requestedOutcome: "create_branch",
    branchName: "mason/test",
    repository: "AIOS-HQ/aios-platform",
  });
  if (!adapters) throw new Error("closed-loop adapters were not captured");
  return adapters;
}

describe("mason-action closed-loop ledger adapters (Round 15)", () => {
  beforeEach(() => {
    appendLedgerMock.mockReset();
    appendLedgerMock.mockResolvedValue({ id: "row-1" });
    capturedInputs.length = 0;
    runLoopMock.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("writes a bounded, detail-free key for plan_ready while the summary keeps the full detail", async () => {
    const adapters = await captureAdapters();
    await adapters.appendLedger({ state: "plan_ready", detail: LONG_PLAN_SUMMARY } as never);

    const written = capturedInputs.at(-1);
    expect(written?.summary).toBe(LONG_PLAN_SUMMARY);
    expect(String(written?.idempotencyKey).length).toBeLessThanOrEqual(MASON_LEDGER_IDEMPOTENCY_KEY_MAX);
    expect(String(written?.idempotencyKey)).toMatch(/:closed_loop:plan_ready$/);
    expect(String(written?.idempotencyKey)).not.toContain("Grounded plan");
  });

  it("keeps approval_pending and failed keys bounded when their details are long runtime summaries", async () => {
    const adapters = await captureAdapters();
    await adapters.appendLedger({ state: "approval_pending", detail: `Awaiting Founder approval. ${"r".repeat(500)}` } as never);
    await adapters.appendLedger({ state: "failed", detail: `Execution failed: ${"e".repeat(500)}` } as never);

    const [approvalWrite, failedWrite] = capturedInputs.slice(-2);
    expect(String(approvalWrite?.idempotencyKey)).toMatch(/:closed_loop:approval_pending$/);
    expect(String(failedWrite?.idempotencyKey)).toMatch(/:closed_loop:failed$/);
    for (const write of [approvalWrite, failedWrite]) {
      expect(String(write?.idempotencyKey).length).toBeLessThanOrEqual(MASON_LEDGER_IDEMPOTENCY_KEY_MAX);
    }
  });

  it("carries the attempt discriminator for force-re-appended states", async () => {
    const adapters = await captureAdapters();
    await adapters.appendLedger({ state: "validation_running", detail: "post_correction_attempt_2" } as never);
    expect(String(capturedInputs.at(-1)?.idempotencyKey)).toMatch(/:closed_loop:validation_running:attempt_2$/);
  });

  it("logs and continues when the ledger insert fails (returns null) instead of throwing", async () => {
    appendLedgerMock.mockResolvedValue(null);
    const adapters = await captureAdapters();

    await expect(adapters.appendLedger({ state: "plan_ready", detail: LONG_PLAN_SUMMARY } as never)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("plan_ready"));
  });
});
