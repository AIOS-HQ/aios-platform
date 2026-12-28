import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pickSwitcherCompany } from "@/lib/company/switcher-state";
import { classifyMasonMessage } from "@/lib/workforce/mason-intent";
import { buildCollections } from "@/lib/marketplace/collections";
import {
  composeStorefrontViewModel,
  resolvePackContents,
  type StorefrontContext,
} from "@/lib/marketplace/storefront";
import {
  isCompanyWorkspacePath,
  isOperatorOnlyHarmonyPath,
} from "@/components/app/nav-config";
import type { Catalog, MarketplaceItem } from "@/lib/marketplace/types";

function readSource(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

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

describe("company switcher persistence (defect #2)", () => {
  const companies = [
    { id: "c1", name: "First Co", slug: "first-co" },
    { id: "c2", name: "Test Media Co", slug: "test-media-co" },
  ];

  it("keeps the selected company on pages outside /harmony/companies/[slug]", () => {
    // The live defect: selection made on the company page reverted to
    // "All companies" everywhere else because the label came from the URL.
    expect(pickSwitcherCompany(companies, undefined, "c2")?.name).toBe("Test Media Co");
    expect(pickSwitcherCompany(companies, undefined, null)).toBeNull();
  });

  it("lets the URL win on the company page itself", () => {
    expect(pickSwitcherCompany(companies, "first-co", "c2")?.id).toBe("c1");
    expect(pickSwitcherCompany(companies, "test-media-co", null)?.id).toBe("c2");
  });

  it("ignores a stale selection for a company the user no longer has", () => {
    expect(pickSwitcherCompany(companies, undefined, "gone")).toBeNull();
  });

  it("wires ONE mechanism: cookie preference -> server resolution -> switcher label", () => {
    const wiring = readSource("src/lib/julius/wiring.ts");
    expect(wiring).toContain("getActiveCompanyPreference");
    const actions = readSource("src/lib/harmony/os/company-actions.ts");
    expect(actions).toContain("export async function setActiveCompany");
    expect(actions).toContain("ACTIVE_COMPANY_COOKIE");
    const layout = readSource("src/app/(app)/layout.tsx");
    expect(layout).toContain("activeCompanyId={activeCompanyId}");
    const switcher = readSource("src/components/harmony/os/company-switcher.tsx");
    expect(switcher).toContain("setActiveCompany");
    expect(switcher).toContain("pickSwitcherCompany");
  });
});

describe("Mason chat intent (defect #3)", () => {
  it("answers a plain code-writing ask in conversation, not the engineering path", () => {
    // The exact live probe that produced the red error.
    expect(classifyMasonMessage("Write a TypeScript debounce function. Code only.")).toBe("conversation");
    expect(classifyMasonMessage("Write code that reverses a string")).toBe("conversation");
    expect(classifyMasonMessage("How would you structure a rate limiter?")).toBe("conversation");
  });

  it("keeps genuine execution requests on the gated engineering path", () => {
    expect(classifyMasonMessage("Deploy to production")).toBe("execution");
    expect(classifyMasonMessage("Create a branch and open a PR with the fix")).toBe("execution");
    expect(classifyMasonMessage("Edit the file src/lib/payments.ts to add logging")).toBe("execution");
    expect(classifyMasonMessage("Commit the changes and merge the branch")).toBe("execution");
    // Imperative work orders to the engineering agent stay execution too.
    expect(classifyMasonMessage("Ship a safe fix")).toBe("execution");
    expect(classifyMasonMessage("Run Mason objective")).toBe("execution");
    expect(classifyMasonMessage("Implement a risky change")).toBe("execution");
  });

  it("keeps status/explain turns read-only", () => {
    expect(classifyMasonMessage("What is the status of the runtime?")).toBe("read_only");
    expect(classifyMasonMessage("Explain the deployment pipeline, do not execute anything")).toBe("read_only");
  });

  it("routes the Mason action through the conversation lane for non-execution turns", () => {
    const actions = readSource("src/lib/workforce/chat-actions.ts");
    expect(actions).toContain("classifyMasonMessage");
    expect(actions).toContain("isMasonExecutionRequest");
    // The conversation lane calls the same chat path as the other agents.
    const masonBlock = actions.slice(actions.indexOf('if (agent === "mason")'));
    expect(masonBlock).toContain("sendAgentChat");
    expect(masonBlock.indexOf("sendAgentChat")).toBeLessThan(
      masonBlock.indexOf("handleMasonEngineeringMessage"),
    );
  });
});

describe("marketplace collections (defect #4)", () => {
  // Production-shaped catalog: public items (some unverified), no ratings,
  // no installs, timestamps months old, profile signal without an industry.
  const catalog: Catalog = {
    w1: item({ id: "w1", kind: "workforce", slug: "worker-auditor", name: "Auditor" }),
    w2: item({ id: "w2", kind: "workforce", slug: "worker-catalyst", name: "Catalyst" }),
    s1: item({ id: "s1", kind: "skill", slug: "skill-seo", name: "SEO", verification: "unverified" }),
    c1: item({ id: "c1", kind: "connector", slug: "conn-youtube", name: "YouTube", verification: "unverified" }),
    d1: item({ id: "d1", kind: "dashboard", slug: "dash-kpi", name: "KPI Board" }),
  };
  const signal = { industry: null, companyType: null, tags: [], installedItemIds: [] };

  it("builds at least three named collections with items from the live-shaped catalog", () => {
    const collections = buildCollections({ catalog, signal, installCounts: {}, now: Date.parse("2026-12-28T00:00:00Z") });
    expect(collections.length).toBeGreaterThanOrEqual(3);
    const slugs = collections.map((c) => c.slug);
    expect(slugs).toContain("ai-recommended");
    expect(slugs).toContain("new-releases");
    expect(slugs).toContain("recently-updated");
    for (const c of collections) {
      expect(c.label.length).toBeGreaterThan(0);
      expect(c.items.length).toBeGreaterThan(0);
    }
  });

  it("flows into the storefront view model the marketplace page renders", () => {
    const context: StorefrontContext = {
      catalog,
      signal,
      installedIds: new Set(),
      installCounts: {},
    };
    const vm = composeStorefrontViewModel(context);
    expect(vm.summary.collections).toBe(vm.collections.length);
    expect(vm.collections.length).toBeGreaterThanOrEqual(3);
  });

  it("renders the collections as a named group on the marketplace page (and /collections no longer 404s)", () => {
    const page = readSource("src/app/(app)/harmony/marketplace/page.tsx");
    // Round 3: the block was extracted into the dedicated
    // MarketplaceCollections component (render-level coverage lives in
    // round3-collections-render.test.ts); the page composes it with the
    // collection sections, and the component owns the named group
    // heading + per-collection sections.
    expect(page).toContain("MarketplaceCollections");
    expect(page).toContain("sections={collectionSections}");
    const component = readSource("src/components/marketplace/marketplace-collections.tsx");
    expect(component).toContain('t("collections.title")');
    expect(component).toContain("sections.map");
    expect(component).toContain("collection.label");
    expect(
      fs.existsSync(path.join(process.cwd(), "src/app/(app)/harmony/marketplace/collections/page.tsx")),
    ).toBe(true);
  });
});

describe("pack contents resolution (defect #6)", () => {
  const dep = { id: "dep-1", kind: "connector" as const, slug: "conn-google", name: "Google Connector" };
  const catalog: Catalog = { "dep-1": item(dep) };

  it("finds dependencies recorded on an earlier version when the latest has none", () => {
    const pack = item({
      id: "pack-1",
      kind: "connector",
      slug: "cpack-google-workspace",
      name: "Google Workspace Pack",
      versions: [
        { version: "2.0.0", createdAt: "2026-08-02T00:00:00.000Z", dependencies: [], yanked: false },
        {
          version: "1.0.0",
          createdAt: "2026-07-01T00:00:00.000Z",
          dependencies: [{ itemId: "dep-1", kind: "connector", range: "^1.0.0" }],
          yanked: false,
        },
      ],
    });
    const contents = resolvePackContents(pack, catalog);
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ id: "dep-1", name: "Google Connector", range: "^1.0.0" });
  });

  it("resolves slug-keyed and bare-string dependency references", () => {
    const pack = item({
      id: "pack-2",
      kind: "workflow",
      slug: "wpack-x",
      versions: [
        {
          version: "1.0.0",
          createdAt: "2026-07-01T00:00:00.000Z",
          // Stored shapes seen in the wild: slug-keyed objects, bare strings.
          dependencies: [
            { itemId: "conn-google", kind: "connector", range: "^1.0.0" },
            "dep-1",
          ] as unknown as MarketplaceItem["versions"][number]["dependencies"],
          yanked: false,
        },
      ],
    });
    const contents = resolvePackContents(pack, catalog);
    // Both references resolve to the same catalog item — listed once.
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ id: "dep-1", name: "Google Connector" });
  });

  it("returns an empty list only when no version carries dependencies", () => {
    const pack = item({ id: "pack-3", kind: "dashboard", slug: "dpack-none" });
    expect(resolvePackContents(pack, catalog)).toEqual([]);
  });
});

