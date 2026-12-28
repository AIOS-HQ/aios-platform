import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Portable Harmony — external identity linking.
 *
 * The generic webhook bridge supplies AIOS user ids directly, because
 * linking its external identities is the bridge's job. The first-party
 * channel adapters (WhatsApp, Telegram, SMS, email) receive only the
 * sender's channel-side identity — a phone number, a Telegram user id,
 * an email address — so the access layer resolves it here:
 *
 * 1. An explicit link row in `harmony_channel_links`
 *    (channel, external_id) → user_id, written through the service
 *    role (see supabase/migrations/20260816000000_harmony_channel_links.sql).
 * 2. For email only, a fallback: the sender address matching the
 *    account email on `profiles` links the sender to that account.
 *    Phone/Telegram identities have no equivalent profile field, so
 *    they require an explicit link row.
 *
 * Resolution NEVER fabricates an identity: no link → null → the route
 * answers 401 without touching Harmony. A missing links table (the
 * migration not yet applied on a deployment) degrades to null the same
 * way — channels stay inert until linking exists, they never guess.
 */

/** Canonical phone form for linking: digits only (no "+", spaces, dashes). */
export function normalizePhoneId(value: string): string {
  return value.replace(/\D/g, "");
}

/** Canonical email form: bare address, trimmed, lowercased. */
export function normalizeEmailId(value: string): string {
  const match = value.match(/<([^>]+)>/);
  const bare = (match ? match[1] : value).trim().toLowerCase();
  return bare;
}

/** Canonical Telegram form: the numeric user id as a string. */
export function normalizeTelegramId(value: string | number): string {
  return String(value).trim();
}

export function normalizeExternalId(channel: string, externalId: string): string {
  if (channel === "whatsapp" || channel === "sms") {
    return normalizePhoneId(externalId);
  }
  if (channel === "email") return normalizeEmailId(externalId);
  if (channel === "telegram") return normalizeTelegramId(externalId);
  return externalId.trim();
}

export async function resolveLinkedUserId(
  channel: string,
  externalId: string,
): Promise<string | null> {
  const normalized = normalizeExternalId(channel, externalId);
  if (!normalized) return null;

  const admin = createAdminClient();
  if (!admin) return null;

  const { data: links, error: linkError } = await admin
    .from("harmony_channel_links")
    .select("user_id")
    .eq("channel", channel)
    .eq("external_id", normalized)
    .limit(1);
  if (!linkError) {
    const userId = (links as { user_id: string }[] | null)?.[0]?.user_id;
    if (userId) return userId;
  }

  if (channel === "email") {
    const { data: profiles, error: profileError } = await admin
      .from("profiles")
      .select("id")
      .eq("email", normalized)
      .limit(1);
    if (!profileError) {
      const userId = (profiles as { id: string }[] | null)?.[0]?.id;
      if (userId) return userId;
    }
  }

  return null;
}
