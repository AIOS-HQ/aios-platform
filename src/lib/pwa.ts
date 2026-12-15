/**
 * PWA helpers: the single place that decides whether the service worker in
 * `public/sw.js` gets registered.
 *
 * Registration is production-only — in development a service worker would
 * fight the dev server's hot reloading and serve stale shells. It is also
 * capability-gated: browsers without service worker support simply keep the
 * plain web experience (installability is an enhancement, never a dependency).
 */
export function shouldRegisterServiceWorker(input: {
  nodeEnv: string | undefined;
  serviceWorkerSupported: boolean;
}): boolean {
  return input.nodeEnv === "production" && input.serviceWorkerSupported;
}

/**
 * Register `/sw.js` with the browser. Never throws: a failed registration
 * (blocked by policy, unsupported, offline quirk) must not break the app.
 * Returns true when a registration was obtained.
 */
export async function registerServiceWorker(): Promise<boolean> {
  const supported =
    typeof navigator !== "undefined" && "serviceWorker" in navigator;
  if (
    !shouldRegisterServiceWorker({
      nodeEnv: process.env.NODE_ENV,
      serviceWorkerSupported: supported,
    })
  ) {
    return false;
  }
  try {
    await navigator.serviceWorker.register("/sw.js");
    return true;
  } catch {
    return false;
  }
}
