import "server-only";

import { getEnvelope } from "@/lib/company/envelope";
import { loadCatalog, loadInstallState, loadGlobalInstallCounts } from "./persistence";
import { averageRating, installableVersions, latestVersion } from "./registry";
import { categoryForKind } from "./categories";
import type { Catalog, MarketplaceItem } from "./types";
import { recommendForProfile, type CompanyProfileSignal, type ProfileRecommendations } from "./intelligence";
import { buildCollections, type Collection } from "./collections";
import { BUNDLES, type Bundle } from "./bundles";
import { searchMarketplace, type DiscoveryResult } from "./discovery";
import type { DisplayItem } from "@/components/marketplace/marketplace-item-card";

/**
 * Server-only storefront context loader for the Marketplace Intelligence Suite
 * surfaces (Discovery, Recommendations, Collections). Composes the RLS-scoped
 * catalog + the company's install-state + global install counts + a
 * `CompanyProfileSignal` derived from the Company Context Envelope, so the pure
 * engines run over live data. Config/knowledge only — never secrets.
 */

export interface StorefrontContext {
  catalog: Catalog;
  signal: CompanyProfileSignal;
  installedIds: Set<string>;
  /** itemId → distinct-company install count (global, counts only). */
  installCounts: Record<string, number>;
}

export interface StorefrontSummary {
  totalVisibleItems: number;
  installedItems: number;
  totalInstallCount: number;
  recommendations: {
    workers: number;
    departments: number;
    skills: number;
    connectors: number;
    dashboards: number;
    workflowPacks: number;
    bundles: number;
    companiesLikeYours: number;
  };
  collections: number;
  bundles: number;
}

export interface StorefrontViewModel {
  catalog: Catalog;
  visibleItems: MarketplaceItem[];
  displayItems: DisplayItem[];
  signal: CompanyProfileSignal;
  installedIds: Set<string>;
  installCounts: Record<string, number>;
  recommendations: ProfileRecommendations;
  collections: Collection[];
  bundles: readonly Bundle[];
  discovery: {
    defaultResult: DiscoveryResult[];
    kinds: MarketplaceItem["kind"][];
    tags: string[];
  };
  companyTemplates: MarketplaceItem[];
  installedItems: MarketplaceItem[];
  availableItems: MarketplaceItem[];
  summary: StorefrontSummary;
}

export async function loadStorefrontContext(
  userId: string,
  companyId: string | null,
): Promise<StorefrontContext> {
  const [catalog, envelope, installState, installCounts] = await Promise.all([
    loadCatalog(),
    companyId ? getEnvelope(companyId) : Promise.resolve(null),
    companyId ? loadInstallState(userId, companyId) : Promise.resolve({}),
    loadGlobalInstallCounts(),
  ]);
  const installedIds = new Set(Object.keys(installState));
  const signal: CompanyProfileSignal = {
    industry: envelope?.industry ?? null,
    companyType: envelope?.industry ?? null,
    tags: envelope?.coreValues ?? [],
    installedItemIds: [...installedIds],
  };
  return { catalog, signal, installedIds, installCounts };
}

/**
 * Kinds that get a pack detail page: the storefront's "Packs" categories
 * (connector / workflow / dashboard / branding / knowledge / founder packs)
 * plus industry solutions, which are bundles in the same sense. Before this,
 * pack items rendered only as catalog cards — their detail URL 404'd.
 */
export const PACK_DETAIL_KINDS: ReadonlySet<MarketplaceItem["kind"]> = new Set([
  "connector",
  "workflow",
  "dashboard",
  "industry",
  "branding_pack",
  "knowledge_pack",
  "founder_pack",
]);

/** Detail-page href for an item, by kind — workers and packs have one. Pure. */
export function detailHrefForItem(it: MarketplaceItem): string | undefined {
  if (it.kind === "workforce" && it.slug.startsWith("worker-")) {
    return `/harmony/marketplace/workers/${it.slug.slice("worker-".length)}`;
  }
  if (PACK_DETAIL_KINDS.has(it.kind)) {
    return `/harmony/marketplace/packs/${it.slug}`;
  }
  return undefined;
}

export interface PackContentEntry {
  /** Resolved catalog id when the dependency resolves, else the raw reference. */
  id: string;
  name: string;
  kind: string;
  range: string;
  href?: string;
}

/**
 * Resolve a pack's contents ("What's inside") against the catalog.
 *
 * The round-1 page read ONLY the latest version's dependencies — and packs
 * whose dependencies were recorded on an earlier version (a re-publish that
 * didn't carry them forward) rendered "What's inside: None" despite having
 * dependencies in the catalog. Resolution here unions dependencies across
 * ALL of the pack's versions (newest first), tolerates the stored shapes
 * (objects keyed by itemId / id / slug, or bare string references), and
 * resolves each reference by catalog id or slug so entries link to their
 * own detail pages. Pure.
 */
