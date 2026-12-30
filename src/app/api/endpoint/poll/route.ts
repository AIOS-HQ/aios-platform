import { NextResponse } from "next/server";
import { claimJobsForDevice } from "@/lib/endpoint/jobs";
import { SupabaseEndpointStore } from "@/lib/endpoint/store-supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Harmony Endpoint — device poll.
 *
 * The agent polls with its per-device credential (headers
 * x-endpoint-device-id + x-endpoint-token). The platform authenticates
 * the device, records the heartbeat, atomically claims its queued jobs
 * and returns them. Any auth/policy failure answers 401 with NO job
 * data and NO state change (fail-closed). AIOS never initiates a
 * connection to a device; polling is the only direction.
 */
export async function POST(request: Request) {
  const result = await claimJobsForDevice(
    new SupabaseEndpointStore(),
    request.headers.get("x-endpoint-device-id"),
    request.headers.get("x-endpoint-token"),
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.reason }, { status: 401 });
  }
  return NextResponse.json({
    jobs: result.jobs.map((job) => ({
      id: job.id,
      operation: job.operation,
      params: job.params,
    })),
  });
}
