import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/user";
import { currentUserIsAdmin } from "@/lib/auth/roles";
import { backfillTokenEncryption, evaluateBackfillGate } from "@/lib/crypto/backfill";
import { isTokenEncryptionEnabled } from "@/lib/crypto/tokens";

export const runtime = "nodejs";

/**
 * One-time token-encryption backfill (founder/admin only). After setting
 * TOKEN_ENCRYPTION_KEY, POST here once to encrypt any plaintext tokens already
 * stored. Idempotent — safe to call again. Returns counts only (never tokens).
 *
 * Sequencing gate (audit remediation item 2): the run is REFUSED unless the
 * web runtime can see TOKEN_ENCRYPTION_KEY and the caller confirms — via
 * `{ "workerKeyConfirmed": true }` — that the worker already holds the same
 * key. Every consumer (web + worker) decrypts through decryptToken, which
 * returns null for encrypted values when the key is missing, so encrypting
 * first and keying the worker second would break Mason's GitHub access.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await currentUserIsAdmin())) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  let workerKeyConfirmed = false;
  try {
    const body = (await request.json()) as { workerKeyConfirmed?: unknown };
    workerKeyConfirmed = body?.workerKeyConfirmed === true;
  } catch {
    workerKeyConfirmed = false;
  }

  const refusal = evaluateBackfillGate({
    encryptionEnabled: isTokenEncryptionEnabled(),
    workerKeyConfirmed,
  });
  if (refusal === "encryption_key_missing") {
    return NextResponse.json(
      {
        error: "token_encryption_key_missing",
        detail:
          "TOKEN_ENCRYPTION_KEY is not set in this runtime. Generate one key, place it in the web env and the worker secret store, restart both, then run the backfill.",
      },
      { status: 409 },
    );
  }
  if (refusal === "worker_key_unconfirmed") {
    return NextResponse.json(
      {
        error: "worker_key_confirmation_required",
        detail:
          "Confirm the worker already holds the same TOKEN_ENCRYPTION_KEY (workerKeyConfirmed: true) before running the backfill; encrypting first would break worker-side token reads, including Mason's GitHub access.",
      },
      { status: 400 },
    );
  }

  const result = await backfillTokenEncryption();
  return NextResponse.json(result);
}
