import "server-only";

/**
 * Harmony Endpoint — owner surface service (Phase A dashboard).
 *
 * The owner's side of the design (§3/§6): generate a one-time enrollment
 * code, see your devices, revoke one, and read the results history.
 * Everything here is scoped to ONE tenant (user_id + company_id from
 * the caller's authenticated session — resolved by the routes/page,
 * never asserted by a device or a request body).
 *
 * The views returned here deliberately exclude credential material:
 * `credentialHash` never leaves the service layer.
 */
import {
  issueEnrollmentCode,
  revokeDevice,
  type IssuedEnrollmentCode,
} from "./device-registry";
import type { EndpointDeviceRow, EndpointJobRow, EndpointStore } from "./store";

export interface EndpointOwnerScope {
  userId: string;
  companyId: string;
}

export interface OwnerDeviceView {
  id: string;
  name: string;
  platform: EndpointDeviceRow["platform"];
  status: EndpointDeviceRow["status"];
  enrolledAt: string;
  lastSeenAt: string | null;
  /**
   * Posture fact only (design §3): the device has not polled within the
   * display threshold. Staleness never changes trust — revocation does.
   */
  stale: boolean;
}

export interface OwnerJobView {
  id: string;
  deviceId: string;
  deviceName: string;
  operation: string;
  status: EndpointJobRow["status"];
  result: unknown;
  createdAt: string;
  claimedAt: string | null;
  completedAt: string | null;
}

/**
 * Display threshold for the stale flag: the agent's default poll
 * interval is 30 s, so 10 minutes is ~20 missed polls. A display
 * choice for the dashboard, not a security parameter.
 */
export const DEVICE_STALE_AFTER_MS = 10 * 60 * 1000;

const DEFAULT_JOB_HISTORY_LIMIT = 50;

function toDeviceView(row: EndpointDeviceRow, now: Date): OwnerDeviceView {
  const stale =
    row.status === "active" &&
    (row.lastSeenAt === null ||
      now.getTime() - Date.parse(row.lastSeenAt) > DEVICE_STALE_AFTER_MS);
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    status: row.status,
    enrolledAt: row.enrolledAt,
    lastSeenAt: row.lastSeenAt,
    stale,
  };
}

function toJobView(row: EndpointJobRow, deviceName: string): OwnerJobView {
  return {
    id: row.id,
    deviceId: row.deviceId,
    deviceName,
    operation: row.operation,
    status: row.status,
    result: row.result,
    createdAt: row.createdAt,
    claimedAt: row.claimedAt,
    completedAt: row.completedAt,
  };
}

/** Issue a one-time enrollment code for the owner's tenant. */
export async function issueOwnerEnrollmentCode(
  store: EndpointStore,
  owner: EndpointOwnerScope,
): Promise<IssuedEnrollmentCode> {
  return issueEnrollmentCode(store, owner);
}

/** The dashboard read: the tenant's devices + recent job history. */
export async function getOwnerDashboard(
  store: EndpointStore,
  owner: EndpointOwnerScope,
  opts?: { jobLimit?: number; now?: Date },
): Promise<{ devices: OwnerDeviceView[]; jobs: OwnerJobView[] }> {
  const now = opts?.now ?? new Date();
  const [devices, jobs] = await Promise.all([
    store.listDevices(owner.userId, owner.companyId),
    store.listJobs(owner.userId, owner.companyId, opts?.jobLimit ?? DEFAULT_JOB_HISTORY_LIMIT),
  ]);
  const nameById = new Map(devices.map((d) => [d.id, d.name]));
  return {
    devices: devices.map((d) => toDeviceView(d, now)),
    jobs: jobs.map((j) => toJobView(j, nameById.get(j.deviceId) ?? j.deviceId)),
  };
}

export type RevokeOwnerDeviceResult =
  | { ok: true; device: OwnerDeviceView }
  | { ok: false; reason: "unknown_device" | "already_revoked" };

/**
 * Revoke one of the owner's own devices. A device id outside the
 * caller's tenant is indistinguishable from a nonexistent one
 * (unknown_device) — the surface never confirms another tenant's rows.
 */
export async function revokeOwnerDevice(
  store: EndpointStore,
  owner: EndpointOwnerScope,
  deviceId: string,
): Promise<RevokeOwnerDeviceResult> {
  const device = await store.getDevice(deviceId);
  if (!device || device.userId !== owner.userId || device.companyId !== owner.companyId) {
    return { ok: false, reason: "unknown_device" };
  }
  if (device.status === "revoked") {
    return { ok: false, reason: "already_revoked" };
  }
  await revokeDevice(store, device);
  const updated = await store.getDevice(device.id);
  return {
    ok: true,
    device: toDeviceView(updated ?? { ...device, status: "revoked" }, new Date()),
  };
}
