import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { getTokenEncryptionKeyFingerprint } from "@/lib/crypto/tokens";

/**
 * Worker → web TOKEN_ENCRYPTION_KEY fingerprint channel (audit
 * remediation item 2 follow-up, 2027-01-01).
 *
 * The backfill gate needs proof that the Azure worker holds the SAME
 * key as the web runtime before any stored token is encrypted. No
 * existing surface carried worker runtime configuration to the web
 * app: mesh health reports transport stats only, and App Insights
 * telemetry is never read in-app. The one worker liveness record the
 * web already relies on is `event_mesh_consumer_checkpoints` (its
 * heartbeat_at drives event_mesh_health's workerCount), and its
 * `safe_metadata` jsonb is written by nobody — the claim RPC only ever
 * sets worker_id/heartbeat_at and inserts '{}' for a missing row. The
 * worker therefore publishes its key fingerprint into that row's
 * safe_metadata at startup (the key can only change on rebuild/
 * restart, which is exactly when a new report lands), and the
 * Diagnostics panel reads it back through the service-role client.
 *
 * Only the non-sensitive fingerprint (see tokens.ts) and a timestamp
 * are ever stored — never the key. Every function here is fail-open:
 * a failed report or read must never block worker startup or a page
 * render; it simply leaves the panel in its "not reported" state.
 */

export const WORKER_KEY_FINGERPRINT_FIELD = "tokenEncryptionKeyFingerprint";
export const WORKER_KEY_REPORTED_AT_FIELD = "tokenEncryptionKeyReportedAt";

export interface WorkerKeyReport {
  /** The worker's key fingerprint, or null when the worker reported "no key set". */
  fingerprint: string | null;
  /** ISO timestamp of the worker's report (its startup). */
  reportedAt: string;
  workerId: string | null;
  consumerName: string;
}

/** Merge a key report into a checkpoint row's existing safe_metadata. */
export function mergeWorkerKeyReportMetadata(
  existing: Record<string, unknown> | null | undefined,
  report: { fingerprint: string | null; reportedAt: string },
): Record<string, unknown> {
  return {
    ...(existing ?? {}),
    [WORKER_KEY_FINGERPRINT_FIELD]: report.fingerprint,
    [WORKER_KEY_REPORTED_AT_FIELD]: report.reportedAt,
  };
}

/**
 * Worker side: publish this process's key fingerprint on its consumer
 * checkpoint row. Called once at worker startup. Returns false (and
 * never throws) when the admin client is unavailable or the write
 * fails — startup must not depend on it.
 */
export async function reportWorkerTokenEncryptionKeyFingerprint(input: {
  workerId: string;
  consumerName: string;
}): Promise<boolean> {
  try {
    const admin = createAdminClient();
    if (!admin) return false;

    const { data } = await admin
      .from("event_mesh_consumer_checkpoints")
      .select("safe_metadata")
      .eq("consumer_name", input.consumerName)
      .maybeSingle();

    const existing =
      (data?.safe_metadata as Record<string, unknown> | null) ?? null;
    const now = new Date().toISOString();
    const safeMetadata = mergeWorkerKeyReportMetadata(existing, {
      fingerprint: getTokenEncryptionKeyFingerprint(),
      reportedAt: now,
    });

    const { error } = await admin
      .from("event_mesh_consumer_checkpoints")
      .upsert(
        {
          consumer_name: input.consumerName,
          worker_id: input.workerId,
          heartbeat_at: now,
          safe_metadata: safeMetadata,
          updated_at: now,
        },
        { onConflict: "consumer_name" },
      );
    return !error;
  } catch {
    return false;
  }
}

/**
 * Web side: the freshest worker key report across consumer checkpoint
 * rows, or null when no worker has ever reported (older build, or the
 * worker has not restarted since this shipped).
 */
export async function getWorkerTokenEncryptionKeyReport(): Promise<WorkerKeyReport | null> {
  try {
    const admin = createAdminClient();
    if (!admin) return null;

    const { data, error } = await admin
      .from("event_mesh_consumer_checkpoints")
      .select("consumer_name,worker_id,safe_metadata,updated_at")
      .order("updated_at", { ascending: false });
    if (error || !data) return null;

    for (const row of data as {
      consumer_name: string;
      worker_id: string | null;
      safe_metadata: Record<string, unknown> | null;
      updated_at: string;
    }[]) {
      const meta = row.safe_metadata ?? {};
      const reportedAt = meta[WORKER_KEY_REPORTED_AT_FIELD];
      if (typeof reportedAt !== "string") continue;
      const fingerprint = meta[WORKER_KEY_FINGERPRINT_FIELD];
      return {
        fingerprint: typeof fingerprint === "string" ? fingerprint : null,
        reportedAt,
        workerId: row.worker_id,
        consumerName: row.consumer_name,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Compare a worker report against this runtime's fingerprint.
 * Returns null when there is nothing to compare (no report yet, or
 * this runtime has no key) — absence of proof is not proof of a
 * mismatch.
 */
export function workerKeyFingerprintMatches(
  report: WorkerKeyReport | null,
  ownFingerprint: string | null,
): boolean | null {
  if (!report || !ownFingerprint) return null;
  return report.fingerprint === ownFingerprint;
}
