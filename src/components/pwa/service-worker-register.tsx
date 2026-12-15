"use client";

import { useEffect } from "react";
import { registerServiceWorker } from "@/lib/pwa";

/**
 * Registers the AIOS service worker (see `public/sw.js`) once the page has
 * loaded, so registration never competes with first paint. Renders nothing
 * and is safe on the server (the effect only runs in the browser); the
 * production/support gating lives in `@/lib/pwa`.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    const onLoad = () => {
      void registerServiceWorker();
    };
    if (document.readyState === "complete") {
      onLoad();
      return;
    }
    window.addEventListener("load", onLoad, { once: true });
    return () => window.removeEventListener("load", onLoad);
  }, []);

  return null;
}
