import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import manifest, {
  PWA_BACKGROUND_COLOR,
  PWA_THEME_COLOR,
} from "@/app/manifest";
import { APP_DESCRIPTION, APP_FULL_NAME, APP_NAME } from "@/lib/constants";
import { shouldRegisterServiceWorker } from "@/lib/pwa";

const ROOT = process.cwd();

function pngSize(rel: string): { width: number; height: number } {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  // PNG signature (8 bytes) + IHDR: width/height are big-endian uint32 at
  // byte offsets 16 and 20.
  expect(buf.subarray(0, 4).toString("hex")).toBe("89504e47");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("PWA manifest", () => {
  const m = manifest();

  it("carries the product identity from the shared constants", () => {
    expect(m.name).toBe(APP_FULL_NAME);
    expect(m.short_name).toBe(APP_NAME);
    expect(m.description).toBe(APP_DESCRIPTION);
  });

  it("is installable: standalone display rooted at /", () => {
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    expect(m.scope).toBe("/");
    expect(m.id).toBe("/");
  });

  it("uses the brand theme colors", () => {
    expect(m.theme_color).toBe(PWA_THEME_COLOR);
    expect(m.background_color).toBe(PWA_BACKGROUND_COLOR);
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("declares the full icon set the install prompts require", () => {
    const icons = m.icons ?? [];
    const byPurpose = (purpose: string, sizes: string) =>
      icons.some((i) => i.purpose === purpose && i.sizes === sizes);
    expect(byPurpose("any", "192x192")).toBe(true);
    expect(byPurpose("any", "512x512")).toBe(true);
    expect(byPurpose("maskable", "512x512")).toBe(true);
    for (const icon of icons) {
      expect(icon.type).toBe("image/png");
    }
  });

  it("every manifest icon exists on disk as a PNG of the declared size", () => {
    for (const icon of m.icons ?? []) {
      const rel = path.join("public", icon.src);
      expect(fs.existsSync(path.join(ROOT, rel))).toBe(true);
      const [w, h] = (icon.sizes ?? "").split("x").map(Number);
      expect(pngSize(rel)).toEqual({ width: w, height: h });
    }
  });

  it("ships a 180x180 apple touch icon for iOS home screens", () => {
    expect(pngSize("public/icons/apple-touch-icon.png")).toEqual({
      width: 180,
      height: 180,
    });
  });
});

describe("service worker registration gating", () => {
  it("registers only in production with browser support", () => {
    expect(
      shouldRegisterServiceWorker({
        nodeEnv: "production",
        serviceWorkerSupported: true,
      }),
    ).toBe(true);
    expect(
      shouldRegisterServiceWorker({
        nodeEnv: "development",
        serviceWorkerSupported: true,
      }),
    ).toBe(false);
    expect(
      shouldRegisterServiceWorker({
        nodeEnv: "production",
        serviceWorkerSupported: false,
      }),
    ).toBe(false);
    expect(
      shouldRegisterServiceWorker({
        nodeEnv: undefined,
        serviceWorkerSupported: true,
      }),
    ).toBe(false);
  });
});

describe("service worker safety rules", () => {
  const sw = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");

  it("only ever handles GET requests", () => {
    expect(sw).toContain('request.method !== "GET"');
  });

  it("never intercepts API or auth traffic", () => {
    expect(sw).toContain('url.pathname.startsWith("/api/")');
    expect(sw).toContain('url.pathname.startsWith("/auth/")');
  });

  it("never handles cross-origin requests", () => {
    expect(sw).toContain("url.origin !== self.location.origin");
  });

  it("precaches the offline shell and falls back to it for navigations", () => {
    expect(sw).toContain('"/offline"');
    expect(sw).toContain('request.mode === "navigate"');
    expect(sw).toContain('caches.match("/offline"');
  });

  it("uses versioned cache names so deploys purge stale shells", () => {
    expect(sw).toMatch(/SW_VERSION = "v\d+"/);
    expect(sw).toContain("aios-shell-");
    expect(sw).toContain("aios-runtime-");
  });
});
