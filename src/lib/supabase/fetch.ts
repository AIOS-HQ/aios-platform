/**
 * Bounded fetch for every server-side Supabase client.
 *
 * supabase-js / @supabase/ssr accept a custom `global.fetch`; all three
 * server-side factories (admin, server, middleware) pass {@link supabaseFetch}
 * so every PostgREST / Auth / Storage call inherits the same timeout.
 *
 * Why: with Supabase configured but unreachable (bad DNS, dead project URL,
 * network partition), the platform fetch has no useful application-level
 * bound — its defaults run to minutes — so workforce and Mason handlers hung
 * instead of failing. This wrapper aborts a request that has not produced a
 * response within {@link SUPABASE_FETCH_TIMEOUT_MS}, turning an unbounded
 * hang into an ordinary, handleable error at the call site.
 *
 * The timer is cleared as soon as response headers arrive (same discipline
 * as `src/lib/ai/http.ts`): the bound covers time-to-response, not body
 * streaming. A caller-supplied AbortSignal is honored — whichever aborts
 * first wins.
 *
 * Dependency-free and `server-only`-free: the middleware factory runs in the
 * Edge runtime and imports this module too.
 */

/** Max time a Supabase request may wait for a response before aborting. */
export const SUPABASE_FETCH_TIMEOUT_MS = 10_000;

/**
 * Builds a fetch with the given response timeout. Exported separately from
 * {@link supabaseFetch} so tests can inject a short bound.
 */
export function createSupabaseFetch(
  timeoutMs: number = SUPABASE_FETCH_TIMEOUT_MS,
): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const callerSignal = init?.signal;
    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort();
      } else {
        callerSignal.addEventListener("abort", () => controller.abort(), {
          once: true,
        });
      }
    }

    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Shared bounded fetch used by the Supabase client factories. */
export const supabaseFetch: typeof fetch = createSupabaseFetch();
