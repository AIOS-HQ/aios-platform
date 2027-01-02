import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DEMO_PROFILES,
  DEMO_VERTICALS,
  resolveDemoVertical,
} from "@/lib/harmony/demo/profiles";
import { buildDemoSystemPrompt } from "@/lib/harmony/demo/prompt";

const providerState = vi.hoisted(() => ({
  real: true,
  calls: [] as { prompt: string; system?: string }[],
}));
vi.mock("@/lib/ai/provider", () => ({
  isRealProviderConfigured: () => providerState.real,
  getProvider: () => ({
    name: "fake",
    generate: async (prompt: string, system?: string) => {
      providerState.calls.push({ prompt, system });
      return "¡Hola! Claro que sí. ¿Te ayudo con algo más?";
    },
  }),
}));

vi.mock("@/lib/security/rate-limit", () => ({
  clientIp: () => "203.0.113.10",
  rateLimitDistributed: async () => ({
    ok: true,
    remaining: 9,
    resetAt: Date.now() + 60_000,
  }),
  rateLimit: () => ({ ok: true, remaining: 4, resetAt: Date.now() + 60_000 }),
}));

function post(body: unknown) {
  return new Request("http://test.local/api/harmony-demo/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("demo verticals — resolution", () => {
  it("passes through the four valid vertical ids", () => {
    for (const v of DEMO_VERTICALS) {
      expect(resolveDemoVertical(v)).toBe(v);
    }
  });

  it("falls back to real_estate for missing or malformed values", () => {
    expect(resolveDemoVertical(undefined)).toBe("real_estate");
    expect(resolveDemoVertical(null)).toBe("real_estate");
    expect(resolveDemoVertical("")).toBe("real_estate");
    expect(resolveDemoVertical("other")).toBe("real_estate");
    expect(resolveDemoVertical("REAL_ESTATE")).toBe("real_estate");
    expect(resolveDemoVertical("bogus")).toBe("real_estate");
    expect(resolveDemoVertical(42)).toBe("real_estate");
    expect(resolveDemoVertical({ vertical: "retail" })).toBe("real_estate");
  });
});

