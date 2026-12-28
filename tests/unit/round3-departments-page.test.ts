import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Round-3 defect #3 — /harmony/departments returned 404 "Page not
 * found": the departments route had a [id] detail page but no index
 * page. The index now exists, follows the sibling index conventions
 * (Objectives/Companies), and its strings exist in both locales.
 */

const pagePath = "src/app/(app)/harmony/departments/page.tsx";

describe("departments index page (defect #3)", () => {
  it("exists and lists the owner's departments grouped by company", () => {
    expect(fs.existsSync(path.join(process.cwd(), pagePath))).toBe(true);
    const page = fs.readFileSync(path.join(process.cwd(), pagePath), "utf8");
    expect(page).toContain("listDepartments()");
    expect(page).toContain("listCompanies()");
    expect(page).toContain("resolvePrimaryCompanyId()");
    expect(page).toContain("`/harmony/departments/${d.id}`");
    expect(page).toContain("EmptyState");
  });

  it("has a loading skeleton like the sibling index pages", () => {
    expect(
      fs.existsSync(
        path.join(process.cwd(), "src/app/(app)/harmony/departments/loading.tsx"),
      ),
    ).toBe(true);
  });

  it("defines its strings in both locales (os.departments)", () => {
    const en = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "messages/en.json"), "utf8"),
    );
    const es = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "messages/es.json"), "utf8"),
    );
    for (const messages of [en, es]) {
      const d = messages.os.departments;
      expect(typeof d.title).toBe("string");
      expect(typeof d.subtitle).toBe("string");
      expect(typeof d.noDescription).toBe("string");
      expect(typeof d.unknownCompany).toBe("string");
      expect(typeof d.emptyAction).toBe("string");
      expect(typeof d.empty.title).toBe("string");
      expect(typeof d.empty.description).toBe("string");
    }
  });
});
