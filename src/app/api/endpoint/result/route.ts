import { NextResponse } from "next/server";
import { submitJobResult } from "@/lib/endpoint/jobs";
import { SupabaseEndpointStore } from "@/lib/endpoint/store-supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Harmony Endpoint — device result submission.
 *
 * POST (device credential headers) { jobId, ok, result?, error? }.
 * Only results for jobs THIS device currently holds in `claimed` state
 * are accepted; anything else is refused (401 for auth failures, 409 for
 * job-state mismatches) and changes nothing.
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const { jobId, ok, result, error } = (body ?? {}) as {
    jobId?: unknown;
    ok?: unknown;
    result?: unknown;
    error?: unknown;
  };
  if (typeof jobId !== "string" || jobId.length === 0 || typeof ok !== "boolean") {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }

  const outcome = await submitJobResult(new SupabaseEndpointStore(), {
    deviceId: request.headers.get("x-endpoint-device-id"),
    token: request.headers.get("x-endpoint-token"),
    jobId,
    ok,
    result,
    error: typeof error === "string" ? error : undefined,
  });
  if (!outcome.ok) {
    const status =
      outcome.reason === "unknown_device" ||
      outcome.reason === "bad_token" ||
      outcome.reason === "device_revoked"
        ? 401
        : 409;
    return NextResponse.json({ error: outcome.reason }, { status });
  }
  return NextResponse.json({ accepted: true, status: outcome.job.status });
}
