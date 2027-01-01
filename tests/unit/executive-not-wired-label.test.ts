import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeFinancialSnapshot,
  isFinancialSnapshotEmpty,
} from "@/lib/ledger/metrics";

/**
 * Audit remediation item 5 (2027-01-01): the Executive page rendered
 * ARR/MRR/burn/runway/NRR as "—" forever, because the snapshot is a
 * pure calculator over the envelope's financialContext and NOTHING in
 * the product writes that JSONB. An all-null snapshot means "not yet
 * wired", not zero — the page now labels it as such. These tests pin
 * the emptiness predicate and the page wiring.
 */
describe("isFinancialSnapshotEmpty", () => {
  it("treats a missing snapshot as empty", () => {
    expect(isFinancialSnapshotEmpty(null)).toBe(true);
    expect(isFinancialSnapshotEmpty(undefined)).toBe(true);
  });

  it("treats a snapshot computed from no inputs as empty", () => {
    expect(isFinancialSnapshotEmpty(computeFinancialSnapshot({}))).toBe(true);
  });

  it("treats a snapshot with any single figure as wired", () => {
    expect(isFinancialSnapshotEmpty(computeFinancialSnapshot({ mrr: 4900 }))).toBe(false);
    expect(isFinancialSnapshotEmpty(computeFinancialSnapshot({ cashOnHand: 12000 }))).toBe(false);
    expect(
      isFinancialSnapshotEmpty({
        ...computeFinancialSnapshot({}),
        profitable: true,
      }),
    ).toBe(false);
  });
});

describe("executive page honest labeling", () => {
  const page = readFileSync(
    resolve(process.cwd(), "src/app/(app)/harmony/executive/page.tsx"),
    "utf8",
  );

  it("gates the KPI grid on the emptiness predicate", () => {
    expect(page).toContain("isFinancialSnapshotEmpty(snap)");
    expect(page).toContain("finEmpty ? (");
  });

  it("shows the not-yet-wired explanation instead of dashes", () => {
    expect(page).toContain("Financials not yet wired");
    expect(page).toContain("nothing writes to it yet");
  });

  it("annotates the twin department count when the envelope is unpopulated", () => {
    expect(page).toContain("envelopeDepartmentsEmpty");
    expect(page).toContain(
      "Departments are counted from the Company Context Envelope, which has not been",
    );
    expect(page).toContain("does not reflect the departments shown on the");
  });
});
