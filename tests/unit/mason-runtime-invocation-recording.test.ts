import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecutionResult } from "@/lib/harmony/autonomy/types";

/**
 * Runtime-invocation fix, recording companion (fix 2): execution_results.
 * execution_id is UNIQUE. When a recoverable failure is re-dispatched, the
 * new outcome must supersede the stale row for that execution — previously
 * recordExecutionResult used a plain insert, so the second recording failed
 * on the unique constraint (silently, by design) and the audit trail kept
 * pointing at the old failed outcome.
 */

const harness = vi.hoisted(() => {
  const store = new Map<string, Record<string, unknown>>();
  const upsertCalls: Array<{ row: Record<string, unknown>; options: unknown }> = [];

  function buildClient() {
    return {
      from: (_table: string) => {
        const filters: Record<string, unknown> = {};
        let pending: Record<string, unknown> | null = null;
        const builder = {
          upsert: (row: Record<string, unknown>, options: unknown) => {
            upsertCalls.push({ row, options });
            pending = { ...row };
            store.set(String(row.execution_id), pending);
            return builder;
          },
          insert: () => {
            throw new Error("plain insert must not be used for execution_results");
          },
          select: () => builder,
          eq: (key: string, value: unknown) => {
            filters[key] = value;
            return builder;
          },
          single: async () => ({ data: pending, error: null }),
          maybeSingle: async () => {
            for (const row of store.values()) {
              if (Object.entries(filters).every(([k, v]) => row[k] === v)) {
                return { data: row, error: null };
              }
            }
            return { data: null, error: null };
          },
        };
        return builder;
      },
    };
  }

  return { store, upsertCalls, buildClient };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => harness.buildClient()),
}));

vi.mock("@/lib/event-mesh/workforce-client", () => ({
  createWorkforceClient: vi.fn(async () => harness.buildClient()),
}));

function result(overrides: Partial<ExecutionResult> = {}): ExecutionResult {
  return {
    execution_id: "exec-supersede-1",
    request_id: "req-1",
    correlation_id: "corr-1",
    agent: "mason",
    domain: "engineering",
    action: "open_pull_request",
    status: "failed",
    required_approval: true,
    approval_id: "approval-resume-1",
    error: {
      code: "resume_exception",
      message: "mason_production_runtime_not_invoked",
      recoverable: true,
    },
    created_at: "2026-12-29T22:15:00.000Z",
    expires_at: "2027-03-29T22:15:00.000Z",
    emitted_to: ["activity_feed", "review_queue"],
    ...overrides,
  };
}

describe("recordExecutionResult supersedes the prior row for an execution (fix 2)", () => {
  beforeEach(() => {
    harness.store.clear();
    harness.upsertCalls.length = 0;
  });

  it("upserts on the execution_id unique column", async () => {
    const { recordExecutionResult } = await import("@/lib/harmony/autonomy/data-access");

    const recorded = await recordExecutionResult("user-1", "company-1", result());

    expect(recorded?.status).toBe("failed");
    expect(harness.upsertCalls).toHaveLength(1);
    expect(harness.upsertCalls[0]?.options).toEqual({ onConflict: "execution_id" });
    expect(harness.upsertCalls[0]?.row).toMatchObject({
      user_id: "user-1",
      company_id: "company-1",
      execution_id: "exec-supersede-1",
      status: "failed",
    });
  });

  it("a second result for the same execution_id replaces the first", async () => {
    const { recordExecutionResult, findExecutionResultByExecutionId } = await import(
      "@/lib/harmony/autonomy/data-access"
    );

    await recordExecutionResult("user-1", "company-1", result());
    const second = await recordExecutionResult(
      "user-1",
      "company-1",
      result({
        status: "completed",
        error: undefined,
        completed_at: "2026-12-29T22:40:00.000Z",
        created_at: "2026-12-29T22:40:00.000Z",
        result_data: { summary: "PR opened" },
      }),
    );

    expect(second?.status).toBe("completed");
    expect(harness.store.size).toBe(1);

    // Base + CI gate + audit fix round: the superseding write carries the
    // cleared error as an explicit null in the upsert payload. The real
    // Supabase client serializes with JSON.stringify, which drops
    // undefined keys — an omitted error column would leave the prior
    // attempt's error in place on conflict (the Dec 29 stale-error row).
    expect(harness.upsertCalls[1]?.row.error).toBeNull();

    const stored = await findExecutionResultByExecutionId("user-1", "company-1", "exec-supersede-1");
    expect(stored?.status).toBe("completed");
    expect(stored?.error).toBeNull();
    expect(stored?.result_data).toEqual({ summary: "PR opened" });
  });
});
