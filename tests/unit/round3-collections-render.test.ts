import React, { Suspense } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  composeStorefrontViewModel,
  toDisplayItem,
  type StorefrontContext,
} from "@/lib/marketplace/storefront";
import { MarketplaceCollections } from "@/components/marketplace/marketplace-collections";
import type { Catalog, MarketplaceItem } from "@/lib/marketplace/types";

/**
 * Round-3 defect #2 — two successive live passes reported the
 * marketplace page rendering the "Collections" heading and the
 * "Collections: N" count with NO collection names or cards behind
 * them, while engine-level and source-text tests stayed green. This
 * test closes that gap at the level where the failure was observed:
 * it composes the real storefront view model from a production-shaped
 * catalog (no ratings, no installs, recently-seeded items — the shape
 * that yields exactly the dynamic collections) and renders the actual
 * MarketplaceCollections component to HTML, asserting every
 * collection's name and items are present in the emitted markup.
 */

vi.mock("next-intl/server", () => ({
  getTranslations: async () =>
    (key: string, values?: Record<string, unknown>) => {
      if (key === "itemsCount") return `${values?.count} items`;
      if (key === "collections.title") return "Collections";
      if (key === "collections.subtitle") return "Curated shelves from the live catalog.";
      return key;
    },
  getLocale: async () => "en",
}));

vi.mock("@/components/marketplace/marketplace-actions", () => ({
  MarketplaceActions: () => null,
}));

vi.mock("@/components/marketplace/marketplace-reviews", () => ({
  MarketplaceReviews: () => null,
}));

vi.mock("@/components/workforce/worker-avatar", () => ({
  WorkerAvatar: () => null,
}));

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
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
      { version: "1.0.0", createdAt: daysAgo(10), dependencies: [], yanked: false },
    ],
    ratings: overrides.ratings ?? [],
    tags: overrides.tags ?? [],
    createdAt: overrides.createdAt ?? daysAgo(10),
    updatedAt: overrides.updatedAt ?? daysAgo(2),
  };
}

function productionShapedCatalog(): Catalog {
  const items = [
    item({ id: "w-auditor", kind: "workforce", slug: "worker-auditor", name: "Auditor Worker" }),
    item({ id: "s-seo", kind: "skill", slug: "seo-audit", name: "SEO Audit Skill" }),
    item({ id: "c-gmail", kind: "connector", slug: "cpack-gmail", name: "Gmail Connector Pack" }),
    item({ id: "d-ops", kind: "dashboard", slug: "ops-board", name: "Operations Dashboard" }),
    item({ id: "wf-onb", kind: "workflow", slug: "onboarding-flow", name: "Onboarding Workflow" }),
  ];
  return Object.fromEntries(items.map((i) => [i.id, i]));
}

describe("MarketplaceCollections render (defect #2)", () => {
  it("emits every collection's name and its items as HTML", async () => {
    const context: StorefrontContext = {
      catalog: productionShapedCatalog(),
      signal: { industry: null, companyType: null, tags: [], installedItemIds: [] },
      installedIds: new Set<string>(),
      installCounts: {},
    };
    const vm = composeStorefrontViewModel(context);
    expect(vm.collections.length).toBeGreaterThanOrEqual(3);
    expect(vm.summary.collections).toBe(vm.collections.length);

    const sections = vm.collections.map((collection) => ({
      collection,
      items: collection.items.map(toDisplayItem),
    }));

    const stream = await renderToReadableStream(
      React.createElement(
        Suspense,
        { fallback: null },
        React.createElement(MarketplaceCollections, {
          sections,
          companyId: "company-1",
          installedIds: new Set<string>(),
        }),
      ),
    );
    await stream.allReady;
    const html = await new Response(stream).text();

    // One named section per collection in the view model…
    const sectionCount = (html.match(/id="collection-/g) ?? []).length;
    expect(sectionCount).toBe(vm.collections.length);
    // …each collection rendered BY NAME…
    for (const collection of vm.collections) {
      expect(html).toContain(collection.label);
      expect(html).toContain(`id="collection-${collection.slug}"`);
      // …with its items visible as cards.
      for (const it of collection.items) {
        expect(html).toContain(it.name);
      }
    }
    expect(html).toContain("Recently Updated");
  });

  it("renders nothing when there are no collections", async () => {
    const stream = await renderToReadableStream(
      React.createElement(
        Suspense,
        { fallback: null },
        React.createElement(MarketplaceCollections, {
          sections: [],
          companyId: null,
          installedIds: new Set<string>(),
        }),
      ),
    );
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(html).not.toContain('id="collection-');
  });
});
