import "server-only";

import { DefaultAzureCredential } from "@azure/identity";
import { BlobServiceClient, type ContainerClient } from "@azure/storage-blob";

import type { DeadLetterRecord } from "@/lib/event-mesh/types";

/**
 * Durable dead-letter archive on Azure Blob Storage.
 *
 * Why this exists: on the postgres transport, dead letters are rows in
 * `event_mesh_dead_letters` — queryable operational records. On the Azure
 * Service Bus transport, a dead-lettered message lands in the subscription's
 * dead-letter queue and nowhere else: once it is read or expires there, the
 * operational record is gone. When Azure Storage is configured, every
 * explicit dead-letter on the Service Bus path ALSO writes the same shape of
 * record (see DeadLetterRecord) as a JSON blob, so the Service Bus path keeps
 * an auditable dead-letter trail of real product data.
 *
 * Env-gated and additive:
 * - AZURE_STORAGE_CONNECTION_STRING, or AZURE_STORAGE_ACCOUNT_NAME
 *   (authenticated with DefaultAzureCredential / managed identity).
 * - Container: AZURE_STORAGE_DEAD_LETTER_CONTAINER
 *   (default "event-mesh-dead-letters").
 * - Unconfigured → every function here is a no-op and behavior is exactly as
 *   before this module existed.
 * - Archive failures are logged and swallowed: archiving must never break
 *   message settlement on the bus.
 */

export interface DeadLetterArchiveConfig {
  connectionString: string | null;
  accountName: string | null;
  containerName: string;
}

export const DEFAULT_DEAD_LETTER_CONTAINER = "event-mesh-dead-letters";

export function getDeadLetterArchiveConfig(env: NodeJS.ProcessEnv = process.env): DeadLetterArchiveConfig | null {
  const connectionString = env.AZURE_STORAGE_CONNECTION_STRING?.trim() || null;
  const accountName = env.AZURE_STORAGE_ACCOUNT_NAME?.trim() || null;
  if (!connectionString && !accountName) return null;
  return {
    connectionString,
    accountName,
    containerName: env.AZURE_STORAGE_DEAD_LETTER_CONTAINER?.trim() || DEFAULT_DEAD_LETTER_CONTAINER,
  };
}

let cachedContainer: { key: string; client: ContainerClient; ensured: Promise<void> } | null = null;

function getContainerClient(config: DeadLetterArchiveConfig): ContainerClient {
  const key = `${config.connectionString ?? config.accountName}:${config.containerName}`;
  if (cachedContainer?.key === key) return cachedContainer.client;
  const service = config.connectionString
    ? BlobServiceClient.fromConnectionString(config.connectionString)
    : new BlobServiceClient(`https://${config.accountName}.blob.core.windows.net`, new DefaultAzureCredential());
  const client = service.getContainerClient(config.containerName);
  const ensured = client
    .createIfNotExists()
    .then(() => undefined)
    .catch((error: unknown) => {
      // The container is expected to be pre-created by the activation steps;
      // createIfNotExists is a convenience for first run. An upload against a
      // pre-created container still works if this call lacks permission.
      console.warn("[event-mesh/dead-letter-archive] container ensure failed; uploads will still be attempted", {
        container: config.containerName,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  cachedContainer = { key, client, ensured };
  return client;
}

function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9-_]/g, "-").slice(0, 80) || "unknown";
}

async function uploadJsonBlob(blobName: string, payload: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<boolean> {
  const config = getDeadLetterArchiveConfig(env);
  if (!config) return false;
  try {
    const container = getContainerClient(config);
    await cachedContainer?.ensured;
    const data = JSON.stringify(payload, null, 2);
    await container.getBlockBlobClient(blobName).upload(data, Buffer.byteLength(data), {
      blobHTTPHeaders: { blobContentType: "application/json" },
    });
    return true;
  } catch (error) {
    console.error("[event-mesh/dead-letter-archive] archive upload failed", {
      blobName,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * Archive one dead-lettered event. Returns true when a blob was written,
 * false when storage is unconfigured or the upload failed (already logged).
 */
export async function archiveDeadLetterRecord(
  record: DeadLetterRecord,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const blobName = `${sanitizeSegment(record.consumerName)}/${sanitizeSegment(record.eventId)}-attempt${record.attempts}-${Date.now()}.json`;
  return uploadJsonBlob(blobName, { ...record }, env);
}

/**
 * Archive a message that could not even be decoded into an envelope, so a
 * poison message still leaves an operational trace next to its dead-letter
 * queue entry.
 */
export async function archiveUndecodableDeadLetter(
  input: { consumerName: string; messageId: string | null; subject: string | null; reason: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const blobName = `${sanitizeSegment(input.consumerName)}/undecodable-${sanitizeSegment(input.messageId ?? "unknown")}-${Date.now()}.json`;
  return uploadJsonBlob(
    blobName,
    {
      undecodable: true,
      consumerName: input.consumerName,
      messageId: input.messageId,
      subject: input.subject,
      reason: input.reason,
      createdAt: new Date().toISOString(),
    },
    env,
  );
}

export function resetDeadLetterArchiveForTests(): void {
  cachedContainer = null;
}
