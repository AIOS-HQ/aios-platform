import "server-only";

/**
 * Harmony Endpoint — fail-closed policy guard.
 *
 * Every device-facing operation passes through here first. The rules are
 * absolute (design doc §4):
 *  - no valid device credential → nothing (no job data, no state change);
 *  - revoked device → nothing, effective on the very next request
 *    (status is read fresh from the store on every call);
 *  - unknown operation / invalid params → rejected at job creation
 *    (enforced in jobs.ts via the catalog).
 *
 * Auth rejections are themselves audited when a device row exists to
 * attribute them to; an unknown device id has no tenant to audit under
 * and is simply refused.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { EndpointDeviceRow, EndpointStore } from "./store";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hashesEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export type DeviceAuthResult =
  | { ok: true; device: EndpointDeviceRow }
  | { ok: false; reason: "unknown_device" | "bad_token" | "device_revoked" };

/**
 * Authenticate a device by id + raw token. The token is hashed and
 * compared in constant time against the stored hash; the raw token is
 * never stored or logged.
 */
export async function authenticateDevice(
  store: EndpointStore,
  deviceId: string | null | undefined,
  token: string | null | undefined,
): Promise<DeviceAuthResult> {
  if (!deviceId || !token) return { ok: false, reason: "unknown_device" };
  const device = await store.getDevice(deviceId);
  if (!device) return { ok: false, reason: "unknown_device" };
  if (device.status === "revoked") {
    await auditAuthRejection(store, device, "revoked device attempted access");
    return { ok: false, reason: "device_revoked" };
  }
  if (!hashesEqual(sha256Hex(token), device.credentialHash)) {
    await auditAuthRejection(store, device, "bad device token presented");
    return { ok: false, reason: "bad_token" };
  }
  return { ok: true, device };
}

async function auditAuthRejection(
  store: EndpointStore,
  device: EndpointDeviceRow,
  summary: string,
): Promise<void> {
  // Best-effort: the rejection stands even if the audit write fails —
  // refusing access must never depend on a successful write. (Granting
  // access is the direction that fails closed; see jobs.ts.)
  try {
    await store.appendAudit({
      event: "auth_rejected",
      userId: device.userId,
      companyId: device.companyId,
      deviceId: device.id,
      jobId: null,
      summary,
      at: new Date().toISOString(),
    });
  } catch (e) {
    console.error("[endpoint] auth rejection audit failed", e);
  }
}