export function resolvePackContents(
  item: MarketplaceItem,
  catalog: Catalog,
): PackContentEntry[] {
  const bySlug = new Map(Object.values(catalog).map((i) => [i.slug, i]));
  // Newest installable versions first, then any remaining (yanked) ones.
  const orderedVersions = [
    ...installableVersions(item)
      .map((v) => item.versions.find((iv) => iv.version === v))
      .filter((v): v is NonNullable<typeof v> => Boolean(v)),
    ...item.versions.filter((iv) => iv.yanked),
  ];

  const seen = new Set<string>();
  const entries: PackContentEntry[] = [];
  for (const version of orderedVersions) {
    const rawDeps = (version.dependencies ?? []) as unknown[];
    for (const raw of rawDeps) {
      let ref: string | undefined;
      let range = "*";
      let kind: string | undefined;
      if (typeof raw === "string") {
        ref = raw;
      } else if (raw && typeof raw === "object") {
        const dep = raw as { itemId?: unknown; id?: unknown; slug?: unknown; range?: unknown; kind?: unknown };
        ref =
          (typeof dep.itemId === "string" && dep.itemId) ||
          (typeof dep.id === "string" && dep.id) ||
          (typeof dep.slug === "string" && dep.slug) ||
          undefined;
        if (typeof dep.range === "string" && dep.range) range = dep.range;
        if (typeof dep.kind === "string" && dep.kind) kind = dep.kind;
      }
      if (!ref) continue;
      const target = catalog[ref] ?? bySlug.get(ref);
      const key = target?.id ?? ref;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        id: target?.id ?? ref,
        name: target?.name ?? ref,
        kind: target?.kind ?? kind ?? item.kind,
        range,
        href: target ? detailHrefForItem(target) : undefined,
      });
    }
  }
  return entries;
}

/** Map a live MarketplaceItem to the storefront card's DisplayItem shape. Pure. */
export function toDisplayItem(it: MarketplaceItem): DisplayItem {
  const r = averageRating(it);
  const lv = latestVersion(it);
  const ver = it.versions.find((v) => v.version === lv);
  return {
    id: it.id,
    icon: categoryForKind(it.kind)?.icon ?? "Sparkles",
    name: it.name,
    description: it.description,
    version: lv,
    ratingAvg: r.count ? r.average : null,
    ratingCount: r.count,
    verification: it.verification,
    workers: [],
    connectors: [],
    dependencies: (ver?.dependencies ?? []).map((d) => d.itemId),
    deploymentMinutes: 3,
    changelog: it.versions.slice(0, 5).map((v) => `v${v.version}${v.changelog ? ` — ${v.changelog}` : ""}`),
    detailHref: detailHrefForItem(it),
  };
}

function uniqueKinds(items: MarketplaceItem[]): MarketplaceItem["kind"][] {
  return Array.from(new Set(items.map((item) => item.kind)));
}

function uniqueTags(items: MarketplaceItem[]): string[] {
  return Array.from(new Set(items.flatMap((item) => item.tags))).sort((left, right) => left.localeCompare(right));
}

export function composeStorefrontViewModel(context: StorefrontContext): StorefrontViewModel {
  const visibleItems = Object.values(context.catalog);
  const displayItems = visibleItems.map(toDisplayItem);
  const companyTemplates = visibleItems.filter((item) => item.kind === "company_template");
  const installedItems = visibleItems.filter((item) => context.installedIds.has(item.id));
  const availableItems = visibleItems.filter((item) => !context.installedIds.has(item.id));
  const recommendations = recommendForProfile(context.signal, context.catalog, 6);
  const collections = buildCollections({
    catalog: context.catalog,
    signal: context.signal,
    installCounts: context.installCounts,
    limit: 12,
  });
  const defaultResult = searchMarketplace("", context.catalog, {});
  const totalInstallCount = Object.values(context.installCounts).reduce((acc, count) => acc + count, 0);

  return {
    catalog: context.catalog,
    visibleItems,
    displayItems,
    signal: context.signal,
    installedIds: context.installedIds,
    installCounts: context.installCounts,
    recommendations,
    collections,
    bundles: BUNDLES,
    discovery: {
      defaultResult,
      kinds: uniqueKinds(visibleItems),
      tags: uniqueTags(visibleItems),
    },
    companyTemplates,
    installedItems,
    availableItems,
    summary: {
      totalVisibleItems: visibleItems.length,
      installedItems: context.installedIds.size,
      totalInstallCount,
      recommendations: {
        workers: recommendations.workers.length,
        departments: recommendations.departments.length,
        skills: recommendations.skills.length,
        connectors: recommendations.connectors.length,
        dashboards: recommendations.dashboards.length,
        workflowPacks: recommendations.workflowPacks.length,
        bundles: recommendations.bundles.length,
        companiesLikeYours: recommendations.companiesLikeYours.length,
      },
      collections: collections.length,
      bundles: BUNDLES.length,
    },
  };
}

export async function loadStorefrontViewModel(userId: string, companyId: string | null): Promise<StorefrontViewModel> {
  const context = await loadStorefrontContext(userId, companyId);
  return composeStorefrontViewModel(context);
}
