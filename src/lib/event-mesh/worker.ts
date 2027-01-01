import "server-only";

import { resolveWorkerSecretFromKeyVault } from "@/lib/azure/key-vault-secret";
import { getEventMesh } from "@/lib/event-mesh/config";
import { markEventMeshWorkerProcess } from "@/lib/event-mesh/workforce-client";
import { initWorkerTelemetry } from "@/lib/telemetry/application-insights";
import { createWorkforceEventConsumer, getWorkforceConsumerName } from "@/lib/event-mesh/workforce-handlers";
import { getTokenEncryptionKeyFingerprint } from "@/lib/crypto/tokens";
import { reportWorkerTokenEncryptionKeyFingerprint } from "@/lib/crypto/worker-key-report";
import type { EventMesh, EventMeshConsumer, EventMeshWorkerOptions, HealthResult } from "@/lib/event-mesh/types";

const DEFAULT_WORKER_OPTIONS: EventMeshWorkerOptions = {
  workerId: process.env.AIOS_EVENT_MESH_WORKER_ID ?? `worker-${process.pid}`,
  concurrency: Number(process.env.AIOS_EVENT_MESH_WORKER_CONCURRENCY ?? 4),
  // Aligned with the canonical workforce envelope timeout
  // (DEFAULT_ENVELOPE_TIMEOUT_MS = 5 min in harmony/agents/a2a.ts): the
  // previous 30s default cut handlers off at a tenth of the envelope's own
  // budget, and a legitimate Auditor sweep (governance sweep + audit +
  // proactive watch) routinely runs longer than 30s — on Service Bus the
  // delivery is already settled by then, so the timed-out handler's
  // completion write-back was lost with no redelivery. Env override
  // unchanged.
  handlerTimeoutMs: Number(process.env.AIOS_EVENT_MESH_HANDLER_TIMEOUT_MS ?? 300000),
  shutdownTimeoutMs: Number(process.env.AIOS_EVENT_MESH_SHUTDOWN_TIMEOUT_MS ?? 10000),
};

export interface EventMeshWorker {
  workerId: string;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  health: () => Promise<HealthResult>;
}

function withTimeout(consumer: EventMeshConsumer, timeoutMs: number): EventMeshConsumer {
  return {
    ...consumer,
    handler: async (delivery) => {
      let timeout: NodeJS.Timeout | null = null;
      await Promise.race([
        consumer.handler(delivery),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("event_handler_timeout")), timeoutMs);
        }),
      ]).finally(() => {
        if (timeout) clearTimeout(timeout);
      });
    },
  };
}

export function createEventMeshWorker(input: {
  mesh?: EventMesh;
  consumers?: EventMeshConsumer[];
  options?: Partial<EventMeshWorkerOptions>;
} = {}): EventMeshWorker {
  const mesh = input.mesh ?? getEventMesh();
  const options = { ...DEFAULT_WORKER_OPTIONS, ...input.options };
  const consumers = input.consumers ?? [createWorkforceEventConsumer()];
  const stops: Array<() => Promise<void>> = [];
  let started = false;

  return {
    workerId: options.workerId,
    start: async () => {
      if (started) return;
      for (const consumer of consumers) {
        const registration = await mesh.registerConsumer(withTimeout(consumer, options.handlerTimeoutMs));
        stops.push(registration.stop);
      }
      started = true;
    },
    stop: async () => {
      const deadline = Date.now() + options.shutdownTimeoutMs;
      for (const stop of stops.splice(0)) {
        if (Date.now() > deadline) break;
        await stop();
      }
      await mesh.shutdown();
      started = false;
    },
    health: () => mesh.health(),
  };
}

export async function runEventMeshWorker(): Promise<void> {
  // The standalone worker runs outside any Next request scope, so the
  // workforce handlers must resolve the service-role Supabase client
  // instead of the cookie-bound one (see workforce-client.ts).
  markEventMeshWorkerProcess();
  // Azure workload bootstraps — both env-gated and fail-open, in this order:
  // telemetry first so the secret-resolution outcome is itself captured in
  // the log stream, then the Key Vault secret read (which populates
  // SUPABASE_SERVICE_ROLE_KEY before any handler resolves the admin client;
  // the admin client reads process.env per call, so startup is early enough).
  await initWorkerTelemetry();
  await resolveWorkerSecretFromKeyVault();
  const worker = createEventMeshWorker();
  await worker.start();
  const shutdown = async () => {
    await worker.stop();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  // Token-encryption key proof (audit remediation item 2 follow-up):
  // publish this process's key fingerprint — never the key — on the
  // workforce consumer's checkpoint row and in the startup log line, so
  // the web Diagnostics panel can prove the worker holds the SAME
  // TOKEN_ENCRYPTION_KEY as the web runtime before the backfill runs.
  // The key can only change on rebuild/restart, so startup is the only
  // moment a fresh report is needed. Fail-open: a failed report leaves
  // the panel in its "not reported" state and never blocks startup.
  const keyFingerprint = getTokenEncryptionKeyFingerprint();
  void reportWorkerTokenEncryptionKeyFingerprint({
    workerId: worker.workerId,
    consumerName: getWorkforceConsumerName(),
  });
  console.info(
    `[event-mesh] worker ${worker.workerId} started · token-encryption-key-fingerprint=${keyFingerprint ?? "unset"}`,
  );
}
