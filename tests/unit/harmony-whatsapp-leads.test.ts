import { describe, expect, it, vi } from "vitest";
import {
  normalizeWhatsappNumber,
  notifyFounderOfLead,
  storeLead,
  validateLeadInput,
  type DemoLead,
} from "@/lib/harmony/demo/leads";

/** Minimal hand-rolled Supabase stub covering the exact chains leads.ts uses. */
function fakeAdmin(opts: { founderId?: string | null; insertError?: boolean } = {}) {
  const inserts: { table: string; rows: Record<string, unknown> }[] = [];
  const client = {
    from(table: string) {
      if (table === "harmony_demo_leads") {
        return {
          insert(rows: Record<string, unknown>) {
            inserts.push({ table, rows });
            return {
              select() {
                return {
                  single: async () =>
                    opts.insertError
                      ? { data: null, error: { message: "db down" } }
                      : { data: { id: "lead-123" }, error: null },
                };
              },
            };
          },
        };
      }
      if (table === "profiles") {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle: async () => ({
                    data: opts.founderId ? { id: opts.founderId } : null,
                    error: null,
                  }),
                };
              },
            };
          },
        };
      }
      if (table === "activity_events") {
        return {
          insert: async (rows: Record<string, unknown>) => {
            inserts.push({ table, rows });
            return { error: null };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: [] }, error: null }),
      },
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { client: client as any, inserts };
}

const VALID = {
  businessName: "Inmobiliaria Central",
  ownerName: "María Pérez",
  whatsappNumber: "809-555-1234",
  vertical: "real_estate",
};

describe("lead validation", () => {
  it("accepts a complete lead and normalizes the phone to digits", () => {
    const r = validateLeadInput(VALID);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.lead.whatsappNumber).toBe("8095551234");
      expect(r.lead.vertical).toBe("real_estate");
      expect(r.lead.ownerName).toBe("María Pérez");
    }
  });

  it("owner name is optional; phone accepts international shapes", () => {
    const r = validateLeadInput({ ...VALID, ownerName: undefined, whatsappNumber: "+1 (809) 555-1234" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.lead.ownerName).toBeNull();
      expect(r.lead.whatsappNumber).toBe("18095551234");
    }
    expect(normalizeWhatsappNumber("849-572-9189")).toBe("8495729189");
  });

  it("rejects bad business, phone, vertical, and oversized owner with typed errors", () => {
    expect(validateLeadInput({ ...VALID, businessName: "x" })).toEqual({
      ok: false,
      error: "invalid_business",
    });
    expect(validateLeadInput({ ...VALID, whatsappNumber: "555-12" })).toEqual({
      ok: false,
      error: "invalid_phone",
    });
    expect(validateLeadInput({ ...VALID, whatsappNumber: 8095551234 })).toEqual({
      ok: false,
      error: "invalid_phone",
    });
    expect(validateLeadInput({ ...VALID, vertical: "food" })).toEqual({
      ok: false,
      error: "invalid_vertical",
    });
    expect(validateLeadInput({ ...VALID, ownerName: "a".repeat(121) })).toEqual({
      ok: false,
      error: "invalid_owner",
    });
    expect(validateLeadInput(null)).toEqual({ ok: false, error: "invalid_business" });
  });
});

describe("lead storage + founder notification", () => {
  const lead: DemoLead = {
    businessName: "Inmobiliaria Central",
    ownerName: "María Pérez",
    whatsappNumber: "8095551234",
    vertical: "real_estate",
  };

  it("stores the lead in harmony_demo_leads and returns its id", async () => {
    const { client, inserts } = fakeAdmin();
    const stored = await storeLead(client, lead, { locale: "es" });
    expect(stored).toEqual({ id: "lead-123" });
    expect(inserts).toHaveLength(1);
    expect(inserts[0].rows).toMatchObject({
      business_name: "Inmobiliaria Central",
      whatsapp_number: "8095551234",
      vertical: "real_estate",
      source: "whatsapp-landing",
      locale: "es",
    });
  });

  it("returns null (no throw) when the insert fails", async () => {
    const { client } = fakeAdmin({ insertError: true });
    await expect(storeLead(client, lead, {})).resolves.toBeNull();
  });

  it("notifies the founder via an activity_events row tied to the lead", async () => {
    process.env.AIOS_ADMIN_EMAILS = "founder@example.com";
    const { client, inserts } = fakeAdmin({ founderId: "founder-uuid" });
    const ok = await notifyFounderOfLead(client, lead, "lead-123");
    expect(ok).toBe(true);
    const activity = inserts.find((i) => i.table === "activity_events");
    expect(activity?.rows).toMatchObject({
      user_id: "founder-uuid",
      kind: "system",
      actor_type: "system",
      ref_type: "harmony_demo_lead",
      ref_id: "lead-123",
    });
    expect(String(activity?.rows.summary)).toContain("Inmobiliaria Central");
    expect(String(activity?.rows.summary)).toContain("+8095551234");
    delete process.env.AIOS_ADMIN_EMAILS;
  });

  it("degrades to false (lead kept, no throw) when the founder cannot be resolved", async () => {
    delete process.env.AIOS_ADMIN_EMAILS;
    const { client, inserts } = fakeAdmin({ founderId: null });
    await expect(notifyFounderOfLead(client, lead, "lead-123")).resolves.toBe(false);
    expect(inserts.find((i) => i.table === "activity_events")).toBeUndefined();
  });
});

const adminState = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => adminState.client,
}));
vi.mock("@/lib/security/rate-limit", () => ({
  clientIp: () => "203.0.113.10",
  rateLimit: () => ({ ok: true, remaining: 4, resetAt: Date.now() + 60_000 }),
}));

function postLead(body: unknown) {
  return new Request("http://test.local/api/harmony-demo/lead", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("lead route", () => {
  it("stores a valid lead and acknowledges it", async () => {
    process.env.AIOS_ADMIN_EMAILS = "founder@example.com";
    const { client, inserts } = fakeAdmin({ founderId: "founder-uuid" });
    adminState.client = client;
    const { POST } = await import("@/app/api/harmony-demo/lead/route");
    const res = await POST(postLead(VALID));
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(inserts.some((i) => i.table === "harmony_demo_leads")).toBe(true);
    expect(inserts.some((i) => i.table === "activity_events")).toBe(true);
    delete process.env.AIOS_ADMIN_EMAILS;
  });

  it("rejects an invalid phone with a typed 400 and stores nothing", async () => {
    const { client, inserts } = fakeAdmin({ founderId: "founder-uuid" });
    adminState.client = client;
    const { POST } = await import("@/app/api/harmony-demo/lead/route");
    const res = await POST(postLead({ ...VALID, whatsappNumber: "123" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_phone");
    expect(inserts).toHaveLength(0);
  });

  it("fails honestly with 503 when persistence is not configured", async () => {
    adminState.client = null;
    const { POST } = await import("@/app/api/harmony-demo/lead/route");
    const res = await POST(postLead(VALID));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("unavailable");
  });
});
