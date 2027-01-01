import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Branding upload persistence — regression tests for the Jan 1, 2027 defect
 * where /settings/branding uploads showed "✓ Uploaded" but nothing survived
 * a page reload:
 *  - company logo/banner were never written anywhere durable, and the page
 *    never read a path back for them;
 *  - a failed profile persist still surfaced as success to the client.
 *
 * These tests drive the real server action (`completeUpload`) and the real
 * page read path (`getProfile`) against an in-memory profiles table, proving
 * write → read returns the asset for all three branding slots.
 */

const USER_ID = "11111111-1111-4111-8111-111111111111";

const db = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  failUpsert: false,
  dropWrites: false,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth/user", () => ({
  requireUser: vi.fn(async () => ({ id: USER_ID, email: "founder@example.com" })),
  getCurrentUser: vi.fn(async () => ({ id: USER_ID, email: "founder@example.com" })),
}));

vi.mock("@/lib/uploads/storage", () => ({
  createUploadUrl: vi.fn(async (userId: string, category: string, filename: string) => ({
    path: `${userId}/${category}/1700000000000-${filename}`,
    token: "signed-token",
    signedUrl: "https://storage.example/upload",
  })),
  getDownloadUrl: vi.fn(async (path: string) => `https://storage.example/download/${path}`),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: (table: string) => {
      if (table !== "profiles") throw new Error(`unexpected table ${table}`);
      return {
        upsert: async (row: Record<string, unknown>) => {
          if (db.failUpsert) return { error: { message: "database unavailable" } };
          if (!db.dropWrites) {
            const existing = db.rows.get(String(row.id)) ?? {};
            db.rows.set(String(row.id), { ...existing, ...row });
          }
          return { error: null };
        },
        select: (columns: string) => ({
          eq: (_key: string, value: string) => ({
            maybeSingle: async () => {
              const row = db.rows.get(value);
              if (!row) return { data: null, error: null };
              if (columns.trim() === "*") return { data: { ...row }, error: null };
              const picked: Record<string, unknown> = {};
              for (const column of columns.split(",")) {
                const name = column.trim();
                picked[name] = row[name] ?? null;
              }
              return { data: picked, error: null };
            },
          }),
        }),
      };
    },
  })),
}));

import { completeUpload } from "@/app/(app)/settings/branding/upload-action";
import { getProfile } from "@/lib/data/profile";

describe("branding upload persistence", () => {
  beforeEach(() => {
    db.rows.clear();
    db.failUpsert = false;
    db.dropWrites = false;
  });

  it("persists the profile photo so a fresh read returns it", async () => {
    const path = `${USER_ID}/profile/1700000000000-photo.jpg`;
    const url = await completeUpload("profile", path);
    expect(url).toBe(`https://storage.example/download/${path}`);

    const profile = await getProfile(USER_ID);
    expect(profile?.profile_photo_path).toBe(path);
  });

  it("persists the company logo so a fresh read returns it", async () => {
    const path = `${USER_ID}/company-logo/1700000000000-logo.png`;
    const url = await completeUpload("company-logo", path);
    expect(url).toBe(`https://storage.example/download/${path}`);

    const profile = await getProfile(USER_ID);
    expect(profile?.company_logo_path).toBe(path);
  });

  it("persists the company banner so a fresh read returns it", async () => {
    const path = `${USER_ID}/company-banner/1700000000000-banner.png`;
    const url = await completeUpload("company-banner", path);
    expect(url).toBe(`https://storage.example/download/${path}`);

    const profile = await getProfile(USER_ID);
    expect(profile?.company_banner_path).toBe(path);
  });

  it("keeps the three branding slots independent", async () => {
    await completeUpload("profile", `${USER_ID}/profile/1-photo.jpg`);
    await completeUpload("company-logo", `${USER_ID}/company-logo/2-logo.png`);
    await completeUpload("company-banner", `${USER_ID}/company-banner/3-banner.png`);

    const profile = await getProfile(USER_ID);
    expect(profile?.profile_photo_path).toBe(`${USER_ID}/profile/1-photo.jpg`);
    expect(profile?.company_logo_path).toBe(`${USER_ID}/company-logo/2-logo.png`);
    expect(profile?.company_banner_path).toBe(`${USER_ID}/company-banner/3-banner.png`);
  });

  it("rejects a path outside the caller's owner scope and stores nothing", async () => {
    const url = await completeUpload("company-logo", "someone-else/company-logo/logo.png");
    expect(url).toBeNull();
    expect(db.rows.size).toBe(0);
  });

  it("returns null when the persist itself fails (no false success)", async () => {
    db.failUpsert = true;
    const url = await completeUpload("profile", `${USER_ID}/profile/1700000000000-photo.jpg`);
    expect(url).toBeNull();
  });

  it("returns null when the write does not survive a read-back (silent-loss regression)", async () => {
    db.dropWrites = true;
    const url = await completeUpload("company-logo", `${USER_ID}/company-logo/1700000000000-logo.png`);
    expect(url).toBeNull();
  });

  it("does not write branding state for chat attachments", async () => {
    const path = `${USER_ID}/attachment/1700000000000-file.pdf`;
    const url = await completeUpload("attachment", path);
    expect(url).toBe(`https://storage.example/download/${path}`);
    expect(db.rows.size).toBe(0);
  });
});
