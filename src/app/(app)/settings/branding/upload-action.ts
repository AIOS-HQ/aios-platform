"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/user";
import { createClient } from "@/lib/supabase/server";
import {
  createUploadUrl,
  getDownloadUrl,
  type UploadCategory,
} from "@/lib/uploads/storage";

/**
 * Founder Experience (P6) — upload server actions. Issue an owner-scoped signed
 * upload ticket (the client uploads directly to Storage) and resolve a signed
 * preview URL. Owner-scoped via requireUser + the bucket RLS; no secrets cross
 * the wire beyond the one-time signed token.
 */

export interface UploadTicket {
  path: string;
  token: string;
}

export async function requestUploadTicket(
  category: UploadCategory,
  filename: string,
): Promise<UploadTicket | null> {
  const user = await requireUser();
  const target = await createUploadUrl(user.id, category, filename);
  if (!target) return null;
  return { path: target.path, token: target.token };
}

export async function resolveUploadUrl(path: string): Promise<string | null> {
  await requireUser();
  return getDownloadUrl(path, 3600);
}

/**
 * Branding categories persist their storage path on the founder's profile
 * row (the same record that carries the profile photo), so a fresh page load
 * can read the path back and mint a signed URL. Before this mapping covered
 * all three slots, `completeUpload` persisted ONLY the profile photo: the
 * company logo/banner writes went nowhere durable and the page never read a
 * path back for them, so those slots rendered empty after every reload.
 * "attachment" is deliberately absent — chat attachments are not branding
 * state and keep the previous behaviour (signed URL only, nothing stored).
 */
export const BRANDING_PATH_COLUMNS: Partial<Record<UploadCategory, string>> = {
  profile: "profile_photo_path",
  "company-logo": "company_logo_path",
  "company-banner": "company_banner_path",
};

export async function completeUpload(
  category: UploadCategory,
  path: string,
): Promise<string | null> {
  const user = await requireUser();
  if (!path.startsWith(`${user.id}/${category}/`)) return null;

  const column = BRANDING_PATH_COLUMNS[category];
  if (column) {
    const supabase = await createClient();
    const { error } = await supabase
      .from("profiles")
      .upsert(
        { id: user.id, email: user.email, [column]: path },
        { onConflict: "id" },
      );
    if (error) {
      console.error("[branding-upload] completeUpload persist", error.message);
      return null;
    }

    // Verify the write landed before reporting success: re-read the row and
    // require the stored path to be the one just written. A branding upload
    // is only "complete" when a fresh read returns the asset — previously a
    // failed persist could still surface to the client as a successful
    // upload, and the loss only became visible on the next page load.
    const { data, error: readError } = await supabase
      .from("profiles")
      .select(column)
      .eq("id", user.id)
      .maybeSingle();
    const stored = (data as Record<string, unknown> | null)?.[column];
    if (readError || stored !== path) {
      console.error(
        "[branding-upload] completeUpload verify failed",
        readError?.message ?? `stored path mismatch for ${column}`,
      );
      return null;
    }

    revalidatePath("/", "layout");
    revalidatePath("/settings/branding");
  }

  return getDownloadUrl(path, 3600);
}
