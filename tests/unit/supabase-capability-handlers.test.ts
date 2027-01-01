import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/integrations/clients/supabase-diagnostics", () => ({
  runSupabaseDiagnostics: vi.fn(async () => ({
    connected: true,
    items: [
      { id: "db_health_check", ok: true, detail: "reachable" },
      { id: "migration_verification", ok: true, detail: "all expected migrations present" },
      { id: "public_table_inspection", ok: true, detail: "42 public tables" },
      { id: "rls_diagnostics", ok: true, detail: "RLS enabled on all public tables" },
    ],
  })),
}));

import { CONNECTORS } from "@/lib/integrations/connectors";
import { ensureProvidersRegistered } from "@/lib/integrations/providers";
import {
  executeCapability,
  hasCapabilityHandler,
} from "@/lib/integrations/runtime/runtime";

/**
 * Audit remediation item 1 (2027-01-01): the Supabase connector read
 * "Healthy, 0/6" because no provider module ever registered its
 * capability handlers, even though the diagnostic logic already ran via
 * the Diagnostics page and the Auditor. These tests pin the wiring:
 * the four read capabilities have handlers and execute; the two
 * registry-only declarations (destroy_database — removed on the
 * Founder's order; monitor_database_health — no implementation exists)
 * are gone from the catalog and have no handlers.
 */
describe("supabase capability handlers", () => {
  beforeEach(() => {
    ensureProvidersRegistered();
  });

  it("registers handlers for the four read capabilities", () => {
    for (const capabilityId of [
      "db_health_check",
      "migration_verification",
      "public_table_inspection",
      "rls_diagnostics",
    ]) {
      expect(hasCapabilityHandler("supabase", capabilityId)).toBe(true);
    }
  });

  it("has no handler for the removed declarations", () => {
    expect(hasCapabilityHandler("supabase", "destroy_database")).toBe(false);
    expect(hasCapabilityHandler("supabase", "monitor_database_health")).toBe(false);
  });

  it("executes db_health_check through the runtime and returns its item", async () => {
    const result = await executeCapability({
      userId: "user-1",
      connectorId: "supabase",
      capabilityId: "db_health_check",
      input: {},
    });
    expect(result.outcome).toBe("success");
    expect(result.data).toMatchObject({ id: "db_health_check", ok: true });
  });
});

describe("supabase catalog trim", () => {
  it("declares exactly the four read capabilities", () => {
    const supabase = CONNECTORS.find((c) => c.id === "supabase");
    expect(supabase).toBeDefined();
    expect(supabase!.capabilities.map((c) => c.id)).toEqual([
      "db_health_check",
      "migration_verification",
      "public_table_inspection",
      "rls_diagnostics",
    ]);
  });

  it("no connector anywhere declares destroy_database", () => {
    for (const connector of CONNECTORS) {
      expect(
        connector.capabilities.some((c) => c.id === "destroy_database"),
      ).toBe(false);
    }
  });
});
