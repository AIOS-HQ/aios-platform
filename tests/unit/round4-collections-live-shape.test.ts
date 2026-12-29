import React, { Suspense } from "react";
import { renderToReadableStream } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * Round-4 defect — Marketplace collections, live-shape regression.
 *
 * Live facts (production, test account, verified twice): the marketplace
 * page printed the "Collections" group heading, its subtitle, and a
 * header count of "Collections: 3" that rose to "Collections: 5" after
 * the Auditor worker was installed into a company — with no collection
 * sections behind the claim.
 *
 * Why the Round-3 test could not catch this class of failure: it
 * hand-built an in-memory Catalog (slug-shaped ids like "w-auditor",
 * items created 10 days ago / updated 2 days ago, no installs, no
 * ratings) and rendered the MarketplaceCollections component in
 * isolation. That fixture never exercises the path the live page
 * actually composes — DB rows (UUID ids, seed-era timestamps) through
 * loadCatalog's row→item mapping, the global install-counts RPC, the
 * company's install state, composeStorefrontViewModel, and the page's
 * own section mapping + header — and it never compares the header's
 * printed count against the sections in the same rendered document.
 *
 * This test drives the REAL page over production-shaped DB rows and
 * asserts, in one rendered document, that the header's "Collections: N"
 * claim equals the number of named collection sections actually
 * rendered — before an install (3: AI Recommended, New Releases,
 * Recently Updated — the recency/install-driven rows stay empty over
 * seed-era timestamps with no installs and no ratings) and after one
 * (5: + Trending, + Most Installed, both keyed by the Auditor install).
 * A source guard additionally pins the one-source rule: the header
 * count is collectionSections.length (the rendered array), never the
 * view-model summary's parallel derivation.
 */

// ---- production-shaped DB rows -------------------------------------------
// 43 catalog items, the live catalog's kind mix, owned by a founder
// account, marketplace_public + verified, seeded 2026-08-20 (so the
// 30/45-day recency windows in buildCollections are closed), one version
// row each, no ratings.
const FOUNDER = "00000000-0000-4000-8000-0000000000f0";
const OLD = "2026-08-20T00:00:00.000Z";
let seq = 0;
function uuid(): string {
  seq += 1;
  return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
}
const KINDS: [string, string[], string[]][] = [
  ["workforce",
    ["worker-harmony", "worker-auditor", "worker-catalyst", "worker-ambassador", "worker-atlas", "worker-pulse", "worker-horizon", "worker-aegis", "worker-ledger"],
    ["Harmony", "Auditor", "Catalyst", "Ambassador", "Atlas", "Pulse", "Horizon", "Aegis", "Ledger"]],
  ["department", ["dept-ops", "dept-finance", "dept-sales", "dept-support", "dept-legal", "dept-hr"],
    ["Operations Dept", "Finance Dept", "Sales Dept", "Support Dept", "Legal Dept", "HR Dept"]],
  ["skill", ["skill-seo", "skill-copy", "skill-data", "skill-research", "skill-email", "skill-social"],
    ["SEO Audit", "Copywriting", "Data Analysis", "Research", "Email Outreach", "Social Media"]],
  ["connector", ["cpack-gmail", "cpack-slack", "cpack-sheets", "cpack-stripe", "cpack-hubspot"],
    ["Gmail Pack", "Slack Pack", "Sheets Pack", "Stripe Pack", "HubSpot Pack"]],
  ["workflow", ["wf-onboard", "wf-invoice", "wf-leads", "wf-content", "wf-support"],
    ["Onboarding Flow", "Invoice Flow", "Lead Flow", "Content Flow", "Support Flow"]],
  ["dashboard", ["dash-ops", "dash-sales", "dash-fin", "dash-mkt", "dash-exec"],
    ["Ops Board", "Sales Board", "Finance Board", "Marketing Board", "Exec Board"]],
  ["industry", ["ind-saas", "ind-law", "ind-realestate", "ind-health", "ind-ecom"],
    ["SaaS Startup", "Law Firm", "Real Estate", "Healthcare", "E-commerce"]],
  ["knowledge_pack", ["kb-sop", "kb-brand"], ["SOP Library", "Brand Library"]],
];
const itemRows: Record<string, unknown>[] = [];
const versionRows: Record<string, unknown>[] = [];
const slugToId = new Map<string, string>();
for (const [kind, slugs, names] of KINDS) {
  slugs.forEach((slug, i) => {
    const id = uuid();
    slugToId.set(slug, id);
    itemRows.push({
      id, user_id: FOUNDER, company_id: null, kind, slug, name: names[i],
      description: `${names[i]} description`, visibility: "marketplace_public",
      verification: "verified", license: null, tags: [], created_at: OLD, updated_at: OLD,
    });
    versionRows.push({
      item_id: id, version: "1.0.0", changelog: null, checksum: null,
      artifact_ref: null, dependencies: [], min_runtime: null, yanked: false, created_at: OLD,
    });
  });
}
const AUDITOR_ID = slugToId.get("worker-auditor")!;

