import { NextResponse } from "next/server";
import { getOwnerDashboard } from "@/lib/endpoint/owner";
import { resolveEndpointOwnerScope } from "@/lib/endpoint/owner-session";
import { SupabaseEndpointStore } from "@/lib/endpoint/store-supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Harmony Endpoint — owner: diagnostic results history.
 *
 * GET (owner session) ?limit= → { jobs }, newest first. Tenant-scoped
 * to the caller's session; job results are the structured diagnostic
 * payloads the devices posted.
 */
export async function GET(request: Request) {
  const resolved = await resolveEndpointOwnerScope();
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  }
  const rawLimit = Number(new URL(request.url).searchParams.get("limit") ?? DEFAULT_LIMIT);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_LIMIT)
    : DEFAULT_LIMIT;
  const { jobs } = await getOwnerDashboard(new SupabaseEndpointStore(), resolved.scope, {
    jobLimit: limit,
  });
  return NextResponse.json({ jobs });
}
