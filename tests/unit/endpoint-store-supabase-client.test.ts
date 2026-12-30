import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The endpoint store must resolve the service-role admin client in
 * EVERY context. Every endpoint surface runs in the web app — the
 * owner dashboard, the owner API routes, and the device-facing routes
 * (enroll / poll / result), which hold no user session at all — so the
 * cookie-bound workforce client can neither read the endpoint tables
 * (the `authenticated` role has no privileges on them; production
 * failed with "permission denied for table endpoint_devices") nor
 * serve session-less device requests. These tests pin the resolution:
 * admin client always, workforce client never, and a loud throw when
 * the admin client cannot be built (fail-closed, no silent fallback).
 */

/** A chainable, awaitable stand-in for a Supabase query builder. */
function makeQueryBuilder(rows: unknown[]) {
  const result = { data: rows, error: null };
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  for (const method of ["select", "insert", "update", "eq", "is", "or", "order", "limit"]) {
    builder[method] = vi.fn(chain);
  }
  builder.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
  builder.single = vi.fn(async () => ({ data: null, error: null }));
  builder.then = (
    onFulfilled: (value: typeof result) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) => Promise.resolve(result).then(onFulfilled, onRejected);
  return builder;
}

const mocks = vi.hoisted(() => ({
  adminAvailable: true,
  builder: null as unknown as ReturnType<typeof makeQueryBuilder>,
  adminClient: null as unknown as { from: ReturnType<typeof vi.fn> },
  createAdminClient: vi.fn(),
  createWorkforceClient: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/event-mesh/workforce-client", () => ({
  createWorkforceClient: mocks.createWorkforceClient,
}));

describe("SupabaseEndpointStore client resolution", () => {
  beforeEach(() => {
    delete process.env.AIOS_EVENT_MESH_WORKER;
    mocks.adminAvailable = true;
    mocks.builder = makeQueryBuilder([]);
    mocks.adminClient = { from: vi.fn(() => mocks.builder) };
    mocks.createAdminClient
      .mockReset()
      .mockImplementation(() => (mocks.adminAvailable ? mocks.adminClient : null));
    mocks.createWorkforceClient.mockReset().mockResolvedValue({ kind: "cookie" });
  });

  afterEach(() => {
    delete process.env.AIOS_EVENT_MESH_WORKER;
  });

  it("reads devices through the admin client (the dashboard path that failed in production)", async () => {
    const { SupabaseEndpointStore } = await import("@/lib/endpoint/store-supabase");
    const store = new SupabaseEndpointStore();
    await expect(store.listDevices("user-1", "company-1")).resolves.toEqual([]);
    expect(mocks.createAdminClient).toHaveBeenCalledTimes(1);
    expect(mocks.adminClient.from).toHaveBeenCalledWith("endpoint_devices");
    expect(mocks.createWorkforceClient).not.toHaveBeenCalled();
  });

  it("reads jobs through the admin client (the production listJobs twin failure)", async () => {
    const { SupabaseEndpointStore } = await import("@/lib/endpoint/store-supabase");
    const store = new SupabaseEndpointStore();
    await expect(store.listJobs("user-1", "company-1", 50)).resolves.toEqual([]);
    expect(mocks.createAdminClient).toHaveBeenCalledTimes(1);
    expect(mocks.adminClient.from).toHaveBeenCalledWith("endpoint_jobs");
    expect(mocks.createWorkforceClient).not.toHaveBeenCalled();
  });

  it("still uses the admin client when the worker marker is set (worker path unchanged in effect)", async () => {
    process.env.AIOS_EVENT_MESH_WORKER = "true";
    const { SupabaseEndpointStore } = await import("@/lib/endpoint/store-supabase");
    const store = new SupabaseEndpointStore();
    await expect(store.listDevices("user-1", "company-1")).resolves.toEqual([]);
    expect(mocks.createAdminClient).toHaveBeenCalledTimes(1);
    expect(mocks.createWorkforceClient).not.toHaveBeenCalled();
  });

  it("fails closed when the admin client is unavailable — never falls back to the cookie client", async () => {
    mocks.adminAvailable = false;
    const { SupabaseEndpointStore } = await import("@/lib/endpoint/store-supabase");
    const store = new SupabaseEndpointStore();
    await expect(store.listDevices("user-1", "company-1")).rejects.toThrow(
      "SUPABASE_SERVICE_ROLE_KEY",
    );
    expect(mocks.createWorkforceClient).not.toHaveBeenCalled();
    expect(mocks.adminClient.from).not.toHaveBeenCalled();
  });
});