// ---- fake supabase (the live loaders' only I/O) ----------------------------
const state = { installed: false };
function builder(rows: Record<string, unknown>[]) {
  let result = rows;
  const b: Record<string, unknown> = {
    select: () => b,
    eq: () => b,
    in: (_col: string, vals: string[]) => { result = rows.filter((r) => vals.includes(r.item_id as string)); return b; },
    then: (res: (v: { data: unknown; error: null }) => void) => res({ data: result, error: null }),
  };
  return b;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      if (table === "marketplace_items") return builder(itemRows);
      if (table === "marketplace_item_versions") return builder(versionRows);
      if (table === "marketplace_item_ratings") return builder([]);
      if (table === "company_installations") return builder(state.installed ? [{
        item_id: AUDITOR_ID, kind: "workforce", installed_version: "1.0.0",
        source: "marketplace_public", enabled: true, installed_at: OLD,
      }] : []);
      return builder([]);
    },
    rpc: async (fn: string) => {
      if (fn === "marketplace_install_counts") {
        return { data: state.installed ? [{ item_id: AUDITOR_ID, install_count: 1 }] : [], error: null };
      }
      return { data: [], error: null };
    },
  }),
}));

vi.mock("@/lib/auth/user", () => ({
  requireUser: async () => ({ id: "00000000-0000-4000-8000-0000000000a5" }),
  getCurrentUser: async () => ({ id: "user-5" }),
}));
vi.mock("@/lib/julius/wiring", () => ({
  resolvePrimaryCompanyId: async () => "00000000-0000-4000-8000-0000000000c0",
}));
vi.mock("@/lib/company/envelope", () => ({ getEnvelope: async () => null }));

// Real marketplace messages behind the real key structure.
import mpEn from "../../messages/marketplace/en.json";
function lookup(ns: string, key: string): string | undefined {
  let cur: unknown = ns === "marketplace" ? (mpEn as Record<string, unknown>)["marketplace"] : undefined;
  for (const part of key.split(".")) {
    if (cur && typeof cur === "object") cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return typeof cur === "string" ? cur : undefined;
}
function translate(ns: string) {
  return (key: string, values?: Record<string, unknown>) => {
    let s = lookup(ns, key) ?? key;
    if (values) for (const [k, v] of Object.entries(values)) s = s.replace(`{${k}}`, String(v));
    return s;
  };
}
vi.mock("next-intl/server", () => ({
  getTranslations: async (ns: string) => translate(ns),
  getLocale: async () => "en",
}));
vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => translate(ns),
  useLocale: () => "en",
  NextIntlClientProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/marketplace/marketplace-actions", () => ({ MarketplaceActions: () => null }));
vi.mock("@/components/marketplace/marketplace-reviews", () => ({ MarketplaceReviews: () => null }));
vi.mock("@/components/workforce/worker-avatar", () => ({ WorkerAvatar: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: () => {}, push: () => {}, refresh: () => {} }),
  usePathname: () => "/harmony/marketplace",
  useSearchParams: () => new URLSearchParams(),
  redirect: () => { throw new Error("redirect"); },
}));
vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({ href, children, ...rest }: Record<string, unknown>) =>
      React.createElement("a", { href: href as string, ...rest }, children as React.ReactNode),
  };
});

import MarketplacePage from "@/app/(app)/harmony/marketplace/page";

async function renderPage(): Promise<string> {
  const el = await MarketplacePage();
  const stream = await renderToReadableStream(React.createElement(Suspense, { fallback: null }, el));
  await stream.allReady;
  return await new Response(stream).text();
}

function headerCollectionsCount(html: string): number | null {
  const m = html.replace(/<!-- -->/g, "").match(/Collections: (\d+)/);
  return m ? Number(m[1]) : null;
}
function renderedSectionSlugs(html: string): string[] {
  return [...html.matchAll(/id="collection-([a-z-]+)"/g)].map((m) => m[1]);
}

describe("Marketplace page collections — live shape (round 4)", () => {
  it("before any install: the header count equals the rendered sections (3)", async () => {
    state.installed = false;
    const html = await renderPage();
    const slugs = renderedSectionSlugs(html);
    expect(headerCollectionsCount(html)).toBe(3);
    expect(slugs).toEqual(["ai-recommended", "new-releases", "recently-updated"]);
    // Count and sections are the same fact in the same document.
    expect(headerCollectionsCount(html)).toBe(slugs.length);
    expect(html).toContain("Curated shelves from the live catalog");
    for (const label of ["AI Recommended", "New Releases", "Recently Updated"]) {
      expect(html).toContain(label);
    }
  });

  it("after installing Auditor: the count rises to 5 AND the two new sections render with the installed item", async () => {
    state.installed = true;
    const html = await renderPage();
    const slugs = renderedSectionSlugs(html);
    expect(headerCollectionsCount(html)).toBe(5);
    expect(slugs).toEqual(["ai-recommended", "trending", "most-installed", "new-releases", "recently-updated"]);
    expect(headerCollectionsCount(html)).toBe(slugs.length);
    // The install-driven shelves are present by name and carry the item
    // whose install created them.
    const trending = html.slice(html.indexOf('id="collection-trending"'), html.indexOf('id="collection-most-installed"'));
    expect(trending).toContain("Auditor");
    const mostInstalled = html.slice(html.indexOf('id="collection-most-installed"'), html.indexOf('id="collection-new-releases"'));
    expect(mostInstalled).toContain("Auditor");
  });

  it("one source of truth: the header count is the rendered sections array, not the summary derivation", () => {
    const page = readFileSync(
      join(process.cwd(), "src/app/(app)/harmony/marketplace/page.tsx"),
      "utf8",
    );
    expect(page).toContain("Collections: {collectionSections.length}");
    expect(page).not.toContain("summary.collections");
  });
});
