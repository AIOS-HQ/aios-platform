import { NextResponse } from "next/server";
import type { EndpointPlatform } from "@/lib/endpoint/catalog";
import { exchangeEnrollmentCode } from "@/lib/endpoint/device-registry";
import { SupabaseEndpointStore } from "@/lib/endpoint/store-supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Harmony Endpoint — device enrollment.
 *
 * POST { code, name, platform } → 201 { deviceId, token }.
 * The one-time enrollment code (issued by the owner in the app) is
 * exchanged for a per-device credential. The token is returned EXACTLY
 * ONCE, in this response; only its SHA-256 hash is stored. Bad, expired
 * or already-used codes answer 401 and enroll nobody (fail-closed).
 */
const PLATFORMS: EndpointPlatform[] = ["windows", "macos", "linux"];

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const { code, name, platform } = (body ?? {}) as {
    code?: unknown;
    name?: unknown;
    platform?: unknown;
  };
  if (
    typeof code !== "string" ||
    code.length === 0 ||
    typeof name !== "string" ||
    name.trim().length === 0 ||
    typeof platform !== "string" ||
    !PLATFORMS.includes(platform as EndpointPlatform)
  ) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }

  const result = await exchangeEnrollmentCode(new SupabaseEndpointStore(), {
    code,
    name: name.trim(),
    platform: platform as EndpointPlatform,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.reason }, { status: 401 });
  }
  return NextResponse.json(
    { deviceId: result.device.id, token: result.token },
    { status: 201 },
  );
}
