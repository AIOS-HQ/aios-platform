import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getTokenEncryptionKeyFingerprint } from "@/lib/crypto/tokens";
import {
  mergeWorkerKeyReportMetadata,
  workerKeyFingerprintMatches,
  WORKER_KEY_FINGERPRINT_FIELD,
  WORKER_KEY_REPORTED_AT_FIELD,
  type WorkerKeyReport,
} from "@/lib/crypto/worker-key-report";

/**
 * Audit remediation item 2 follow-up (2027-01-01): the backfill must not
 * run until the worker is PROVEN to hold the same TOKEN_ENCRYPTION_KEY
 * as the web runtime. The proof is a fingerprint — the first 12 hex
 * chars of the SHA-256 of the resolved key bytes — which the worker
 * publishes at startup and the Diagnostics panel compares. These tests
 * pin the fingerprint's normalization (base64 and hex encodings of the
 * same key bytes must agree), its non-exposure shape, the metadata
 * merge the worker writes, and the comparison semantics (absence of a
 * report is not a mismatch).
 */
const KEY_BYTES = Buffer.alloc(32, 7);
const OTHER_KEY_BYTES = Buffer.alloc(32, 9);
const EXPECTED = createHash("sha256").update(KEY_BYTES).digest("hex").slice(0, 12);

const ORIGINAL = process.env.TOKEN_ENCRYPTION_KEY;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
  else process.env.TOKEN_ENCRYPTION_KEY = ORIGINAL;
});

describe("getTokenEncryptionKeyFingerprint", () => {
  it("fingerprints the resolved key bytes for a base64 key", () => {
    process.env.TOKEN_ENCRYPTION_KEY = KEY_BYTES.toString("base64");
    expect(getTokenEncryptionKeyFingerprint()).toBe(EXPECTED);
  });

  it("agrees across encodings: hex of the same bytes, same fingerprint", () => {
    process.env.TOKEN_ENCRYPTION_KEY = KEY_BYTES.toString("hex");
    expect(getTokenEncryptionKeyFingerprint()).toBe(EXPECTED);
  });

  it("differs for a different key", () => {
    process.env.TOKEN_ENCRYPTION_KEY = OTHER_KEY_BYTES.toString("base64");
    expect(getTokenEncryptionKeyFingerprint()).not.toBe(EXPECTED);
  });

  it("is exactly 12 lowercase hex characters — never the key itself", () => {
    process.env.TOKEN_ENCRYPTION_KEY = KEY_BYTES.toString("base64");
    const fp = getTokenEncryptionKeyFingerprint();
    expect(fp).toMatch(/^[0-9a-f]{12}$/);
    expect(fp).not.toContain(KEY_BYTES.toString("base64"));
    expect(fp).not.toContain(KEY_BYTES.toString("hex"));
  });

  it("returns null when the key is unset or unusable", () => {
    delete process.env.TOKEN_ENCRYPTION_KEY;
    expect(getTokenEncryptionKeyFingerprint()).toBeNull();
    process.env.TOKEN_ENCRYPTION_KEY = "short";
    expect(getTokenEncryptionKeyFingerprint()).toBeNull();
  });
});

describe("mergeWorkerKeyReportMetadata", () => {
  it("sets the fingerprint + timestamp without clobbering other metadata", () => {
    const merged = mergeWorkerKeyReportMetadata(
      { keepMe: 1 },
      { fingerprint: EXPECTED, reportedAt: "2027-01-01T22:00:00.000Z" },
    );
    expect(merged.keepMe).toBe(1);
    expect(merged[WORKER_KEY_FINGERPRINT_FIELD]).toBe(EXPECTED);
    expect(merged[WORKER_KEY_REPORTED_AT_FIELD]).toBe("2027-01-01T22:00:00.000Z");
  });

  it("records an explicit null fingerprint when the worker has no key", () => {
    const merged = mergeWorkerKeyReportMetadata(null, {
      fingerprint: null,
      reportedAt: "2027-01-01T22:00:00.000Z",
    });
    expect(merged[WORKER_KEY_FINGERPRINT_FIELD]).toBeNull();
    expect(merged[WORKER_KEY_REPORTED_AT_FIELD]).toBe("2027-01-01T22:00:00.000Z");
  });
});

describe("workerKeyFingerprintMatches", () => {
  const report = (fingerprint: string | null): WorkerKeyReport => ({
    fingerprint,
    reportedAt: "2027-01-01T22:00:00.000Z",
    workerId: "worker-1",
    consumerName: "aios-workforce-dispatcher",
  });

  it("is true only when the reported fingerprint equals this runtime's", () => {
    expect(workerKeyFingerprintMatches(report(EXPECTED), EXPECTED)).toBe(true);
    expect(workerKeyFingerprintMatches(report("000000000000"), EXPECTED)).toBe(false);
  });

  it("is null (no proof either way) without a report or a local key", () => {
    expect(workerKeyFingerprintMatches(null, EXPECTED)).toBeNull();
    expect(workerKeyFingerprintMatches(report(EXPECTED), null)).toBeNull();
  });

  it("treats a worker reporting 'no key' as a mismatch when this runtime has one", () => {
    expect(workerKeyFingerprintMatches(report(null), EXPECTED)).toBe(false);
  });
});

describe("worker + panel wiring", () => {
  const worker = readFileSync(
    resolve(process.cwd(), "src/lib/event-mesh/worker.ts"),
    "utf8",
  );
  const page = readFileSync(
    resolve(process.cwd(), "src/app/(app)/settings/diagnostics/page.tsx"),
    "utf8",
  );
  const panel = readFileSync(
    resolve(process.cwd(), "src/components/integrations/token-encryption-backfill.tsx"),
    "utf8",
  );

  it("worker publishes its fingerprint at startup and logs it", () => {
    expect(worker).toContain("reportWorkerTokenEncryptionKeyFingerprint");
    expect(worker).toContain("token-encryption-key-fingerprint=");
    expect(worker).toContain("getTokenEncryptionKeyFingerprint()");
  });

  it("diagnostics page reads the worker report and passes both fingerprints", () => {
    expect(page).toContain("getWorkerTokenEncryptionKeyReport()");
    expect(page).toContain("webFingerprint={getTokenEncryptionKeyFingerprint()}");
    expect(page).toContain("workerReportedAt=");
  });

  it("panel gates the confirmation checkbox on a fingerprint match", () => {
    expect(panel).toContain("fingerprintsMatch");
    expect(panel).toContain("disabled={!encryptionEnabled || !fingerprintsMatch}");
    expect(panel).toContain("tokenEncryption.fingerprintMatch");
    expect(panel).toContain("tokenEncryption.fingerprintMismatch");
    expect(panel).toContain("tokenEncryption.fingerprintNotReported");
  });

  it("no surface returns or logs the key itself", () => {
    const tokens = readFileSync(resolve(process.cwd(), "src/lib/crypto/tokens.ts"), "utf8");
    // The fingerprint helper hashes the resolved key; the raw env value
    // must not be returned, logged, or embedded anywhere in the helper.
    const start = tokens.indexOf("export function getTokenEncryptionKeyFingerprint");
    const helper = tokens.slice(start, tokens.indexOf("\n}", start));
    expect(helper).toContain('createHash("sha256")');
    expect(helper).not.toContain("process.env.TOKEN_ENCRYPTION_KEY");
    expect(helper).not.toContain("console.");
  });
});
