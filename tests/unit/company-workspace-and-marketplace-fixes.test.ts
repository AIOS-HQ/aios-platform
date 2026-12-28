import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CUSTOMER_HARMONY_PREFIXES,
  isCompanyGatedHarmonyPath,
  isCompanyWorkspacePath,
  isFounderHarmonyPath,
  sectionsForAudience,
} from "@/components/app/nav-config";
import { detailHrefForItem, toDisplayItem } from "@/lib/marketplace/storefront";
import type { MarketplaceItem } from "@/lib/marketplace/types";

function readSource(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

function readJson(rel: string): Record<string, unknown> {
  return JSON.parse(readSource(rel)) as Record<string, unknown>;
}

function flattenKeys(obj: unknown, prefix = ""): string[] {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [prefix];
  return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? flattenKeys(v, `${prefix}${k}.`)
      : [`${prefix}${k}`],
  );
}

describe("company creation reachability (defect #6)", () => {
  it("keeps the Company Builder and Companies routes customer-reachable", () => {
    expect(CUSTOMER_HARMONY_PREFIXES).toContain("/harmony/build");
    expect(CUSTOMER_HARMONY_PREFIXES).toContain("/harmony/companies");
    expect(isFounderHarmonyPath("/harmony/build")).toBe(false);
    expect(isFounderHarmonyPath("/harmony/companies")).toBe(false);
    expect(isFounderHarmonyPath("/harmony/companies/acme-co")).toBe(false);
  });

  it("wires the builder's deploy step to the deploy server action", () => {
    const builder = readSource("src/components/company-builder/company-builder.tsx");
    expect(builder).toContain("deployCompanyFromTemplate");
    expect(builder).toContain("DeploymentExperience");
  });

  it("renders the company switcher for every user, not just founders", () => {
    const shell = readSource("src/components/app/app-shell.tsx");
    expect(shell).toContain("<CompanySwitcher companies={companies} selectedCompanyId={activeCompanyId} />");
    expect(shell).not.toContain("isFounder && <CompanySwitcher");
  });
});

describe("company gate (defects #4 + #6 addendum)", () => {
  const gated = [
    "/harmony/workforce",
    "/harmony/workforce/atlas",
    "/harmony/content",
    "/harmony/comms",
    "/harmony/social",
    "/harmony/autonomy",
    "/harmony/code",
    "/harmony/developer",
    "/harmony/executive",
    "/harmony/oversight",
    "/harmony/briefing",
  ];

  it("classifies the company-scoped sections as company-gated", () => {
    for (const p of gated) expect(isCompanyGatedHarmonyPath(p)).toBe(true);
    expect(isCompanyGatedHarmonyPath("/harmony/personal")).toBe(false);
    expect(isCompanyGatedHarmonyPath("/harmony/marketplace")).toBe(false);
    expect(isCompanyGatedHarmonyPath("/harmony/operator")).toBe(false);
  });

  it("opens the workspace sections to company owners but keeps the Developer Platform admin-only", () => {
    for (const p of gated.filter((p) => p !== "/harmony/developer")) {
      expect(isCompanyWorkspacePath(p)).toBe(true);
    }
    expect(isCompanyWorkspacePath("/harmony/developer")).toBe(false);
    expect(isCompanyWorkspacePath("/harmony/personal")).toBe(false);
  });

  it("keeps the gated sections out of the customer prefixes so the template gate still applies", () => {
    for (const p of ["/harmony/workforce", "/harmony/content", "/harmony/code", "/harmony/briefing"]) {
      expect(CUSTOMER_HARMONY_PREFIXES).not.toContain(p);
      expect(isFounderHarmonyPath(p)).toBe(true);
    }
  });

  it("renders the explicit no-company panel from the Harmony template", () => {
    const template = readSource("src/app/(app)/harmony/template.tsx");
    expect(template).toContain("NoCompanyGate");
    expect(template).toContain("isCompanyWorkspacePath");
    expect(template).toContain('redirect("/harmony/personal")');
    const gate = readSource("src/components/harmony/no-company-gate.tsx");
    expect(gate).toContain('href="/harmony/build"');
  });

  it("shows the Business nav section only to customers who own a company", () => {
    const withCompany = sectionsForAudience(false, true);
    const business = withCompany.find((s) => s.titleKey === "business");
    expect(business).toBeDefined();
    const hrefs = business?.items.map((i) => i.href) ?? [];
    expect(hrefs).toContain("/harmony/workforce");
    expect(hrefs).toContain("/harmony/companies");
    expect(hrefs).toContain("/harmony/briefing");

    const withoutCompany = sectionsForAudience(false);
    expect(withoutCompany.find((s) => s.titleKey === "business")).toBeUndefined();
    // Founders are unchanged even if they own companies.
    expect(sectionsForAudience(true, true).find((s) => s.titleKey === "business")).toBeUndefined();
  });
});

