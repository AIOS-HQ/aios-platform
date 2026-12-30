import { NextResponse } from "next/server";
import { issueOwnerEnrollmentCode } from "@/lib/endpoint/owner";
import { resolveEndpointOwnerScope } from "@/lib/endpoint/owner-session";
import { SupabaseEndpointStore } from "@/lib/endpoint/store-supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Harmony Endpoint — owner: issue a one-time enrollment code.
 *
 * POST (owner session) → 201 { code, expiresAt }. The raw code is
 * returned exactly once, in this response; only its SHA-256 hash is
 * stored. The owner runs the agent on the target machine and gives it
 * the code; the agent exchanges it at POST /api/endpoint/enroll for a
 * per-device credential. Generating a code is an audited owner action.
 */
export async function POST() {
  const resolved = await resolveEndpointOwnerScope();
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  }
  const issued = await issueOwnerEnrollmentCode(new SupabaseEndpointStore(), resolved.scope);
  return NextResponse.json(
    { code: issued.code, expiresAt: issued.expiresAt },
    { status: 201 },
  );
}
