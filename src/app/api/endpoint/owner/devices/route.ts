import { NextResponse } from "next/server";
import { getOwnerDashboard } from "@/lib/endpoint/owner";
import { resolveEndpointOwnerScope } from "@/lib/endpoint/owner-session";
import { SupabaseEndpointStore } from "@/lib/endpoint/store-supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Harmony Endpoint — owner: list your enrolled devices.
 *
 * GET (owner session) → { devices }. Tenant-scoped to the caller's
 * session; the response carries no credential material (hashes never
 * leave the service layer).
 */
export async function GET() {
  const resolved = await resolveEndpointOwnerScope();
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  }
  const { devices } = await getOwnerDashboard(new SupabaseEndpointStore(), resolved.scope, {
    jobLimit: 0,
  });
  return NextResponse.json({ devices });
}
