import "server-only";

/**
 * Harmony Endpoint — Supabase store (the app implementation).
 *
 * Client resolution: this store ALWAYS uses the service-role admin
 * client (createAdminClient), in every context — web request, API
 * route, and the standalone worker alike. It deliberately does NOT
 * follow the workforce pattern (createWorkforceClient): every
 * endpoint surface runs in the web app, including the device-facing
 * routes (enroll / poll / result), which authenticate devices at the
 * API layer and hold NO user session at all, so a cookie-bound RLS
 * client can neither serve them (no session to bind) nor read the
 * endpoint tables (the `authenticated` role holds no privileges on
 * them — the dashboard's permission-denied failure in production).
 * The admin client is safe here because this store is only reached
 * server-side (note the "server-only" import), every query is
 * tenant-scoped by explicit user_id/company_id/device filters in the
 * service layer, devices authenticate at the API layer against
 * credential hashes (see device-registry.ts) and never touch the
 * database, and the audit inserts into activity_events already assume
 * a privileged writer. If the admin client cannot be built (service-
 * role key not configured), db() throws — fail-closed, never a silent
 * fallback to the cookie client.
 *
 * Audit records are written to activity_events — the same table and
 * column mapping emitActivity uses (src/lib/harmony/os/events.ts) — but
 * with a DIRECT insert that throws on error: emitActivity is deliberately
 * fire-and-forget, while the endpoint path is fail-closed (a transition
 * that cannot be audited must not happen, so jobs.ts needs the throw).
 *
 * NOTE: enrollment codes are read/written against the
 * `endpoint_enrollment_codes` table (code_hash pk, user_id, company_id,
 * expires_at, used_at), created by the Phase A follow-up migration
 * 20261229010000_harmony_endpoint_enrollment_codes.sql. That migration
 * must be applied (through the curated production process) before the
 * enroll route is exercised against a real database. The local demo
 * uses store-memory.ts and does not need it. The remediation lane's
 * tables (endpoint_preapproval_policies, endpoint_fix_rejections) come
 * from 20261230010000_harmony_endpoint_remediation.sql, same posture.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import type { SupabaseClient } from "@supabase/supabase-js";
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

async function db(): Promise<SupabaseClient> {
  const admin = createAdminClient();
  if (!admin) {
    throw new Error(
      "[endpoint] Supabase admin client unavailable: SUPABASE_SERVICE_ROLE_KEY is not configured.",
    );
  }
  return admin;
}

interface DeviceDbRow {
  id: string;
  user_id: string;
  company_id: string;
  name: string;
  platform: EndpointDeviceRow["platform"];
  credential_hash: string;
  status: EndpointDeviceRow["status"];
  enrolled_at: string;
  last_seen_at: string | null;
}

interface JobDbRow {
  id: string;
  device_id: string;
  user_id: string;
  company_id: string;
  operation: string;
  params: Record<string, unknown>;
  status: EndpointJobRow["status"];
  result: unknown;
  created_at: string;
  claimed_at: string | null;
  completed_at: string | null;
}

function toDevice(row: DeviceDbRow): EndpointDeviceRow {
  return {
    id: row.id,
    userId: row.user_id,
    companyId: row.company_id,
    name: row.name,
    platform: row.platform,
    credentialHash: row.credential_hash,
    status: row.status,
    enrolledAt: row.enrolled_at,
    lastSeenAt: row.last_seen_at,
  };
}

function toJob(row: JobDbRow): EndpointJobRow {
  return {
    id: row.id,
    deviceId: row.device_id,
    userId: row.user_id,
    companyId: row.company_id,
    operation: row.operation,
    params: row.params ?? {},
    status: row.status,
    result: row.result ?? null,
    createdAt: row.created_at,
    claimedAt: row.claimed_at,
    completedAt: row.completed_at,
  };
}

interface PolicyDbRow {
  id: string;
  user_id: string;
  company_id: string;
  operations: string[];
  status: EndpointPreApprovalPolicyRow["status"];
  granted_by: string;
  granted_at: string;
  expires_at: string | null;
}

interface RejectionDbRow {
  id: string;
  user_id: string;
  company_id: string;
  device_id: string;
  operation: string;
  params: Record<string, unknown>;
  approval_id: string;
  reason: string;
  rejected_at: string;
}

function toPolicy(row: PolicyDbRow): EndpointPreApprovalPolicyRow {
  return {
    id: row.id,
    userId: row.user_id,
    companyId: row.company_id,
    operations: row.operations ?? [],
    status: row.status,
    grantedBy: row.granted_by,
    grantedAt: row.granted_at,
    expiresAt: row.expires_at,
  };
}

function toRejection(row: RejectionDbRow): EndpointFixRejectionRow {
  return {
    id: row.id,
    userId: row.user_id,
    companyId: row.company_id,
    deviceId: row.device_id,
    operation: row.operation,
    params: row.params ?? {},
    approvalId: row.approval_id,
    reason: row.reason,
    rejectedAt: row.rejected_at,
  };
}

export class SupabaseEndpointStore implements EndpointStore {
  async putEnrollmentCode(row: EndpointEnrollmentCodeRow): Promise<void> {
    const supabase = await db();
    const { error } = await supabase.from("endpoint_enrollment_codes").insert({
      code_hash: row.codeHash,
      user_id: row.userId,
      company_id: row.companyId,
      expires_at: row.expiresAt,
      used_at: row.usedAt,
    });
    if (error) throw new Error(`[endpoint] putEnrollmentCode: ${error.message}`);
  }

  async getEnrollmentCode(
    codeHash: string,
  ): Promise<EndpointEnrollmentCodeRow | null> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_enrollment_codes")
      .select("code_hash, user_id, company_id, expires_at, used_at")
      .eq("code_hash", codeHash)
      .maybeSingle();
    if (error) throw new Error(`[endpoint] getEnrollmentCode: ${error.message}`);
    if (!data) return null;
    const row = data as {
      code_hash: string;
      user_id: string;
      company_id: string;
      expires_at: string;
      used_at: string | null;
    };
    return {
      codeHash: row.code_hash,
      userId: row.user_id,
      companyId: row.company_id,
      expiresAt: row.expires_at,
      usedAt: row.used_at,
    };
  }

  async consumeEnrollmentCode(codeHash: string, usedAt: string): Promise<boolean> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_enrollment_codes")
      .update({ used_at: usedAt })
      .eq("code_hash", codeHash)
      .is("used_at", null)
      .select("code_hash");
    if (error) throw new Error(`[endpoint] consumeEnrollmentCode: ${error.message}`);
    return (data ?? []).length > 0;
  }

  async insertDevice(device: NewDevice): Promise<EndpointDeviceRow> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_devices")
      .insert({
        user_id: device.userId,
        company_id: device.companyId,
        name: device.name,
        platform: device.platform,
        credential_hash: device.credentialHash,
      })
      .select("*")
      .single();
    if (error) throw new Error(`[endpoint] insertDevice: ${error.message}`);
    return toDevice(data as DeviceDbRow);
  }

  async getDevice(deviceId: string): Promise<EndpointDeviceRow | null> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_devices")
      .select("*")
      .eq("id", deviceId)
      .maybeSingle();
    if (error) throw new Error(`[endpoint] getDevice: ${error.message}`);
    return data ? toDevice(data as DeviceDbRow) : null;
  }

  async setDeviceStatus(
    deviceId: string,
    status: EndpointDeviceRow["status"],
  ): Promise<void> {
    const supabase = await db();
    const { error } = await supabase
      .from("endpoint_devices")
      .update({ status })
      .eq("id", deviceId);
    if (error) throw new Error(`[endpoint] setDeviceStatus: ${error.message}`);
  }

  async touchDevice(deviceId: string, at: string): Promise<void> {
    const supabase = await db();
    const { error } = await supabase
      .from("endpoint_devices")
      .update({ last_seen_at: at })
      .eq("id", deviceId);
    if (error) throw new Error(`[endpoint] touchDevice: ${error.message}`);
  }

  async listDevices(userId: string, companyId: string): Promise<EndpointDeviceRow[]> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_devices")
      .select("*")
      .eq("user_id", userId)
      .eq("company_id", companyId)
      .order("enrolled_at", { ascending: true });
    if (error) throw new Error(`[endpoint] listDevices: ${error.message}`);
    return (data ?? []).map((row) => toDevice(row as DeviceDbRow));
  }

  async insertJob(job: NewJob): Promise<EndpointJobRow> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_jobs")
      .insert({
        device_id: job.deviceId,
        user_id: job.userId,
        company_id: job.companyId,
        operation: job.operation,
        params: job.params,
      })
      .select("*")
      .single();
    if (error) throw new Error(`[endpoint] insertJob: ${error.message}`);
    return toJob(data as JobDbRow);
  }

  async getJob(jobId: string): Promise<EndpointJobRow | null> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_jobs")
      .select("*")
      .eq("id", jobId)
      .maybeSingle();
    if (error) throw new Error(`[endpoint] getJob: ${error.message}`);
    return data ? toJob(data as JobDbRow) : null;
  }

  async listJobs(
    userId: string,
    companyId: string,
    limit: number,
  ): Promise<EndpointJobRow[]> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_jobs")
      .select("*")
      .eq("user_id", userId)
      .eq("company_id", companyId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw new Error(`[endpoint] listJobs: ${error.message}`);
    return (data ?? []).map((row) => toJob(row as JobDbRow));
  }

  async claimQueuedJobs(
    deviceId: string,
    at: string,
    limit: number,
  ): Promise<EndpointJobRow[]> {
    const supabase = await db();
    const { data: queued, error } = await supabase
      .from("endpoint_jobs")
      .select("id")
      .eq("device_id", deviceId)
      .eq("status", "queued")
      .order("created_at", { ascending: true })
      .limit(limit);
    if (error) throw new Error(`[endpoint] claimQueuedJobs: ${error.message}`);
    const claimed: EndpointJobRow[] = [];
    for (const { id } of (queued ?? []) as { id: string }[]) {
      const { data, error: updateError } = await supabase
        .from("endpoint_jobs")
        .update({ status: "claimed", claimed_at: at })
        .eq("id", id)
        .eq("status", "queued")
        .select("*")
        .maybeSingle();
      if (updateError) {
        throw new Error(`[endpoint] claimQueuedJobs update: ${updateError.message}`);
      }
      if (data) claimed.push(toJob(data as JobDbRow));
    }
    return claimed;
  }

  async finishJob(
    jobId: string,
    status: "completed" | "failed",
    result: unknown,
    at: string,
  ): Promise<boolean> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_jobs")
      .update({ status, result: result ?? null, completed_at: at })
      .eq("id", jobId)
      .eq("status", "claimed")
      .select("id");
    if (error) throw new Error(`[endpoint] finishJob: ${error.message}`);
    return (data ?? []).length > 0;
  }

  async appendAudit(record: EndpointAuditRecord): Promise<void> {
    const supabase = await db();
    const { error } = await supabase.from("activity_events").insert({
      user_id: record.userId,
      company_id: record.companyId,
      actor_type: "system",
      actor_id: record.deviceId,
      kind: "system",
      summary: `[endpoint] ${record.event}: ${record.summary}`,
      ref_type: record.jobId ? "endpoint_job" : "endpoint_device",
      ref_id: record.jobId ?? record.deviceId,
    });
    if (error) throw new Error(`[endpoint] appendAudit: ${error.message}`);
  }

  async listAudit(): Promise<EndpointAuditRecord[]> {
    // The app reads the audit trail from activity_events through the
    // existing activity surfaces, not through this store. The in-memory
    // store implements listAudit for the local demo/tests.
    throw new Error("[endpoint] listAudit is not supported by the Supabase store");
  }

  /* ------------------------------------------------------------------ */
  /* Standing pre-approval policies + rejected-fix memory. These read/  */
  /* write the tables created by migration                              */
  /* 20261230010000_harmony_endpoint_remediation.sql, which must be     */
  /* applied (through the curated production process) before the        */
  /* remediation lane is exercised against a real database.             */
  /* ------------------------------------------------------------------ */

  async insertPreApprovalPolicy(
    policy: NewPreApprovalPolicy,
  ): Promise<EndpointPreApprovalPolicyRow> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_preapproval_policies")
      .insert({
        user_id: policy.userId,
        company_id: policy.companyId,
        operations: policy.operations,
        granted_by: policy.grantedBy,
        granted_at: policy.grantedAt,
        expires_at: policy.expiresAt,
      })
      .select("*")
      .single();
    if (error) {
      throw new Error(`[endpoint] insertPreApprovalPolicy: ${error.message}`);
    }
    return toPolicy(data as PolicyDbRow);
  }

  async getStandingPreApprovalPolicy(
    userId: string,
    companyId: string,
    now: string,
  ): Promise<EndpointPreApprovalPolicyRow | null> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_preapproval_policies")
      .select("*")
      .eq("user_id", userId)
      .eq("company_id", companyId)
      .eq("status", "active")
      .or(`expires_at.is.null,expires_at.gt.${now}`)
      .order("granted_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      throw new Error(`[endpoint] getStandingPreApprovalPolicy: ${error.message}`);
    }
    return data ? toPolicy(data as PolicyDbRow) : null;
  }

  async setPreApprovalPolicyStatus(
    policyId: string,
    status: "active" | "revoked",
  ): Promise<void> {
    const supabase = await db();
    const { error } = await supabase
      .from("endpoint_preapproval_policies")
      .update({ status })
      .eq("id", policyId);
    if (error) {
      throw new Error(`[endpoint] setPreApprovalPolicyStatus: ${error.message}`);
    }
  }

  async insertFixRejection(
    rejection: NewFixRejection,
  ): Promise<EndpointFixRejectionRow> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_fix_rejections")
      .insert({
        user_id: rejection.userId,
        company_id: rejection.companyId,
        device_id: rejection.deviceId,
        operation: rejection.operation,
        params: rejection.params,
        approval_id: rejection.approvalId,
        reason: rejection.reason,
        rejected_at: rejection.rejectedAt,
      })
      .select("*")
      .single();
    if (error) {
      throw new Error(`[endpoint] insertFixRejection: ${error.message}`);
    }
    return toRejection(data as RejectionDbRow);
  }

  async listFixRejections(
    userId: string,
    companyId: string,
    deviceId: string,
    operation: string,
  ): Promise<EndpointFixRejectionRow[]> {
    const supabase = await db();
    const { data, error } = await supabase
      .from("endpoint_fix_rejections")
      .select("*")
      .eq("user_id", userId)
      .eq("company_id", companyId)
      .eq("device_id", deviceId)
      .eq("operation", operation)
      .order("rejected_at", { ascending: false });
    if (error) {
      throw new Error(`[endpoint] listFixRejections: ${error.message}`);
    }
    return (data ?? []).map((row) => toRejection(row as RejectionDbRow));
  }
}
