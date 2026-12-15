import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { HarmonyMark } from "@/components/brand/harmony-logo";

/**
 * Offline fallback. The service worker (`public/sw.js`) precaches this page
 * at install time and serves it when a navigation fails because the network
 * is unreachable. Copy lives in the `pwa` namespace of the base catalogs so
 * it follows the platform's en/es i18n like every other surface; note the
 * precached copy is rendered in the locale active when the service worker
 * installed, which is the one honest limitation of a static shell.
 *
 * The retry control is a plain anchor to the current URL: the browser's
 * address bar still holds the page the user actually asked for (the service
 * worker only substituted the response), so re-navigating re-attempts the
 * real destination once connectivity returns — no client JS required.
 */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pwa");
  return { title: t("offlineTitle") };
}

export default async function OfflinePage() {
  const t = await getTranslations("pwa");

  return (
    <main
      id="main-content"
      className="flex min-h-dvh items-center justify-center px-4"
    >
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <HarmonyMark className="size-16" title="Harmony" />
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("offlineTitle")}
        </h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {t("offlineBody")}
        </p>
        <a
          href=""
          className="mt-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          {t("offlineRetry")}
        </a>
      </div>
    </main>
  );
}
