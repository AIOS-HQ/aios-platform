import type { MetadataRoute } from "next";
import { APP_DESCRIPTION, APP_FULL_NAME, APP_NAME } from "@/lib/constants";

/**
 * Web app manifest (served at /manifest.webmanifest by the App Router).
 *
 * Makes AIOS installable: name/branding come from the shared constants in
 * `src/lib/constants.ts` (single source of truth), and the icons are the
 * Harmony mark rasterized by `scripts/generate-pwa-icons.py`.
 *
 * Colors: `theme_color` reuses the dark themeColor the root layout already
 * declares in its viewport metadata (#0b1020, the brand navy). The
 * `background_color` is the app's actual dark canvas — globals.css
 * `--background` in `.dark`, oklch(0.15 0.02 264) ≈ #070b14 — so the launch
 * splash reads as one surface with the Harmony mark's own deep-navy backdrop.
 *
 * `lang` is the platform default locale (`src/i18n/config.ts`); the app
 * itself resolves en/es per user at runtime, the manifest is per-deployment.
 */
export const PWA_THEME_COLOR = "#0b1020";
export const PWA_BACKGROUND_COLOR = "#070b14";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: APP_FULL_NAME,
    short_name: APP_NAME,
    description: APP_DESCRIPTION,
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    lang: "en",
    dir: "ltr",
    background_color: PWA_BACKGROUND_COLOR,
    theme_color: PWA_THEME_COLOR,
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
