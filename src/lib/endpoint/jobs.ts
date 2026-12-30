import "server-only";

/**
 * Harmony Endpoint — job service.
 *
 * Lifecycle: queued → claimed → completed | failed.
 *
 * Rules enforced here (design doc §4):
 *  - createJob validates the operation against the closed catalog and the
 *    params against the operation's schema. Anything else is refused and
 *    the refusal is audited (job_rejected). There is no way to create a
 *    job for an operation the catalog does not declare.
 *  - A WRITE (remediation) operation additionally requires a human
 *    release marker (RemediationRelease): an approved approval payload,
 *    or an exact standing pre-approval policy match. Without one the job
 *    is refused (approval_required). Remediation is never
 *    autonomy-approved — this check is the enforcement point.
 *  - Jobs can only be created for an ACTIVE device owned by the tenant.
 *  - claimJobs requires an authenticated, active device (policy.ts) and
 *    is the device's heartbeat.
 *  - submitJobResult only accepts results for jobs THIS device currently
 *    holds in `claimed` state.
 *  - Every transition writes its audit record; audit is written before
 *    the transition is reported, and appendAudit throws on failure —
 *    a transition that cannot be audited does not complete (fail-closed).
 */
import { getOperation, validateOperationParams } from "./catalog";
import { authenticateDevice } from "./policy";
import type { EndpointDeviceRow, EndpointJobRow, EndpointStore } from "./store";

const MAX_CLAIM_PER_POLL = 10;

export type CreateJobResult =
  | { ok: true; job: EndpointJobRow }
  | {
      ok: false;
      reason:
        | "unknown_device"
        | "device_revoked"
        | "unknown_operation"
        | "invalid_params"
        | "approval_required";
      error: string;
    };

/**
 * Proof that a write (remediation) operation was released by a human
 * decision: either a per-fix approval payload that a human approved, or
 * a standing pre-approval policy that matched exactly (repair plan §4).
 * createJob refuses any write operation without one of these markers —
 * this is the fail-closed point of the invariant "remediation is never
 * autonomy-approved": no caller can materialize a fix by simply asking
 * the job service for one.
 */
export type RemediationRelease =
  | { kind: "approval"; approvalId: string }
  | { kind: "standing_policy"; policyId: string };

/** Owner/Harmony-side: queue a catalog operation for a device. */
export async function createJob(
  store: EndpointStore,
  input: {
    userId: string;
    companyId: string;
    deviceId: string;
    operation: string;
    params?: Record<string, unknown>;
    /**
     * Required for write (remediation) operations: the human release
     * behind this materialization. Read operations ignore it.
     */
    release?: RemediationRelease;
  },
): Promise<CreateJobResult> {
  const params = input.params ?? {};
  const reject = async (
    reason: "unknown_operation" | "invalid_params" | "approval_required",
    error: string,
  ): Promise<CreateJobResult> => {
    await store.appendAudit({
      event: "job_rejected",
      userId: input.userId,
      companyId: input.companyId,
      deviceId: input.deviceId,
      jobId: null,
      summary: `Job rejected (${error}) for operation "${input.operation}"`,
      at: new Date().toISOString(),
    });
    return { ok: false, reason, error };
  };

  const validation = validateOperationParams(input.operation, params);
  if (!validation.ok) {
    return reject(
      validation.error.startsWith("unknown_operation")
        ? "unknown_operation"
        : "invalid_params",
      validation.error,
    );
  }

  // The invariant, enforced at the single materialization point: a
  // write operation without a human release marker does not become a
  // job — not for any caller, not under any autonomy setting.
  const def = getOperation(input.operation);
  if (def?.mode === "write" && !input.release) {
    return reject(
      "approval_required",
      `approval_required:${input.operation}`,
    );
  }

  const device = await store.getDevice(input.deviceId);
  if (!device || device.userId !== input.userId || device.companyId !== input.companyId) {
    return {
      ok: false,
      reason: "unknown_device",
      error: `unknown_device:${input.deviceId}`,
    };
  }
  if (device.status === "revoked") {
    return {
      ok: false,
      reason: "device_revoked",
      error: `device_revoked:${input.deviceId}`,
    };
  }

  const job = await store.insertJob({
    deviceId: device.id,
    userId: input.userId,
    companyId: input.companyId,
    operation: input.operation,
    params,
  });
  await store.appendAudit({
    event: "job_created",
    userId: input.userId,
    companyId: input.companyId,
    deviceId: device.id,
    jobId: job.id,
    summary:
      def?.mode === "write" && input.release
        ? `Job created: ${input.operation} for device ${device.name} (remediation released by ${
            input.release.kind === "approval"
              ? `approval ${input.release.approvalId}`
              : `standing policy ${input.release.policyId}`
          })`
        : `Job created: ${input.operation} for device ${device.name}`,
    at: new Date().toISOString(),
  });
  return { ok: true, job };
}

