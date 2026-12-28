import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The workforce handlers must load/save state through the cookie-bound
 * anon client inside the Next app (request scope) and through the
 * service-role admin client in the standalone Event Mesh worker, where
 * `cookies()` from next/headers throws because there is no request scope.
 */

const mocks = vi.hoisted(() => ({
  cookieClient: { kind: "cookie" },
  adminClient: { kind: "admin" },
  adminAvailable: true,
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

describe("createWorkforceClient", () => {
  beforeEach(() => {
    delete process.env.AIOS_EVENT_MESH_WORKER;
    mocks.adminAvailable = true;
    mocks.createClient.mockReset().mockResolvedValue(mocks.cookieClient);
    mocks.createAdminClient
      .mockReset()
      .mockImplementation(() => (mocks.adminAvailable ? mocks.adminClient : null));
  });

  afterEach(() => {
    delete process.env.AIOS_EVENT_MESH_WORKER;
  });

  it("uses the cookie-bound client in request mode (worker marker unset)", async () => {
    const { createWorkforceClient, isEventMeshWorkerProcess } = await import(
      "@/lib/event-mesh/workforce-client"
    );
    expect(isEventMeshWorkerProcess()).toBe(false);
    await expect(createWorkforceClient()).resolves.toBe(mocks.cookieClient);
    expect(mocks.createClient).toHaveBeenCalledTimes(1);
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("uses the service-role admin client in worker mode", async () => {
    process.env.AIOS_EVENT_MESH_WORKER = "true";
    const { createWorkforceClient, isEventMeshWorkerProcess } = await import(
      "@/lib/event-mesh/workforce-client"
    );
    expect(isEventMeshWorkerProcess()).toBe(true);
    await expect(createWorkforceClient()).resolves.toBe(mocks.adminClient);
    expect(mocks.createAdminClient).toHaveBeenCalledTimes(1);
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("markEventMeshWorkerProcess flips the resolver into worker mode", async () => {
    const { createWorkforceClient, markEventMeshWorkerProcess } = await import(
      "@/lib/event-mesh/workforce-client"
    );
    markEventMeshWorkerProcess();
    expect(process.env.AIOS_EVENT_MESH_WORKER).toBe("true");
    await expect(createWorkforceClient()).resolves.toBe(mocks.adminClient);
  });

  it("fails loudly in worker mode when the service-role key is missing", async () => {
    process.env.AIOS_EVENT_MESH_WORKER = "true";
    mocks.adminAvailable = false;
    const { createWorkforceClient } = await import("@/lib/event-mesh/workforce-client");
    await expect(createWorkforceClient()).rejects.toThrow("SUPABASE_SERVICE_ROLE_KEY");
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
});
