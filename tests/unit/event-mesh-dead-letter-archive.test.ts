import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadLetterRecord } from "@/lib/event-mesh/types";

const uploadMock = vi.fn();
const createIfNotExistsMock = vi.fn();
const fromConnectionStringMock = vi.fn();
const blobServiceCtorArgs: unknown[][] = [];

vi.mock("@azure/identity", () => ({
  DefaultAzureCredential: vi.fn(),
}));

vi.mock("@azure/storage-blob", () => {
  class BlobServiceClient {
    constructor(...args: unknown[]) {
      blobServiceCtorArgs.push(args);
    }
    static fromConnectionString = fromConnectionStringMock;
    getContainerClient = vi.fn(() => ({
      createIfNotExists: createIfNotExistsMock,
      getBlockBlobClient: vi.fn(() => ({ upload: uploadMock })),
    }));
  }
  return { BlobServiceClient };
});

function makeRecord(overrides: Partial<DeadLetterRecord> = {}): DeadLetterRecord {
  return {
    id: "aios-workforce-dispatcher:event-1:2",
    eventId: "event-1",
    eventType: "workforce.task.created",
    companyId: "company-1",
    userId: "user-1",
    consumerName: "aios-workforce-dispatcher",
    reason: "agent_message_not_found",
    attempts: 2,
    safeMetadata: { eventId: "event-1", traceId: "trace-1" },
    createdAt: "2026-12-30T00:00:00.000Z",
    replayable: true,
    ...overrides,
  };
}

describe("dead-letter archive (Azure Blob)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    blobServiceCtorArgs.length = 0;
    uploadMock.mockResolvedValue({ requestId: "r1" });
    createIfNotExistsMock.mockResolvedValue({});
    fromConnectionStringMock.mockImplementation(() => ({
      getContainerClient: vi.fn(() => ({
        createIfNotExists: createIfNotExistsMock,
        getBlockBlobClient: vi.fn(() => ({ upload: uploadMock })),
      })),
    }));
    const { resetDeadLetterArchiveForTests } = await import("@/lib/event-mesh/dead-letter-archive");
    resetDeadLetterArchiveForTests();
  });

  it("is unconfigured without storage env — archive calls are no-ops", async () => {
    const { archiveDeadLetterRecord, getDeadLetterArchiveConfig } = await import("@/lib/event-mesh/dead-letter-archive");

    expect(getDeadLetterArchiveConfig({})).toBeNull();
    await expect(archiveDeadLetterRecord(makeRecord(), {})).resolves.toBe(false);
    expect(fromConnectionStringMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("uploads the dead-letter record as JSON via the connection string", async () => {
    const { archiveDeadLetterRecord } = await import("@/lib/event-mesh/dead-letter-archive");
    const conn = "DefaultEndpointsProtocol=https;AccountName=aioshqstorage;AccountKey=abc;EndpointSuffix=core.windows.net";

    const ok = await archiveDeadLetterRecord(makeRecord(), { AZURE_STORAGE_CONNECTION_STRING: conn });

    expect(ok).toBe(true);
    expect(fromConnectionStringMock).toHaveBeenCalledWith(conn);
    expect(uploadMock).toHaveBeenCalledTimes(1);
    const [data, length, options] = uploadMock.mock.calls[0] as [string, number, { blobHTTPHeaders?: { blobContentType?: string } }];
    const parsed = JSON.parse(data) as DeadLetterRecord;
    expect(parsed.eventId).toBe("event-1");
    expect(parsed.reason).toBe("agent_message_not_found");
    expect(parsed.attempts).toBe(2);
    expect(length).toBe(Buffer.byteLength(data));
    expect(options.blobHTTPHeaders?.blobContentType).toBe("application/json");
  });

  it("uses the account-name + managed identity path when no connection string is set", async () => {
    const { archiveDeadLetterRecord } = await import("@/lib/event-mesh/dead-letter-archive");

    const ok = await archiveDeadLetterRecord(makeRecord(), { AZURE_STORAGE_ACCOUNT_NAME: "aioshqstorage" });

    expect(ok).toBe(true);
    expect(fromConnectionStringMock).not.toHaveBeenCalled();
    expect(blobServiceCtorArgs[0]?.[0]).toBe("https://aioshqstorage.blob.core.windows.net");
    expect(uploadMock).toHaveBeenCalledTimes(1);
  });

  it("swallows upload failures (returns false, never throws)", async () => {
    const { archiveDeadLetterRecord } = await import("@/lib/event-mesh/dead-letter-archive");
    uploadMock.mockRejectedValue(new Error("storage_down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(
        archiveDeadLetterRecord(makeRecord(), { AZURE_STORAGE_CONNECTION_STRING: "conn" }),
      ).resolves.toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("archives undecodable messages with their trace fields", async () => {
    const { archiveUndecodableDeadLetter } = await import("@/lib/event-mesh/dead-letter-archive");

    const ok = await archiveUndecodableDeadLetter(
      { consumerName: "aios-workforce-dispatcher", messageId: "m-9", subject: "workforce.task.created", reason: "invalid_event_envelope:bad" },
      { AZURE_STORAGE_CONNECTION_STRING: "conn" },
    );

    expect(ok).toBe(true);
    const parsed = JSON.parse(uploadMock.mock.calls[0]?.[0] as string) as Record<string, unknown>;
    expect(parsed.undecodable).toBe(true);
    expect(parsed.messageId).toBe("m-9");
    expect(parsed.reason).toBe("invalid_event_envelope:bad");
  });
});