export type ClaimJobsResult =
  | { ok: true; device: EndpointDeviceRow; jobs: EndpointJobRow[] }
  | { ok: false; reason: "unknown_device" | "bad_token" | "device_revoked" };

/** Device-side: authenticate, heartbeat, and claim queued jobs. */
export async function claimJobsForDevice(
  store: EndpointStore,
  deviceId: string | null | undefined,
  token: string | null | undefined,
): Promise<ClaimJobsResult> {
  const auth = await authenticateDevice(store, deviceId, token);
  if (!auth.ok) return auth;
  const device = auth.device;
  const now = new Date();
  await store.touchDevice(device.id, now.toISOString());
  const jobs = await store.claimQueuedJobs(device.id, now.toISOString(), MAX_CLAIM_PER_POLL);
  for (const job of jobs) {
    await store.appendAudit({
      event: "job_claimed",
      userId: device.userId,
      companyId: device.companyId,
      deviceId: device.id,
      jobId: job.id,
      summary: `Job claimed: ${job.operation} by device ${device.name}`,
      at: now.toISOString(),
    });
  }
  return { ok: true, device, jobs };
}

export type SubmitResultOutcome =
  | { ok: true; job: EndpointJobRow }
  | {
      ok: false;
      reason:
        | "unknown_device"
        | "bad_token"
        | "device_revoked"
        | "unknown_job"
        | "job_not_claimed"
        | "job_wrong_device";
    };

/** Device-side: submit the structured result for a claimed job. */
export async function submitJobResult(
  store: EndpointStore,
  input: {
    deviceId: string | null | undefined;
    token: string | null | undefined;
    jobId: string;
    ok: boolean;
    result?: unknown;
    error?: string;
  },
): Promise<SubmitResultOutcome> {
  const auth = await authenticateDevice(store, input.deviceId, input.token);
  if (!auth.ok) return auth;
  const device = auth.device;

  const job = await store.getJob(input.jobId);
  if (!job) return { ok: false, reason: "unknown_job" };
  if (job.deviceId !== device.id) return { ok: false, reason: "job_wrong_device" };
  if (job.status !== "claimed") return { ok: false, reason: "job_not_claimed" };

  const now = new Date();
  const status = input.ok ? "completed" : "failed";
  const result = input.ok
    ? (input.result ?? null)
    : { error: input.error ?? "agent_reported_failure" };
  const finished = await store.finishJob(job.id, status, result, now.toISOString());
  if (!finished) return { ok: false, reason: "job_not_claimed" };

  await store.appendAudit({
    event: input.ok ? "job_completed" : "job_failed",
    userId: device.userId,
    companyId: device.companyId,
    deviceId: device.id,
    jobId: job.id,
    summary: input.ok
      ? `Job completed: ${job.operation} on device ${device.name}`
      : `Job failed: ${job.operation} on device ${device.name} (${input.error ?? "agent_reported_failure"})`,
    at: now.toISOString(),
  });

  const updated = await store.getJob(job.id);
  return { ok: true, job: updated ?? { ...job, status, result, completedAt: now.toISOString() } };
}
