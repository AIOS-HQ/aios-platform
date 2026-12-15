import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSupabaseFetch,
  SUPABASE_FETCH_TIMEOUT_MS,
} from "@/lib/supabase/fetch";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("createSupabaseFetch", () => {
  it("passes the request through and returns the response", async () => {
    const seen: Array<{ input: unknown; init?: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ input, init });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const bounded = createSupabaseFetch(1_000);
    const res = await bounded("https://example.supabase.co/rest/v1/x", {
      headers: { apikey: "k" },
    });

    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.init?.headers).toEqual({ apikey: "k" });
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(seen[0]?.init?.signal?.aborted).toBe(false);
  });

  it("aborts a request whose server never responds, within the bound", async () => {
    // Mimics real fetch against an unreachable host: settles only via abort.
    globalThis.fetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        }),
    ) as typeof fetch;

    const bounded = createSupabaseFetch(25);
    await expect(bounded("https://unreachable.invalid/rest/v1/x")).rejects.toThrow(
      "aborted",
    );
  });

  it("honors a caller-supplied signal that is already aborted", async () => {
    let receivedSignal: AbortSignal | null | undefined;
    globalThis.fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        receivedSignal = init?.signal;
        return new Response("ok");
      },
    ) as typeof fetch;

    const caller = new AbortController();
    caller.abort();
    const bounded = createSupabaseFetch(1_000);
    await bounded("https://example.supabase.co/auth/v1/user", {
      signal: caller.signal,
    });

    expect(receivedSignal?.aborted).toBe(true);
  });

  it("uses a production bound of 10s by default", () => {
    expect(SUPABASE_FETCH_TIMEOUT_MS).toBe(10_000);
  });
});

describe("supabase client factories", () => {
  it("wires the bounded fetch into every server-side factory", () => {
    for (const path of [
      "src/lib/supabase/admin.ts",
      "src/lib/supabase/server.ts",
      "src/lib/supabase/middleware.ts",
    ]) {
      const source = readFileSync(path, "utf8");
      expect(source).toContain('from "@/lib/supabase/fetch"');
      expect(source).toContain("global: { fetch: supabaseFetch }");
    }
  });
});
