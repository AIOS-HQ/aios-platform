import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MasonExecutionLedgerEvent } from "@/lib/harmony/code/mason-ledger";

/**
 * Round 18 — the ledger completeness check at the handler seam (§1.5).
 *
 * The real handler runs with the closed loop and the ledger reads
 * doubled: the loop is driven to a "completed" terminal state with the
 * production runtime invoked, and the timeline read returns crafted
 * ledger rows. A run whose ledger lacks its terminal record must come
 * back flagged evidence-incomplete in the diagnostics AND in its
 * summary — never silently passed as a clean success — and the verdict
 * itself must be written back to the ledger.
 */

const runLoopMock = vi.fn();
const appendLedgerMock = vi.fn(async () => true);
const timelineMock = vi.fn(async () => [] as MasonExecutionLedgerEvent[]);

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

vi.mock("@/lib/workforce/mason-closed-loop", () => ({
  runMasonClosedLoopExecution: (...args: unknown[]) => runLoopMock(...args),
}));

vi.mock("@/lib/harmony/code/mason-production-runtime", () => ({
  runMasonProductionRuntime: vi.fn(async () => ({
    status: "completed",
    summary: "runtime completed",
    pullRequestUrl: "https://github.com/AIOS-HQ/aios-platform/pull/777",
    previewUrl: null,
    executionId: "exec-completeness",
    branch: "mason/completeness",
    commitSha: "sha-777",
    pullRequestNumber: 777,
    validationMode: "external_ci",
    diagnostics: {},
  })),
}));

vi.mock("@/lib/harmony/code/mason-ledger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/harmony/code/mason-ledger")>();
  return {
    ...actual,
    appendMasonLedgerEvent: (...args: unknown[]) => appendLedgerMock(...(args as [])),
    listMasonExecutionTimeline: (...args: unknown[]) => timelineMock(...(args as [])),
  };
});

vi.mock("@/lib/workforce/autonomy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workforce/autonomy")>();
  return {
    ...actual,
    assertMasonExecutionAllowed: vi.fn(async () => ({ allowed: true as const })),
    recordMasonExecutionHalt: vi.fn(async () => undefined),
  };
});

function ledgerEvent(partial: Partial<MasonExecutionLedgerEvent>): MasonExecutionLedgerEvent {
  return {
    id: "evt",
    execution_id: "exec-completeness",
    user_id: "founder-1",
    company_id: "co-1",
    event_type: "execution_started",
    runtime_state: null,
    operation_type: "intake",
    causation_id: null,
    result_status: null,
    failure_classification: null,
    summary: null,
    metadata: {},
    idempotency_key: "key",
    created_at: "2026-12-30T00:00:00.000Z",
    ...partial,
  } as MasonExecutionLedgerEvent;
}

function completeTimeline(): MasonExecutionLedgerEvent[] {
  return [
    ledgerEvent({ event_type: "intake_received", runtime_state: "objective_received", operation_type: "intake" }),
    ledgerEvent({ event_type: "policy_evaluated", runtime_state: "policy_evaluated", operation_type: "policy_evaluation" }),
    ledgerEvent({ event_type: "execution_started", runtime_state: "execution_started", operation_type: "mason_closed_loop", metadata: { state: "execution_started" } }),
    ledgerEvent({ event_type: "execution_completed", runtime_state: "completed", operation_type: "mason_closed_loop", metadata: { state: "completed" } }),
  ];
}

async function runHandler() {
  const { handleMasonEngineeringMessage } = await import("@/lib/workforce/mason-action");
  return handleMasonEngineeringMessage({
    userId: "founder-1",
    companyId: "co-1",
    message: "Create branch mason/completeness and open PR",
    founderApproved: true,
    requesterAuthorization: { role: "admin", verified: true, source: "server_session" },
    requestedOutcome: "create_branch",
    branchName: "mason/completeness",
    repository: "AIOS-HQ/aios-platform",
  });
}

describe("Round 18 — handler ledger completeness check", () => {
  beforeEach(() => {
    runLoopMock.mockReset();
    appendLedgerMock.mockClear();
    timelineMock.mockReset();
    runLoopMock.mockImplementation(async (input: unknown, adapters: { runExecution: (arg: unknown) => Promise<unknown> }) => {
      await adapters.runExecution({ ...(input as object), plan: { summary: "grounded" } });
      return {
        terminalState: "completed",
        report: { terminalState: "completed" },
        states: [{ state: "execution_started" }, { state: "completed" }],
      };
    });
  });

  it("a complete ledger passes the check and is recorded as such", async () => {
    timelineMock.mockResolvedValue(completeTimeline());
    const result = await runHandler();
    expect(result.status).toBe("completed");
    expect(result.diagnostics?.ledgerCompleteness).toMatchObject({ complete: true, missing: [] });
    expect(result.summary).not.toContain("evidence incomplete");
    const verdictWrites = appendLedgerMock.mock.calls
      .map((call) => call[0] as { operationType?: string; metadata?: Record<string, unknown> })
      .filter((event) => event.operationType === "mason_ledger_completeness");
    expect(verdictWrites).toHaveLength(1);
    expect(verdictWrites[0].metadata).toMatchObject({ evidenceComplete: true });
  });

  it("a run missing its terminal ledger record is flagged evidence-incomplete, never silently passed", async () => {
    timelineMock.mockResolvedValue(completeTimeline().slice(0, -1));
    const result = await runHandler();
    // The work itself completed; the EVIDENCE did not close. The status
    // stays honest about the work, the report carries the flag.
    expect(result.status).toBe("completed");
    expect(result.diagnostics?.ledgerCompleteness).toMatchObject({
      complete: false,
      missing: ["terminal"],
      terminalRecordPresent: false,
    });
    expect(result.summary).toContain("evidence incomplete");
    expect(result.summary).toContain("terminal");
    const verdictWrites = appendLedgerMock.mock.calls
      .map((call) => call[0] as { operationType?: string; metadata?: Record<string, unknown>; failureClassification?: string | null })
      .filter((event) => event.operationType === "mason_ledger_completeness");
    expect(verdictWrites).toHaveLength(1);
    expect(verdictWrites[0].metadata).toMatchObject({ evidenceComplete: false, missingLedgerStages: ["terminal"] });
    expect(verdictWrites[0].failureClassification).toBe("ledger_evidence_incomplete");
  });
});
