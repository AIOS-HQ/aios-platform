import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression guard for the 2027-01-01 Google-OAuth callback mismatch.
 *
 * Redirect URIs are derived from NEXT_PUBLIC_SITE_URL (src/lib/env.ts →
 * src/lib/integrations/config.ts getRedirectUri). Eight files carried a
 * hardcoded fallback to the retired deployment domain
 * "aios-platform-omega.vercel.app". While NEXT_PUBLIC_SITE_URL in
 * production still pointed at that domain, OAuth flows started on
 * aiosplatform.app returned to the omega origin, the state cookie did not
 * match, and every Google-family connect failed with error=state. If the
 * env var were ever unset, those fallbacks would silently resurrect the
 * dead domain again. This test reads the sources from disk and asserts
 * the retired domain appears in none of them.
 */
const FILES_WITH_FORMER_OMEGA_FALLBACKS = [
  "src/app/api/integrations/github/connect/route.ts",
  "src/app/api/integrations/github/callback/route.ts",
  "src/app/api/integrations/linkedin/connect/route.ts",
  "src/app/api/integrations/linkedin/callback/route.ts",
  "src/app/layout.tsx",
  "src/app/robots.ts",
  "src/app/sitemap.ts",
  "src/lib/endpoint/catalog.ts",
];

describe("site-url fallbacks never resurrect the retired omega domain", () => {
  for (const file of FILES_WITH_FORMER_OMEGA_FALLBACKS) {
    it(`${file} contains no omega fallback`, () => {
      const source = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(source).not.toContain("aios-platform-omega.vercel.app");
    });
  }

  it("redirect URIs derive from NEXT_PUBLIC_SITE_URL via env.siteUrl", () => {
    const config = readFileSync(
      resolve(process.cwd(), "src/lib/integrations/config.ts"),
      "utf8",
    );
    expect(config).toContain("getRedirectUri");
    const env = readFileSync(resolve(process.cwd(), "src/lib/env.ts"), "utf8");
    expect(env).toContain("NEXT_PUBLIC_SITE_URL");
  });
});
