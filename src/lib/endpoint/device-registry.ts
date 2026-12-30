import "server-only";

/**
 * Harmony Endpoint — device registry: enrollment, revocation, heartbeat.
 *
 * Enrollment (design doc §3):
 *  1. The owner (authenticated in AIOS as themselves) issues a one-time
 *     enrollment code. Only the code's SHA-256 hash is stored, with the
 *     owner's user_id + company_id and a short expiry.
 *  2. The agent exchanges the code at POST /api/endpoint/enroll. The
 *     platform consumes the code and mints a per-device credential: a
 *     random token returned EXACTLY ONCE. Only its hash is stored.
 *  3. Revocation flips endpoint_devices.status to 'revoked' and is
 *     enforced by policy.ts on every subsequent request.
 *
 * Every registry transition writes its audit record BEFORE returning —
 * if the audit write throws, the caller sees the failure (fail-closed).
 */
import { randomBytes } from "node:crypto";
import type { EndpointPlatform } from "./catalog";
import { sha256Hex } from "./policy";
import type { EndpointDeviceRow, EndpointStore } from "./store";

export const ENROLLMENT_CODE_TTL_MS = 15 * 60 * 1000;

function newSecret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export interface IssuedEnrollmentCode {
  /** The raw code — shown to the owner once, never stored. */
  code: string;
  expiresAt: string;
}

/** Owner-side: issue a one-time enrollment code for a tenant. */
export async function issueEnrollmentCode(
  store: EndpointStore,
  owner: { userId: string; companyId: string },
  now = new Date(),
): Promise<IssuedEnrollmentCode> {
  const code = newSecret(24);
  const expiresAt = new Date(now.getTime() + ENROLLMENT_CODE_TTL_MS).toISOString();
  await store.putEnrollmentCode({
    codeHash: sha256Hex(code),
    userId: owner.userId,
    companyId: owner.companyId,
    expiresAt,
    usedAt: null,
  });
  await store.appendAudit({
    event: "enrollment_code_issued",
    userId: owner.userId,
    companyId: owner.companyId,
    deviceId: null,
    jobId: null,
    summary: `Enrollment code issued (expires ${expiresAt})`,
    at: now.toISOString(),
  });
  return { code, expiresAt };
}

export type EnrollResult =
  | { ok: true; device: EndpointDeviceRow; token: string }
  | { ok: false; reason: "invalid_code" | "expired_code" | "code_already_used" };

/**
 * Agent-side exchange: one-time code → device row + per-device token.
 * The token is returned once and never stored (only its hash is).
 */
export async function exchangeEnrollmentCode(
  store: EndpointStore,
  input: { code: string; name: string; platform: EndpointPlatform },
  now = new Date(),
): Promise<EnrollResult> {
  const codeHash = sha256Hex(input.code);
  const row = await store.getEnrollmentCode(codeHash);
  if (!row) return { ok: false, reason: "invalid_code" };
  if (row.usedAt) return { ok: false, reason: "code_already_used" };
  if (now.getTime() > Date.parse(row.expiresAt)) {
    return { ok: false, reason: "expired_code" };
  }
  // Consume BEFORE minting: if two exchanges race, only one wins.
  const consumed = await store.consumeEnrollmentCode(codeHash, now.toISOString());
  if (!consumed) return { ok: false, reason: "code_already_used" };

  const token = newSecret(32);
  const device = await store.insertDevice({
    userId: row.userId,
    companyId: row.companyId,
    name: input.name,
    platform: input.platform,
    credentialHash: sha256Hex(token),
  });
  await store.appendAudit({
    event: "device_enrolled",
    userId: device.userId,
    companyId: device.companyId,
    deviceId: device.id,
    jobId: null,
    summary: `Device enrolled: ${device.name} (${device.platform})`,
    at: now.toISOString(),
  });
  return { ok: true, device, token };
}

/** Owner-side: revoke a device. Enforced on its very next request. */
export async function revokeDevice(
  store: EndpointStore,
  device: EndpointDeviceRow,
  now = new Date(),
): Promise<void> {
  await store.setDeviceStatus(device.id, "revoked");
  await store.appendAudit({
    event: "device_revoked",
    userId: device.userId,
    companyId: device.companyId,
    deviceId: device.id,
    jobId: null,
    summary: `Device revoked: ${device.name}`,
    at: now.toISOString(),
  });
}

/** Liveness: a successful poll doubles as the device's heartbeat. */
export async function heartbeat(
  store: EndpointStore,
  device: EndpointDeviceRow,
  now = new Date(),
): Promise<void> {
  await store.touchDevice(device.id, now.toISOString());
}
