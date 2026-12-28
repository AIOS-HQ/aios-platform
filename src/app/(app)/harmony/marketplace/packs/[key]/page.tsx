import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Boxes, Layers, MessageSquare, Star } from "lucide-react";
import { requireUser } from "@/lib/auth/user";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import { loadCatalog, loadGlobalInstallCounts, loadInstallState } from "@/lib/marketplace/persistence";
import { averageRating, latestVersion } from "@/lib/marketplace/registry";
import { categoryForKind } from "@/lib/marketplace/categories";
import { PACK_DETAIL_KINDS, detailHrefForItem } from "@/lib/marketplace/storefront";
import type { MarketplaceItem } from "@/lib/marketplace/types";
import { PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { MarketplaceActions } from "@/components/marketplace/marketplace-actions";

/**
 * Pack detail page — the detail surface for the marketplace's pack kinds
 * (connector / workflow / dashboard / industry / branding / knowledge /
 * founder packs), mirroring the worker detail page: identity hero with the
 * install affordance, description, contents (the latest version's
 * dependencies resolved against the catalog), reviews state, and changelog.
 * Pack cards across the storefront link here via `detailHrefForItem`.
 */

async function loadPack(key: string): Promise<MarketplaceItem | null> {
  const catalog = await loadCatalog();
  const item = Object.values(catalog).find((it) => it.slug === key);
  if (!item || !PACK_DETAIL_KINDS.has(item.kind)) return null;
  return item;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ key: string }>;
}): Promise<Metadata> {
  const { key } = await params;
  const item = await loadPack(key);
  return { title: item ? `${item.name} — Marketplace Pack` : "Marketplace Pack" };
}

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof Layers;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-2 p-4">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <Icon className="size-3.5 text-primary" aria-hidden="true" />
          {title}
        </p>
        {children}
      </CardContent>
    </Card>
  );
}

export default async function PackDetailPage({
  params,
}: {
  params: Promise<{ key: string }>;
}) {
  const { key } = await params;
  const t = await getTranslations("marketplace");
  const item = await loadPack(key);
  if (!item) notFound();

  const user = await requireUser();
  const companyId = await resolvePrimaryCompanyId();
  const [catalog, installCounts] = await Promise.all([loadCatalog(), loadGlobalInstallCounts()]);
  let installed = false;
  if (companyId) {
    const state = await loadInstallState(user.id, companyId);
    installed = Boolean(state[item.id]);
  }

  const category = categoryForKind(item.kind);
  const version = latestVersion(item);
  const latest = item.versions.find((v) => v.version === version) ?? item.versions[0];
  const contents = (latest?.dependencies ?? []).map((dep) => {
    const target = catalog[dep.itemId];
    return {
      id: dep.itemId,
      name: target?.name ?? dep.itemId,
      kind: dep.kind,
      range: dep.range,
      href: target ? detailHrefForItem(target) : undefined,
    };
  });
  const rating = averageRating(item);
  const reviews = item.ratings.filter((r) => r.comment && r.comment.trim().length > 0);
  const installedCompanies = installCounts[item.id] ?? 0;

  return (
    <>
      <PageHeader title={item.name} description={category?.label ?? item.kind}>
        <Button asChild variant="outline" size="sm">
          <Link href="/harmony/marketplace">{t("pack.back")}</Link>
        </Button>
      </PageHeader>

      <div className="flex flex-col gap-6">
        {/* Hero: icon visual + identity + rating/version + install */}
        <Card className="overflow-hidden">
          <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
            <span
              className="flex size-16 shrink-0 items-center justify-center rounded-2xl text-2xl font-bold text-white"
              style={{ backgroundImage: "linear-gradient(135deg, #2f6bff, #8fd0ff)" }}
              aria-hidden="true"
            >
              {item.name.charAt(0)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold">{item.name}</p>
              <p className="text-sm text-muted-foreground">{item.description}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="secondary">{t(`verification.${item.verification}`)}</Badge>
                {version ? (
                  <span className="text-muted-foreground">
                    {t("labels.version")} <span className="font-medium text-foreground">v{version}</span>
                  </span>
                ) : null}
                <span className="flex items-center gap-1 text-muted-foreground">
                  <Star className="size-3.5" aria-hidden="true" />
                  {rating.count > 0 ? `${rating.average} (${rating.count})` : t("labels.unrated")}
                </span>
                <span className="text-muted-foreground">
                  {t("pack.installedCompanies", { count: installedCompanies })}
                </span>
                {item.license ? (
                  <span className="text-muted-foreground">{item.license}</span>
                ) : null}
              </div>
            </div>
            <div className="sm:w-56">
              <MarketplaceActions companyId={companyId} itemId={item.id} installed={installed} />
            </div>
          </CardContent>
        </Card>

        {/* Contents — what installing this pack brings in */}
        <Section icon={Layers} title={t("pack.contents")}>
          {contents.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("labels.none")}</p>
          ) : (
            <ul className="flex flex-col gap-1.5 text-sm">
              {contents.map((c) => (
                <li key={c.id} className="flex flex-wrap items-baseline gap-2">
                  {c.href ? (
                    <Link href={c.href} className="font-medium text-foreground underline-offset-4 hover:underline">
                      {c.name}
                    </Link>
                  ) : (
                    <span className="font-medium text-foreground">{c.name}</span>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {c.kind} · {c.range}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Reviews state */}
        <Section icon={MessageSquare} title={t("pack.reviews")}>
          {reviews.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("pack.noReviews")}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {reviews.slice(0, 10).map((r, i) => (
                <li key={`${r.userId}-${i}`} className="text-sm">
                  <span className="flex items-center gap-1 font-medium">
                    <Star className="size-3.5" aria-hidden="true" />
                    {r.stars}
                  </span>
                  <p className="text-muted-foreground">{r.comment}</p>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Changelog */}
        <Section icon={Boxes} title={t("pack.changelog")}>
          <ul className="list-disc pl-4 text-sm text-muted-foreground">
            {item.versions.length > 0 ? (
              item.versions.map((v) => (
                <li key={v.version}>
                  v{v.version}
                  {v.changelog ? ` — ${v.changelog}` : ""}
                </li>
              ))
            ) : (
              <li>{t("labels.none")}</li>
            )}
          </ul>
        </Section>
      </div>
    </>
  );
}
