/**
 * Service Bus sender for the adapter webhook receiver.
 *
 * Enqueues the access envelope onto the SAME topic the event-mesh worker
 * consumes from, with the envelope's idempotencyKey as the broker messageId
 * — the exact encoding the platform's own Azure Service Bus adapter uses
 * when it publishes (src/lib/event-mesh/adapters/azure-service-bus.ts).
 * The deployed topic is partitioned and Service Bus offers no duplicate
 * detection on partitioned entities, so the stable messageId is a
 * correlation/dedupe key for consumers, not a broker-side guarantee.
 *
 * Env:
 * - AZURE_SERVICE_BUS_CONNECTION_STRING (required; without it send()
 *   throws "service_bus_not_configured" and the handler answers 503)
 * - AZURE_SERVICE_BUS_TOPIC (default "aios-r1-dev-execution-topic", the
 *   deployed topic on namespace aiosr1deveastusmsg01 — MUST match the
 *   worker's AIOS_EVENT_MESH_AZURE_SERVICEBUS_TOPIC; see README.md)
 */

import { ServiceBusClient } from "@azure/service-bus";

import type { AccessEventEnvelope, EnvelopeSender } from "./core";

export const DEFAULT_TOPIC = "aios-r1-dev-execution-topic";

export function createServiceBusSender(env: NodeJS.ProcessEnv = process.env): EnvelopeSender {
  return {
    async send(envelope: AccessEventEnvelope): Promise<void> {
      const connectionString = env.AZURE_SERVICE_BUS_CONNECTION_STRING?.trim();
      if (!connectionString) throw new Error("service_bus_not_configured");
      const topicName = env.AZURE_SERVICE_BUS_TOPIC?.trim() || DEFAULT_TOPIC;
      const client = new ServiceBusClient(connectionString);
      try {
        const sender = client.createSender(topicName);
        try {
          await sender.sendMessages({
            body: JSON.stringify(envelope),
            messageId: envelope.idempotencyKey,
            contentType: envelope.contentType,
            correlationId: envelope.correlationId,
            subject: envelope.eventType,
            applicationProperties: {
              eventId: envelope.eventId,
              traceId: envelope.traceId,
              companyId: envelope.companyId,
              source: "harmony-access-function",
            },
          });
        } finally {
          await sender.close();
        }
      } finally {
        await client.close();
      }
    },
  };
}
