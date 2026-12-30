import "server-only";

/**
 * Harmony Endpoint — in-memory store (local demo / tests only).
 *
 * Mirrors store-supabase.ts semantics exactly, including JSON round-trip
 * behavior for params/result (values are structured-cloned in and out, as
 * jsonb would). Never used by the app routes.
 */
import type {
  EndpointAuditRecord,
  EndpointDeviceRow,
  EndpointEnrollmentCodeRow,
  EndpointFixRejectionRow,
  EndpointJobRow,
  EndpointPreApprovalPolicyRow,
  EndpointStore,
  NewDevice,
  NewFixRejection,
  NewJob,
  NewPreApprovalPolicy,
} from "./store";

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class MemoryEndpointStore implements EndpointStore {
  private codes = new Map<string, EndpointEnrollmentCodeRow>();
  private devices = new Map<string, EndpointDeviceRow>();
  private jobs = new Map<string, EndpointJobRow>();
  private audit: EndpointAuditRecord[] = [];
  private policies = new Map<string, EndpointPreApprovalPolicyRow>();
  private rejections = new Map<string, EndpointFixRejectionRow>();

  async putEnrollmentCode(row: EndpointEnrollmentCodeRow): Promise<void> {
    this.codes.set(row.codeHash, clone(row));
  }

  async getEnrollmentCode(codeHash: string): Promise<EndpointEnrollmentCodeRow | null> {
    const row = this.codes.get(codeHash);
    return row ? clone(row) : null;
  }

  async consumeEnrollmentCode(codeHash: string, usedAt: string): Promise<boolean> {
    const row = this.codes.get(codeHash);
    if (!row || row.usedAt) return false;
    row.usedAt = usedAt;
    return true;
  }

  async insertDevice(device: NewDevice): Promise<EndpointDeviceRow> {
    const row: EndpointDeviceRow = {
      id: crypto.randomUUID(),
      userId: device.userId,
      companyId: device.companyId,
      name: device.name,
      platform: device.platform,
      credentialHash: device.credentialHash,
      status: "active",
      enrolledAt: new Date().toISOString(),
      lastSeenAt: null,
    };
    this.devices.set(row.id, clone(row));
    return clone(row);
  }

  async getDevice(deviceId: string): Promise<EndpointDeviceRow | null> {
    const row = this.devices.get(deviceId);
    return row ? clone(row) : null;
  }

  async setDeviceStatus(
    deviceId: string,
    status: EndpointDeviceRow["status"],
  ): Promise<void> {
    const row = this.devices.get(deviceId);
    if (row) row.status = status;
  }

  async touchDevice(deviceId: string, at: string): Promise<void> {
    const row = this.devices.get(deviceId);
    if (row) row.lastSeenAt = at;
  }

  async listDevices(userId: string, companyId: string): Promise<EndpointDeviceRow[]> {
    return [...this.devices.values()]
      .filter((d) => d.userId === userId && d.companyId === companyId)
      .sort((a, b) => a.enrolledAt.localeCompare(b.enrolledAt))
      .map((d) => clone(d));
  }

  async insertJob(job: NewJob): Promise<EndpointJobRow> {
    const row: EndpointJobRow = {
      id: crypto.randomUUID(),
      deviceId: job.deviceId,
      userId: job.userId,
      companyId: job.companyId,
      operation: job.operation,
      params: clone(job.params),
      status: "queued",
      result: null,
      createdAt: new Date().toISOString(),
      claimedAt: null,
      completedAt: null,
    };
    this.jobs.set(row.id, clone(row));
    return clone(row);
  }

  async getJob(jobId: string): Promise<EndpointJobRow | null> {
    const row = this.jobs.get(jobId);
    return row ? clone(row) : null;
  }

  async listJobs(
    userId: string,
    companyId: string,
    limit: number,
  ): Promise<EndpointJobRow[]> {
    return [...this.jobs.values()]
      .filter((j) => j.userId === userId && j.companyId === companyId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((j) => clone(j));
  }

  async claimQueuedJobs(
    deviceId: string,
    at: string,
    limit: number,
  ): Promise<EndpointJobRow[]> {
    const claimed: EndpointJobRow[] = [];
    const queued = [...this.jobs.values()]
      .filter((j) => j.deviceId === deviceId && j.status === "queued")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const job of queued.slice(0, limit)) {
      job.status = "claimed";
      job.claimedAt = at;
      claimed.push(clone(job));
    }
    return claimed;
  }

  async finishJob(
    jobId: string,
    status: "completed" | "failed",
    result: unknown,
    at: string,
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "claimed") return false;
    job.status = status;
    job.result = clone(result ?? null);
    job.completedAt = at;
    return true;
  }

  async appendAudit(record: EndpointAuditRecord): Promise<void> {
    this.audit.push(clone(record));
  }

  async listAudit(): Promise<EndpointAuditRecord[]> {
    return clone(this.audit);
  }

  async insertPreApprovalPolicy(
    policy: NewPreApprovalPolicy,
  ): Promise<EndpointPreApprovalPolicyRow> {
    const row: EndpointPreApprovalPolicyRow = {
      id: crypto.randomUUID(),
      userId: policy.userId,
      companyId: policy.companyId,
      operations: [...policy.operations],
      status: "active",
      grantedBy: policy.grantedBy,
      grantedAt: policy.grantedAt,
      expiresAt: policy.expiresAt,
    };
    this.policies.set(row.id, clone(row));
    return clone(row);
  }

  async getStandingPreApprovalPolicy(
    userId: string,
    companyId: string,
    now: string,
  ): Promise<EndpointPreApprovalPolicyRow | null> {
    const inForce = [...this.policies.values()]
      .filter(
        (p) =>
          p.userId === userId &&
          p.companyId === companyId &&
          p.status === "active" &&
          (p.expiresAt === null || p.expiresAt > now),
      )
      .sort((a, b) => b.grantedAt.localeCompare(a.grantedAt));
    return inForce.length > 0 ? clone(inForce[0]) : null;
  }

  async setPreApprovalPolicyStatus(
    policyId: string,
    status: "active" | "revoked",
  ): Promise<void> {
    const row = this.policies.get(policyId);
    if (row) row.status = status;
  }

  async insertFixRejection(
    rejection: NewFixRejection,
  ): Promise<EndpointFixRejectionRow> {
    const row: EndpointFixRejectionRow = {
      id: crypto.randomUUID(),
      userId: rejection.userId,
      companyId: rejection.companyId,
      deviceId: rejection.deviceId,
      operation: rejection.operation,
      params: clone(rejection.params),
      approvalId: rejection.approvalId,
      reason: rejection.reason,
      rejectedAt: rejection.rejectedAt,
    };
    this.rejections.set(row.id, clone(row));
    return clone(row);
  }

  async listFixRejections(
    userId: string,
    companyId: string,
    deviceId: string,
    operation: string,
  ): Promise<EndpointFixRejectionRow[]> {
    return [...this.rejections.values()]
      .filter(
        (r) =>
          r.userId === userId &&
          r.companyId === companyId &&
          r.deviceId === deviceId &&
          r.operation === operation,
      )
      .sort((a, b) => b.rejectedAt.localeCompare(a.rejectedAt))
      .map((r) => clone(r));
  }
}
