import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { encryptToken, isEncrypted, isTokenEncryptionEnabled } from "@/lib/crypto/tokens";

export interface BackfillResult {
  enabled: boolean;
  scanned: number;
  encrypted: number;
  skipped: number;
  failed: number;
}

/** Why a backfill run must be refused before it touches any row. */
export type BackfillRefusal =
  | "encryption_key_missing"
  | "worker_key_unconfirmed"
  | "worker_key_mismatch";

/**
 * Sequencing gate for the backfill (audit remediation item 2, 2027-01-01).
 *
 * Every token consumer — web AND the Azure worker (Mason's GitHub executor
 * included) — reads stored tokens through decryptToken, which returns null
 * for an `enc:v1:` value when TOKEN_ENCRYPTION_KEY is missing. Encrypting
 * the stored rows before the worker holds the SAME key therefore breaks
 * every worker-side connector read until the key is in place. The safe
 * order is: generate ONE key → place it in the web env AND the worker
 * secret store → rebuild/restart the worker → only then run the backfill.
 * This gate refuses the run unless (a) the web runtime can see the key and
 * (b) the operator explicitly confirms the worker already holds it.
 *
 * Follow-up (2027-01-01): the worker now reports its key fingerprint at
 * startup (see worker-key-report.ts). When a report exists and its
 * fingerprint PROVABLY differs from the web runtime's, the run is refused
 * outright — a proven mismatch can never be overridden by the operator
 * confirmation. A missing report (older worker build) is not a refusal:
 * absence of proof is not proof of a mismatch, and the confirmation
 * remains the gate, exactly as before.
 */
export function evaluateBackfillGate(input: {
  encryptionEnabled: boolean;
  workerKeyConfirmed: boolean;
  workerFingerprintMatches?: boolean | null;
}): BackfillRefusal | null {
  if (!input.encryptionEnabled) return "encryption_key_missing";
  if (input.workerFingerprintMatches === false) return "worker_key_mismatch";
  if (!input.workerKeyConfirmed) return "worker_key_unconfirmed";
  return null;
}

/**
 * One-time, idempotent backfill: encrypt any plaintext tokens already stored in
 * integration_connections. Safe to run repeatedly — already-encrypted values are
 * skipped, and nothing is ever decrypted or deleted. No-op until the key is set.
 */
export async function backfillTokenEncryption(): Promise<BackfillResult> {
  const result: BackfillResult = {
    enabled: isTokenEncryptionEnabled(),
    scanned: 0,
    encrypted: 0,
    skipped: 0,
    failed: 0,
  };
  if (!result.enabled) return result;

  const admin = createAdminClient();
  if (!admin) return result;

  const { data, error } = await admin
    .from("integration_connections")
    .select("id,access_token,refresh_token");
  if (error || !data) return result;

  const rows = data as {
    id: string;
    access_token: string | null;
    refresh_token: string | null;
  }[];
  result.scanned = rows.length;

  for (const r of rows) {
    const needsA = r.access_token != null && !isEncrypted(r.access_token);
    const needsR = r.refresh_token != null && !isEncrypted(r.refresh_token);
    if (!needsA && !needsR) {
      result.skipped++;
      continue;
    }
    const update: Record<string, string | null> = {};
    if (needsA) update.access_token = encryptToken(r.access_token);
    if (needsR) update.refresh_token = encryptToken(r.refresh_token);
    const { error: ue } = await admin
      .from("integration_connections")
      .update(update)
      .eq("id", r.id);
    if (ue) result.failed++;
    else result.encrypted++;
  }
  return result;
}
