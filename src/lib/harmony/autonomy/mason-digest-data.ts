/**
 * Mason daily digest — server-side assembly (Round 20, design §3.4).
 *
 * Reads the records the pure digest computation consumes — the Mason
 * execution ledger, the pending approval payloads, the autonomy global
 * state and the standing Founder directive — through the existing
 * data-access layers, and hands them to `computeMasonDigest`. This
 * module owns no state and writes nothing; every read degrades to an
 * empty input rather than failing the digest, so a partial read shows
 * up as an empty section, never as a fabricated count.
 */

import "server-only";

import { getAutonomyState } from "@/lib/workforce/autonomy";
import { listMasonCompanyHistory, type MasonExecutionLedgerEvent } from "@/lib/harmony/code/mason-ledger";
import { getActiveDirectives, listPendingApprovals } from "./data-access";
import {
  computeMasonDigest,
  type MasonDigest,
  type MasonDigestPendingApproval,
} from "./mason-digest";

export interface AssembleMasonDigestInput {
  userId: string;
  companyId: string | null;
  /** Pre-read ledger rows (Oversight already holds them); read here when absent. */
  events?: readonly MasonExecutionLedgerEvent[];
  now?: Date;
  windowHours?: number;
}

export async function assembleMasonDigest(input: AssembleMasonDigestInput): Promise<MasonDigest> {
  const { userId, companyId } = input;
  const now = (input.now ?? new Date()).toISOString();

  const events: readonly MasonExecutionLedgerEvent[] =
    input.events ??
    (companyId
      ? await listMasonCompanyHistory({ userId, companyId, limit: 1000 }).catch(
          () => [] as MasonExecutionLedgerEvent[],
        )
      : []);

  const pendingApprovals: MasonDigestPendingApproval[] = (
    await listPendingApprovals(userId, companyId).catch(() => [])
  )
    .filter((payload) => payload.original_agent === "mason")
    .map((payload) => ({
      approvalId: payload.approval_id,
      agent: payload.original_agent,
      action: payload.original_action,
      createdAt: payload.created_at,
      expiresAt: payload.expires_at,
    }));

  const autonomyState = await getAutonomyState(userId).catch(() => null);
  const directives =
    companyId !== null
      ? await getActiveDirectives(userId, companyId, "mason", "engineering").catch(() => [])
      : [];

  return computeMasonDigest({
    events,
    pendingApprovals,
    autonomy: {
      mode: autonomyState?.global.mode ?? "off",
      killSwitch: autonomyState?.global.kill_switch ?? false,
      lockdown: autonomyState?.global.lockdown ?? false,
      standingDirectiveActive: directives.length > 0,
    },
    now,
    windowHours: input.windowHours,
  });
}

/** The honest empty digest: every section empty, counts zero. */
export function emptyMasonDigest(now: Date = new Date()): MasonDigest {
  return computeMasonDigest({
    events: [],
    pendingApprovals: [],
    autonomy: { mode: "off", killSwitch: false, lockdown: false, standingDirectiveActive: false },
    now: now.toISOString(),
  });
}
