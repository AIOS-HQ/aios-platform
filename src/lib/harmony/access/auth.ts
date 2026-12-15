import "server-only";

import { getCurrentUser } from "@/lib/auth/user";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import type { AccessIdentity } from "./types";

/**
 * Resolve the caller's AIOS identity for the access API.
 *
 * Order: Bearer Supabase JWT first (external clients), then the cookie
 * session (web and any client that carries the session cookies). Returns
 * null when neither authenticates — callers answer 401 and never touch
 * Harmony on behalf of an unknown caller.
 */
export async function resolveAccessIdentity(
  request: Request,
  channel = "api",
): Promise<AccessIdentity | null> {
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ")
    ? header.slice(7).trim()
    : null;

  if (bearer) {
    const identity = await resolveBearerIdentity(bearer, channel);
    if (identity) return identity;
    // An explicitly presented but invalid token must not silently fall
    // back to a possibly unrelated cookie session.
    return null;
  }

  const user = await getCurrentUser().catch(() => null);
  if (!user) return null;
  const companyId = await resolvePrimaryCompanyId().catch(() => null);
  return { userId: user.id, companyId, mode: "session", channel };
}

async function resolveBearerIdentity(
  token: string,
  channel: string,
): Promise<AccessIdentity | null> {
  const admin = createAdminClient();
  if (!admin) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return null;
  const userId = data.user.id;
  const companyId = await resolveCompanyIdForUser(userId);
  return { userId, companyId, mode: "bearer", channel };
}

/**
 * Primary company for a user, resolved with the service-role client.
 * Service-role queries bypass RLS, so scope explicitly by user_id —
 * the same discipline the autonomy tick route documents.
 */
export async function resolveCompanyIdForUser(
  userId: string,
): Promise<string | null> {
  const admin = createAdminClient();
  if (!admin) return null;
  const { data: companies } = await admin
    .from("companies")
    .select("id")
    .eq("user_id", userId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(1);
  return (companies as { id: string }[] | null)?.[0]?.id ?? null;
}