function item(overrides: Partial<MarketplaceItem>): MarketplaceItem {
  return {
    id: overrides.id ?? "item-1",
    kind: overrides.kind ?? "skill",
    slug: overrides.slug ?? "item-1",
    name: overrides.name ?? "Item 1",
    description: overrides.description ?? "Description",
    publisherId: overrides.publisherId ?? "publisher-1",
    visibility: overrides.visibility ?? "marketplace_public",
    verification: overrides.verification ?? "verified",
    versions: overrides.versions ?? [
      { version: "1.0.0", createdAt: "2026-07-01T00:00:00.000Z", dependencies: [], yanked: false },
    ],
    ratings: overrides.ratings ?? [],
    tags: overrides.tags ?? [],
    createdAt: overrides.createdAt ?? "2026-07-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-07-01T00:00:00.000Z",
  };
}

describe("pack detail pages (defect #1)", () => {
  it("routes every pack kind to the packs detail page", () => {
    for (const kind of ["connector", "workflow", "dashboard", "industry", "branding_pack", "knowledge_pack", "founder_pack"] as const) {
      const it = item({ kind, slug: `${kind}-pack` });
      expect(detailHrefForItem(it)).toBe(`/harmony/marketplace/packs/${kind}-pack`);
      expect(toDisplayItem(it).detailHref).toBe(`/harmony/marketplace/packs/${kind}-pack`);
    }
  });

  it("keeps worker routing and leaves non-detail kinds unrouted", () => {
    expect(detailHrefForItem(item({ kind: "workforce", slug: "worker-atlas" }))).toBe(
      "/harmony/marketplace/workers/atlas",
    );
    expect(detailHrefForItem(item({ kind: "skill", slug: "skill-x" }))).toBeUndefined();
    expect(detailHrefForItem(item({ kind: "department", slug: "dept-x" }))).toBeUndefined();
  });

  it("has the packs detail route on disk", () => {
    expect(
      fs.existsSync(path.join(process.cwd(), "src/app/(app)/harmony/marketplace/packs/[key]/page.tsx")),
    ).toBe(true);
  });
});

describe("settings/integrations i18n (defect #5)", () => {
  it("keeps the integrations feature catalogs in EN/ES parity with the keys the settings page uses", () => {
    const en = readJson("messages/integrations/en.json");
    const es = readJson("messages/integrations/es.json");
    expect(flattenKeys(en).sort()).toEqual(flattenKeys(es).sort());

    const ns = (en.integrations ?? {}) as Record<string, unknown>;
    const status = ns.status as Record<string, unknown>;
    const actions = ns.actions as Record<string, unknown>;
    const categories = ns.categories as Record<string, unknown>;
    const providers = ns.providers as Record<string, unknown>;
    expect(status.active).toBeTypeOf("string");
    expect(actions.connect).toBeTypeOf("string");
    expect(actions.disconnect).toBeTypeOf("string");
    expect(actions.error).toBeTypeOf("string");
    expect(ns.note).toBeTypeOf("string");
    for (const cat of ["ai", "productivity", "communication", "social"]) {
      expect(categories[cat]).toBeTypeOf("string");
    }
    for (const id of ["openai", "google_calendar", "gmail", "youtube", "linkedin", "tiktok"]) {
      expect(providers[id]).toBeTypeOf("string");
    }
  });

  it("covers the connections categories and diagnostics items the settings pages render", () => {
    for (const locale of ["en", "es"] as const) {
      const pages = readJson(`messages/pages/${locale}.json`);
      const connections = pages.connections as { categories: Record<string, unknown> };
      for (const cat of ["ai", "business", "storage", "office_devices"]) {
        expect(connections.categories[cat]).toBeTypeOf("string");
      }
      const diagnostics = pages.diagnostics as {
        production: { items: Record<string, unknown> };
      };
      for (const id of ["integration_youtube_foundation", "integration_linkedin_publisher", "integration_x_publisher"]) {
        expect(diagnostics.production.items[id]).toBeTypeOf("string");
      }
    }
  });

  it("has the companyGate strings in both base locales", () => {
    for (const locale of ["en", "es"] as const) {
      const base = readJson(`messages/${locale}.json`);
      const gate = base.companyGate as Record<string, unknown>;
      expect(gate.title).toBeTypeOf("string");
      expect(gate.description).toBeTypeOf("string");
      expect(gate.cta).toBeTypeOf("string");
      expect(gate.back).toBeTypeOf("string");
      const nav = base.nav as { sections: Record<string, unknown> };
      expect(nav.sections.business).toBeTypeOf("string");
    }
  });
});