describe("content board drafts (defect #5)", () => {
  it("opens board work items in the standard work dialog (where the draft text lives)", () => {
    const page = readSource("src/app/(app)/harmony/content/page.tsx");
    expect(page).toContain("WorkDialog");
    expect(page).toContain("workItem={w}");
    expect(page).toContain("listProjects");
  });
});

describe("developer gate panel (defect #7)", () => {
  it("classifies the Developer Platform as operator-only, not company workspace", () => {
    expect(isOperatorOnlyHarmonyPath("/harmony/developer")).toBe(true);
    expect(isCompanyWorkspacePath("/harmony/developer")).toBe(false);
    expect(isOperatorOnlyHarmonyPath("/harmony/content")).toBe(false);
  });

  it("renders the explicit operator-only panel from the Harmony template", () => {
    const template = readSource("src/app/(app)/harmony/template.tsx");
    expect(template).toContain("OperatorOnlyGate");
    expect(template).toContain("isOperatorOnlyHarmonyPath");
    const gate = readSource("src/components/harmony/operator-only-gate.tsx");
    expect(gate).toContain("operatorGate");
  });

  it("has the operatorGate strings in both base locales", () => {
    for (const locale of ["en", "es"] as const) {
      const base = JSON.parse(readSource(`messages/${locale}.json`)) as Record<string, unknown>;
      const gate = base.operatorGate as Record<string, unknown>;
      expect(gate.title).toBeTypeOf("string");
      expect(gate.description).toBeTypeOf("string");
      expect(gate.back).toBeTypeOf("string");
    }
  });
});
