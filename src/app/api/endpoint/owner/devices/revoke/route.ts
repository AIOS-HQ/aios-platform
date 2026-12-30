import { NextResponse } from "next/server";
import { revokeOwnerDevice } from "@/lib/endpoint/owner";
import { resolveEndpointOwnerScope } from "@/lib/endpoint/owner-session";
import { SupabaseEndpointStore } from "@/lib/endpoint/store-supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Harmony Endpoint — owner: revoke one of your devices.
 *
 * POST (owner session) { deviceId } → { ok: true }. Revocation is
 * enforced on the device's very next poll or result submission (the
 * status is read fresh per request). A device id outside the caller's
 * tenant answers 404, indistinguishable from a nonexistent device.
 */
export async function POST(request: Request) {
  const resolved = await resolveEndpointOwnerScope();
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const { deviceId } = (body ?? {}) as { deviceId?: unknown };
  if (typeof deviceId !== "string" || deviceId.length === 0) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const result = await revokeOwnerDevice(new SupabaseEndpointStore(), resolved.scope, deviceId);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.reason },
      { status: result.reason === "unknown_device" ? 404 : 409 },
    );
  }
  return NextResponse.json({ ok: true, device: result.device });
}
