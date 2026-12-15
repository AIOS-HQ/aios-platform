/**
 * AIOS service worker — hand-rolled, no dependencies.
 *
 * Scope of responsibility is deliberately narrow:
 * - Precache ONLY the install shell: the offline page, the manifest, and the
 *   PWA icons. No application HTML, no user data.
 * - Navigations: network-first, falling back to the precached offline page
 *   when the network is unreachable.
 * - Immutable static assets (/_next/static/* and common asset extensions):
 *   cache-first with a runtime cache fill.
 * - Everything else passes straight through untouched.
 *
 * Hard rules (do not relax without a security review):
 * - Only GET requests are ever handled; POST/PUT/etc. are never intercepted.
 * - /api/* and /auth/* are NEVER intercepted or cached — no API responses,
 *   no auth/OAuth traffic in any cache, ever.
 * - Cross-origin requests are never handled.
 *
 * Bump SW_VERSION to ship a new shell; old caches are purged on activate.
 */
"use strict";

var SW_VERSION = "v1";
var SHELL_CACHE = "aios-shell-" + SW_VERSION;
var RUNTIME_CACHE = "aios-runtime-" + SW_VERSION;

var PRECACHE_URLS = [
  "/offline",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
];

var STATIC_ASSET_PATTERN =
  /\.(?:css|js|mjs|png|jpg|jpeg|gif|svg|webp|ico|woff|woff2|ttf|otf|webmanifest)$/;

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then(function (cache) {
        return cache.addAll(PRECACHE_URLS);
      })
      .then(function () {
        return self.skipWaiting();
      }),
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys
            .filter(function (key) {
              return key !== SHELL_CACHE && key !== RUNTIME_CACHE;
            })
            .map(function (key) {
              return caches.delete(key);
            }),
        );
      })
      .then(function () {
        return self.clients.claim();
      }),
  );
});

self.addEventListener("fetch", function (event) {
  var request = event.request;

  // Never intercept non-GET traffic (form posts, server actions, mutations).
  if (request.method !== "GET") return;

  var url = new URL(request.url);

  // Never handle cross-origin requests.
  if (url.origin !== self.location.origin) return;

  // Never intercept or cache API or auth/OAuth traffic.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) {
    return;
  }

  // Navigations: network-first, offline page as the fallback.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(function () {
        return caches.match("/offline", { cacheName: SHELL_CACHE });
      }),
    );
    return;
  }

  // Immutable build/static assets: cache-first, fill the runtime cache.
  if (
    url.pathname.startsWith("/_next/static/") ||
    STATIC_ASSET_PATTERN.test(url.pathname)
  ) {
    event.respondWith(
      caches.match(request).then(function (cached) {
        if (cached) return cached;
        return fetch(request).then(function (response) {
          if (response.ok) {
            var copy = response.clone();
            caches.open(RUNTIME_CACHE).then(function (cache) {
              cache.put(request, copy);
            });
          }
          return response;
        });
      }),
    );
    return;
  }

  // Everything else: pass through to the network untouched.
});
