import { describe, expect, it } from "vitest";
import {
  groupCompaniesForDisplay,
  normalizeCompanyDomain,
} from "@/lib/data/os/companies";
import type { Company } from "@/types/database";

/**
 * Round-3 defect #1 — the Companies page rendered its header + "New
 * company" button over a permanently empty list area for an owner whose
 * company row carried a domain outside the three known literals (e.g.
 * undefined, from a companies table that predates the domain column):
 * the page grouped strictly by DOMAINS and silently dropped the row,
 * while the non-empty list suppressed the empty state.
 */

function company(overrides: Partial<Company>): Company {
  return {
    id: overrides.id ?? "c1",
    user_id: "u1",
    name: overrides.name ?? "Test Media Co",
    slug: overrides.slug ?? "test-media-co",
    description: null,
    domain: overrides.domain ?? "business",
    status: "active",
    color: null,
    position: 0,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("normalizeCompanyDomain", () => {
  it("keeps the three known domains", () => {
    expect(normalizeCompanyDomain("business")).toBe("business");
    expect(normalizeCompanyDomain("household")).toBe("household");
    expect(normalizeCompanyDomain("personal")).toBe("personal");
  });

  it("falls back to the schema default for missing or unknown values", () => {
    expect(normalizeCompanyDomain(undefined)).toBe("business");
    expect(normalizeCompanyDomain(null)).toBe("business");
    expect(normalizeCompanyDomain("")).toBe("business");
    expect(normalizeCompanyDomain("enterprise")).toBe("business");
  });
});

describe("groupCompaniesForDisplay", () => {
  it("renders every company exactly once, including unknown domains", () => {
    const companies = [
      company({ id: "c1", domain: "business" }),
      company({ id: "c2", domain: "personal" }),
      // A row whose domain survived neither the schema nor normalization
      // must still land somewhere visible — never silently dropped.
      company({ id: "c3", domain: "legacy" as Company["domain"] }),
      company({ id: "c4", domain: undefined as unknown as Company["domain"] }),
    ];
    const groups = groupCompaniesForDisplay(companies);
    const renderedIds = groups.flatMap((g) => g.companies.map((c) => c.id));
    expect(renderedIds.sort()).toEqual(["c1", "c2", "c3", "c4"]);
    const fallback = groups.find((g) => g.domain === null);
    expect(fallback?.companies.map((c) => c.id).sort()).toEqual(["c3", "c4"]);
  });

  it("orders known groups by DOMAINS order", () => {
    const groups = groupCompaniesForDisplay([
      company({ id: "c1", domain: "personal" }),
      company({ id: "c2", domain: "business" }),
    ]);
    expect(groups.map((g) => g.domain)).toEqual(["business", "personal"]);
  });

  it("returns no groups for an empty list (page shows its empty state)", () => {
    expect(groupCompaniesForDisplay([])).toEqual([]);
  });
});
