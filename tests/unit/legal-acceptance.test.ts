import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const adminState = vi.hoisted(() => ({
  available: true,
  upserts: [] as { table: string; row: Record<string, unknown>; options: unknown }[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    if (!adminState.available) return null;
    return {
      from: (table: string) => ({
        upsert: async (row: Record<string, unknown>, options: unknown) => {
          adminState.upserts.push({ table, row, options });
          return { error: null };
        },
      }),
    };
  },
}));

const migration = readFileSync(
  "supabase/migrations/20260815000000_legal_acceptances.sql",
  "utf8",
);
const signupForm = readFileSync("src/components/auth/signup-form.tsx", "utf8");
const authActions = readFileSync("src/lib/auth/actions.ts", "utf8");
const refundPage = readFileSync("src/app/refund/page.tsx", "utf8");
const termsPage = readFileSync("src/app/terms/page.tsx", "utf8");
const privacyPage = readFileSync("src/app/privacy/page.tsx", "utf8");
const footer = readFileSync("src/components/marketing/public-footer.tsx", "utf8");
const sitemap = readFileSync("src/app/sitemap.ts", "utf8");

describe("legal_acceptances migration", () => {
  it("creates the acceptance table with the spec'd record fields", () => {
    expect(migration).toContain("create table if not exists public.legal_acceptances");
    expect(migration).toContain("user_id uuid not null references auth.users(id) on delete cascade");
    expect(migration).toContain("document_version text not null");
    expect(migration).toContain("accepted_at timestamptz not null default now()");
  });

  it("makes recording idempotent via a (user_id, document_version) unique constraint", () => {
    expect(migration).toContain("unique (user_id, document_version)");
  });

  it("is owner-read / service-role-write, like the billing tables", () => {
    expect(migration).toContain("alter table public.legal_acceptances enable row level security");
    expect(migration).toContain('create policy "owner_select" on public.legal_acceptances');
    expect(migration).toContain("for select using (auth.uid() = user_id)");
    expect(migration).not.toMatch(/create policy[^;]*for (insert|update|delete)/i);
  });
});

describe("recordLegalAcceptance", () => {
  beforeEach(() => {
    adminState.available = true;
    adminState.upserts = [];
  });

  it("upserts the acceptance with the current TERMS_VERSION", async () => {
    const { recordLegalAcceptance } = await import("@/lib/legal/store");
    const { TERMS_VERSION } = await import("@/lib/legal");

    await recordLegalAcceptance("user-1");

    expect(adminState.upserts).toHaveLength(1);
    const { table, row, options } = adminState.upserts[0];
    expect(table).toBe("legal_acceptances");
    expect(row.user_id).toBe("user-1");
    expect(row.document_version).toBe(TERMS_VERSION);
    expect(typeof row.accepted_at).toBe("string");
    expect(Number.isNaN(Date.parse(row.accepted_at as string))).toBe(false);
    expect(options).toEqual({ onConflict: "user_id,document_version" });
  });

  it("is idempotent: a repeat call upserts the same conflict target", async () => {
    const { recordLegalAcceptance } = await import("@/lib/legal/store");

    await recordLegalAcceptance("user-1");
    await recordLegalAcceptance("user-1");

    expect(adminState.upserts).toHaveLength(2);
    for (const call of adminState.upserts) {
      expect(call.options).toEqual({ onConflict: "user_id,document_version" });
      expect(call.row.user_id).toBe("user-1");
    }
  });

  it("never throws when the admin client is unavailable", async () => {
    adminState.available = false;
    const { recordLegalAcceptance } = await import("@/lib/legal/store");

    await expect(recordLegalAcceptance("user-1")).resolves.toBeUndefined();
    expect(adminState.upserts).toHaveLength(0);
  });
});

describe("signup acceptance wiring", () => {
  it("renders a required Terms+Privacy checkbox that submits termsAccepted", () => {
    expect(signupForm).toContain('name="termsAccepted"');
    expect(signupForm).toContain("required");
    expect(signupForm).toContain('href="/terms"');
    expect(signupForm).toContain('href="/privacy"');
  });

  it("enforces acceptance in the signUp action before creating the account", () => {
    const checkAt = authActions.indexOf('formData.get("termsAccepted")');
    const signUpCallAt = authActions.indexOf("supabase.auth.signUp(");
    expect(checkAt).toBeGreaterThan(-1);
    expect(signUpCallAt).toBeGreaterThan(-1);
    expect(checkAt).toBeLessThan(signUpCallAt);
    expect(authActions).toContain('t("errors.termsNotAccepted")');
  });

  it("records acceptance for the created user", () => {
    expect(authActions).toContain("recordLegalAcceptance(data.user.id)");
  });
});

describe("legal pages", () => {
  it("publishes a /refund page with the legal configuration filled in", () => {
    expect(refundPage).not.toContain("[ALEX DECISION");
    expect(refundPage).not.toContain("[EFFECTIVE DATE]");
    expect(refundPage).not.toContain("[COMPANY NAME]");
    expect(refundPage).not.toContain("[CONTACT EMAIL]");
    expect(refundPage.replace(/\s+/g, " ")).toContain("NOVA MULTISERVICES SOLUTIONS LLC");
    expect(refundPage).toContain("14-day first-purchase guarantee");
    expect(refundPage).toContain("Cancel anytime");
  });

  it("publishes terms and privacy with no unresolved decision markers", () => {
    for (const page of [termsPage, privacyPage]) {
      expect(page).not.toContain("[ALEX DECISION");
      expect(page).not.toContain("[EFFECTIVE DATE]");
      expect(page).not.toContain("[COMPANY NAME]");
      expect(page).not.toContain("[CONTACT EMAIL]");
      // JSX wraps header text across lines; compare on normalized whitespace.
      expect(page.replace(/\s+/g, " ")).toContain("NOVA MULTISERVICES SOLUTIONS LLC");
    }
    expect(termsPage).toContain("laws of the Dominican Republic");
    expect(privacyPage).toContain("five (5) years");
  });

  it("shares the single TERMS_VERSION constant across the legal pages", () => {
    for (const page of [termsPage, privacyPage, refundPage]) {
      expect(page).toContain('from "@/lib/legal"');
      expect(page).toContain("TERMS_VERSION");
    }
  });

  it("links /refund everywhere terms and privacy are linked publicly", () => {
    expect(footer).toContain('{ href: "/refund", label: "Refunds" }');
    expect(footer).toContain('href="/refund"');
    expect(sitemap).toContain('"/refund"');
  });
});
