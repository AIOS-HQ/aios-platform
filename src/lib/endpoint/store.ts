import "server-only";

/**
 * Harmony Endpoint — store seam.
 *
 * All endpoint persistence goes through this interface so the service
 * layer (device-registry.ts, jobs.ts, policy.ts) is identical in the app
 * and in local tests/demo:
 *  - store-supabase.ts — the app implementation (workforce client,
 *    endpoint_devices / endpoint_jobs tables; audit records land in
 *    activity_events, the table emitActivity writes).
 *  - store-memory.ts  — in-memory implementation for the local demo.
 *
 * Tenant rule: every device/job row carries user_id + company_id copied
 * from the enrollment code's owner. They are never asserted by a device.
 */
import type { EndpointPlatform } from "./catalog";

export type EndpointDeviceStatus = "active" | "revoked";
export type EndpointJobStatus = "queued" | "claimed" | "completed" | "failed";

export interface EndpointDeviceRow {
  id: string;
  userId: string;
  companyId: string;
  name: string;
  platform: EndpointPlatform;
  /** SHA-256 hex of the device token. The raw token is never stored. */
  credentialHash: string;
  status: EndpointDeviceStatus;
  enrolledAt: string;
  lastSeenAt: string | null;
}

export interface EndpointJobRow {
  id: string;
  deviceId: string;
  userId: string;
  companyId: string;
  operation: string;
  params: Record<string, unknown>;
  status: EndpointJobStatus;
  result: unknown;
  createdAt: string;
  claimedAt: string | null;
  completedAt: string | null;
}

export interface EndpointEnrollmentCodeRow {
  /** SHA-256 hex of the one-time enrollment code. */
  codeHash: string;
  userId: string;
  companyId: string;
  expiresAt: string;
  usedAt: string | null;
}

export type EndpointAuditEvent =
  | "enrollment_code_issued"
  | "device_enrolled"
  | "device_revoked"
  | "device_heartbeat"
  | "job_created"
  | "job_claimed"
  | "job_completed"
  | "job_failed"
  | "job_rejected"
  | "auth_rejected"
  /* Remediation lane (repair plan §2/§4) */
  | "remediation_proposed"
  | "remediation_released_preapproval"
  | "remediation_materialized"
  | "remediation_rejected"
  | "remediation_refused";

export interface EndpointAuditRecord {
  event: EndpointAuditEvent;
  userId: string;
  companyId: string;
  deviceId: string | null;
  jobId: string | null;
  summary: string;
  at: string;
}

export interface NewDevice {
  userId: string;
  companyId: string;
  name: string;
  platform: EndpointPlatform;
  credentialHash: string;
}

export interface NewJob {
  deviceId: string;
  userId: string;
  companyId: string;
  operation: string;
  params: Record<string, unknown>;
}

/**
 * A standing pre-approval policy (repair plan §4.4): a human's approval,
 * written and signed in advance, for a NAMED list of operations, scoped
 * to ONE tenant (user_id + company_id — the policy can only ever cover
 * devices owned by that same tenant). Stored, revocable, optionally
 * time-bounded. The record alone never releases a fix: the release rule
 * in remediation.ts additionally enforces the code-level ceiling of
 * operations a standing policy may cover at all.
 */
export interface EndpointPreApprovalPolicyRow {
  id: string;
  userId: string;
  companyId: string;
  /** Operation ids named in writing by the policy. */
  operations: string[];
  status: "active" | "revoked";
  /** Identity of the human who granted the policy. */
  grantedBy: string;
  grantedAt: string;
  expiresAt: string | null;
}

export interface NewPreApprovalPolicy {
  userId: string;
  companyId: string;
  operations: string[];
  grantedBy: string;
  grantedAt: string;
  expiresAt: string | null;
}

/**
 * A rejected fix, remembered (repair plan §2.2 step 4 / §6.4): the same
 * fix must not be re-proposed blindly on the same device — a later
 * proposal for the same device + operation surfaces this record to the
 * approver.
 */
export interface EndpointFixRejectionRow {
  id: string;
  userId: string;
  companyId: string;
  deviceId: string;
  operation: string;
  params: Record<string, unknown>;
  approvalId: string;
  reason: string;
  rejectedAt: string;
}

export interface NewFixRejection {
  userId: string;
  companyId: string;
  deviceId: string;
  operation: string;
  params: Record<string, unknown>;
  approvalId: string;
  reason: string;
  rejectedAt: string;
}

export interface EndpointStore {
  /* Enrollment codes */
  putEnrollmentCode(row: EndpointEnrollmentCodeRow): Promise<void>;
  getEnrollmentCode(codeHash: string): Promise<EndpointEnrollmentCodeRow | null>;
  /** Atomically mark a code used. Returns false if it was already used. */
  consumeEnrollmentCode(codeHash: string, usedAt: string): Promise<boolean>;

  /* Devices */
  insertDevice(device: NewDevice): Promise<EndpointDeviceRow>;
  getDevice(deviceId: string): Promise<EndpointDeviceRow | null>;
  setDeviceStatus(deviceId: string, status: EndpointDeviceStatus): Promise<void>;
  touchDevice(deviceId: string, at: string): Promise<void>;
  /** Owner-side listing (dashboard): one tenant's devices, oldest first. */
  listDevices(userId: string, companyId: string): Promise<EndpointDeviceRow[]>;

  /* Jobs */
  insertJob(job: NewJob): Promise<EndpointJobRow>;
  getJob(jobId: string): Promise<EndpointJobRow | null>;
  /** Owner-side listing (results history): one tenant's jobs, newest first. */
  listJobs(userId: string, companyId: string, limit: number): Promise<EndpointJobRow[]>;
  /** queued → claimed for one device, oldest first. */
  claimQueuedJobs(deviceId: string, at: string, limit: number): Promise<EndpointJobRow[]>;
  /** claimed → completed/failed. Returns false if the job was not claimed. */
  finishJob(
    jobId: string,
    status: "completed" | "failed",
    result: unknown,
    at: string,
  ): Promise<boolean>;

  /**
   * Audit. MUST throw on persistence failure: the service layer treats an
   * audit failure as a failed transition (fail-closed — a job that cannot
   * be audited does not run).
   */
  appendAudit(record: EndpointAuditRecord): Promise<void>;
  listAudit(): Promise<EndpointAuditRecord[]>;

  /* Standing pre-approval policies (repair plan §4.4) */
  insertPreApprovalPolicy(
    policy: NewPreApprovalPolicy,
  ): Promise<EndpointPreApprovalPolicyRow>;
  /**
   * The tenant's standing policy, if one is in force: status "active"
   * and not expired at `now`. At most one policy per tenant is expected;
   * if several exist, the most recently granted wins.
   */
  getStandingPreApprovalPolicy(
    userId: string,
    companyId: string,
    now: string,
  ): Promise<EndpointPreApprovalPolicyRow | null>;
  setPreApprovalPolicyStatus(
    policyId: string,
    status: "active" | "revoked",
  ): Promise<void>;

  /* Rejected-fix memory (repair plan §2.2 / §6.4) */
  insertFixRejection(rejection: NewFixRejection): Promise<EndpointFixRejectionRow>;
  /** Prior rejections for one device + operation, newest first. */
  listFixRejections(
    userId: string,
    companyId: string,
    deviceId: string,
    operation: string,
  ): Promise<EndpointFixRejectionRow[]>;
}
