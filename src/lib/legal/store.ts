import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { TERMS_VERSION } from "@/lib/legal";

/**
 * Server-only legal acceptance persistence. Writes use the service-role admin
 * client (RLS bypass), mirroring `src/lib/billing/store.ts`: rows are READ by
 * their owner via RLS and WRITTEN only from server flows, because at signup
 * time a user who still has to confirm their email has no session, so an
 * RLS-scoped insert could not prove ownership. Recording never throws —
 * a bookkeeping failure is logged, not surfaced as a failed signup.
 */

/**
 * Record that a user accepted the legal documents at the given version.
 * Idempotent: the (user_id, document_version) unique constraint makes a
 * repeat call an upsert of the same row.
 */
export async function recordLegalAcceptance(
  userId: string,
  documentVersion: string = TERMS_VERSION,
): Promise<void> {
  const admin = createAdminClient();
  if (!admin) {
    console.error("[legal/store] recordLegalAcceptance: admin client unavailable");
    return;
  }
  const { error } = await admin.from("legal_acceptances").upsert(
    {
      user_id: userId,
      document_version: documentVersion,
      accepted_at: new Date().toISOString(),
    },
    { onConflict: "user_id,document_version" },
  );
  if (error) console.error("[legal/store] recordLegalAcceptance", error);
}
