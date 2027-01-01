import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateBackfillGate } from "@/lib/crypto/backfill";

/**
 * Audit remediation item 2 (2027-01-01): the token-encryption backfill
 * must refuse to run out of sequence. Every token consumer — web AND the
 * Azure worker (Mason's GitHub executor) — decrypts through decryptToken,
 * which returns null for an `enc:v1:` value when TOKEN_ENCRYPTION_KEY is
 * missing. Encrypting the stored rows before the worker holds the same
 * key would break every worker-side connector read. The gate enforces:
 * key present in the web runtime AND operator confirmation that the
 * worker already holds the same key.
 */
describe("evaluateBackfillGate", () => {
  it("refuses when the encryption key is missing, even if confirmed", () => {
    expect(
      evaluateBackfillGate({ encryptionEnabled: false, workerKeyConfirmed: true }),
    ).toBe("encryption_key_missing");
  });

  it("refuses when the worker key is unconfirmed, even if the key is set", () => {
    expect(
      evaluateBackfillGate({ encryptionEnabled: true, workerKeyConfirmed: false }),
    ).toBe("worker_key_unconfirmed");
  });

  it("allows the run only when the key is set and the worker is confirmed", () => {
    expect(
      evaluateBackfillGate({ encryptionEnabled: true, workerKeyConfirmed: true }),
    ).toBeNull();
  });
});

describe("encrypt-tokens route enforces the gate", () => {
  const source = readFileSync(
    resolve(process.cwd(), "src/app/api/admin/encrypt-tokens/route.ts"),
    "utf8",
  );

  it("consults evaluateBackfillGate before running the backfill", () => {
    const gateAt = source.indexOf("evaluateBackfillGate(");
    const runAt = source.indexOf("backfillTokenEncryption()");
    expect(gateAt).toBeGreaterThan(-1);
    expect(runAt).toBeGreaterThan(gateAt);
  });

  it("reads the workerKeyConfirmed confirmation from the request body", () => {
    expect(source).toContain("workerKeyConfirmed");
  });
});