describe("demo verticals — profile data integrity", () => {
  it("ships exactly the four approved verticals", () => {
    expect(Object.keys(DEMO_PROFILES).sort()).toEqual(
      [...DEMO_VERTICALS].sort(),
    );
  });

  it("every profile carries concrete named items with prices and policies", () => {
    for (const v of DEMO_VERTICALS) {
      const p = DEMO_PROFILES[v];
      expect(p.vertical).toBe(v);
      expect(p.name.length).toBeGreaterThan(3);
      expect(p.items.length).toBeGreaterThanOrEqual(5);
      for (const item of p.items) {
        expect(item.title.length).toBeGreaterThan(2);
        expect(item.price).toMatch(/(RD\$|US\$)/);
        expect(item.price).toMatch(/\d/);
      }
      expect(p.policies.length).toBeGreaterThanOrEqual(3);
      expect(p.duties.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("the non-real-estate sample businesses are the approved fictional ones", () => {
    expect(DEMO_PROFILES.retail.name).toBe("Colmado El Sol");
    expect(DEMO_PROFILES.services.name).toBe("Salón Bella");
    expect(DEMO_PROFILES.restaurant.name).toBe("Restaurante El Fogón");
    expect(DEMO_PROFILES.real_estate.name).toBe("Inmobiliaria Brisa Caribe");
  });
});

describe("demo verticals — per-vertical prompt assembly", () => {
  it("defaults to the real-estate profile", () => {
    expect(buildDemoSystemPrompt()).toBe(buildDemoSystemPrompt("real_estate"));
    expect(buildDemoSystemPrompt()).toContain("Inmobiliaria Brisa Caribe");
  });

  it("renders each vertical's business, items and prices — and no other vertical's business", () => {
    const names = DEMO_VERTICALS.map((v) => DEMO_PROFILES[v].name);
    for (const v of DEMO_VERTICALS) {
      const system = buildDemoSystemPrompt(v);
      const profile = DEMO_PROFILES[v];
      expect(system).toContain(profile.name);
      for (const item of profile.items) {
        expect(system).toContain(item.price);
      }
      for (const other of names) {
        if (other !== profile.name) expect(system).not.toContain(other);
      }
    }
  });

  it("keeps the standing product rules in every vertical", () => {
    for (const v of DEMO_VERTICALS) {
      const system = buildDemoSystemPrompt(v);
      expect(system).toContain("NUNCA negocies precios");
      expect(system).toContain("documentos de identidad");
      expect(system).toContain("NUNCA pidas ni manejes dinero");
    }
  });

  it("retail carries the fiado hard rule — Harmony never approves credit herself", () => {
    const system = buildDemoSystemPrompt("retail");
    expect(system).toContain("El fiado NUNCA lo apruebas tú");
    expect(system).toContain("RD$490");
  });

  it("services and restaurant render their RD$ prices and vertical duties", () => {
    expect(buildDemoSystemPrompt("services")).toContain("RD$800");
    expect(buildDemoSystemPrompt("services")).toContain("AGENDAR LA CITA");
    expect(buildDemoSystemPrompt("restaurant")).toContain("RD$450");
    expect(buildDemoSystemPrompt("restaurant")).toContain("RESERVACIÓN");
  });
});

describe("demo verticals — scoping boundary (extended to the profiles module)", () => {
  it("no demo file imports the internal Harmony command surface", () => {
    const files = [
      "src/app/api/harmony-demo/chat/route.ts",
      "src/app/api/harmony-demo/lead/route.ts",
      "src/lib/harmony/demo/prompt.ts",
      "src/lib/harmony/demo/guardrails.ts",
      "src/lib/harmony/demo/sample-business.ts",
      "src/lib/harmony/demo/profiles.ts",
      "src/lib/harmony/demo/leads.ts",
    ];
    const forbidden =
      /from\s+"@\/lib\/harmony\/(operator|access|os|agents|autonomy)|runOperator|operator-actions|createWorkforceClient/;
    for (const f of files) {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      const imports = src
        .split("\n")
        .filter((l) => l.trimStart().startsWith("import"))
        .join("\n");
      expect(imports, f).not.toMatch(forbidden);
    }
  });
});

describe("demo verticals — chat route", () => {
  it("performs as the retail clerk when vertical=retail", async () => {
    providerState.calls = [];
    const { POST } = await import("@/app/api/harmony-demo/chat/route");
    const res = await POST(
      post({
        locale: "es",
        vertical: "retail",
        messages: [{ role: "user", content: "¿A cómo está el arroz?" }],
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(providerState.calls).toHaveLength(1);
    expect(providerState.calls[0].system).toContain("Colmado El Sol");
  });

  it("performs as the restaurant clerk when vertical=restaurant", async () => {
    providerState.calls = [];
    const { POST } = await import("@/app/api/harmony-demo/chat/route");
    const res = await POST(
      post({
        locale: "es",
        vertical: "restaurant",
        messages: [{ role: "user", content: "Quiero reservar una mesa" }],
      }),
    );
    expect(res.status).toBe(200);
    expect(providerState.calls).toHaveLength(1);
    expect(providerState.calls[0].system).toContain("Restaurante El Fogón");
  });

  it("falls back to the real-estate clerk for an unknown vertical", async () => {
    providerState.calls = [];
    const { POST } = await import("@/app/api/harmony-demo/chat/route");
    const res = await POST(
      post({
        locale: "es",
        vertical: "bogus",
        messages: [{ role: "user", content: "hola" }],
      }),
    );
    expect(res.status).toBe(200);
    expect(providerState.calls).toHaveLength(1);
    expect(providerState.calls[0].system).toContain("Inmobiliaria Brisa Caribe");
  });

  it("falls back to the real-estate clerk when vertical is absent", async () => {
    providerState.calls = [];
    const { POST } = await import("@/app/api/harmony-demo/chat/route");
    const res = await POST(
      post({ locale: "es", messages: [{ role: "user", content: "hola" }] }),
    );
    expect(res.status).toBe(200);
    expect(providerState.calls).toHaveLength(1);
    expect(providerState.calls[0].system).toContain("Inmobiliaria Brisa Caribe");
  });
});
