import { getTranslations } from "next-intl/server";
import type { Collection } from "@/lib/marketplace/collections";
import { MarketplaceItemCard, type DisplayItem } from "./marketplace-item-card";
import { MarketplaceActions } from "./marketplace-actions";

export interface CollectionSection {
  collection: Pick<Collection, "slug" | "label" | "description">;
  items: DisplayItem[];
}

/**
 * The Marketplace page's Collections block: the named group heading plus
 * one named section per collection, each rendering its items as cards.
 *
 * Extracted from the marketplace page as its own component (Round 3):
 * the block previously lived inline in a ~230-line page where two
 * successive live passes reported the heading and the "Collections: N"
 * count rendering with no collection names or cards behind them, while
 * every unit test — engine-level and source-text — stayed green. As a
 * standalone component the block is covered by a render-level test that
 * asserts the emitted HTML actually contains each collection's name and
 * its items.
 */
export async function MarketplaceCollections({
  sections,
  companyId,
  installedIds,
}: {
  sections: CollectionSection[];
  companyId: string | null;
  installedIds: Set<string>;
}) {
  if (sections.length === 0) return null;
  const t = await getTranslations("marketplace");
  return (
    <>
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold tracking-tight">{t("collections.title")}</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">{t("collections.subtitle")}</p>
      </div>
      {sections.map(({ collection, items }) => (
        <section key={collection.slug} id={`collection-${collection.slug}`} className="scroll-mt-24">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-semibold tracking-tight">{collection.label}</h2>
            <span className="text-xs text-muted-foreground">
              {t("itemsCount", { count: items.length })}
            </span>
          </div>
          <p className="mb-4 max-w-3xl text-sm text-muted-foreground">{collection.description}</p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((display) => (
              <MarketplaceItemCard
                key={display.id}
                item={display}
                action={
                  <MarketplaceActions
                    companyId={companyId}
                    itemId={display.id}
                    installed={installedIds.has(display.id)}
                  />
                }
              />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
