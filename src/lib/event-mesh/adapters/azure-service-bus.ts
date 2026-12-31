import "server-only";

import { DefaultAzureCredential } from "@azure/identity";
import {
  ServiceBusAdministrationClient,
  ServiceBusClient,
  type ServiceBusMessageBatch,
  type ServiceBusMessage,
  type ServiceBusReceivedMessage,
  type ServiceBusReceiver,
  type ServiceBusSender,
} from "@azure/service-bus";

import type { EventMeshRuntimeConfig } from "@/lib/event-mesh/config";
import { archiveDeadLetterRecord, archiveUndecodableDeadLetter } from "@/lib/event-mesh/dead-letter-archive";
import { safeEventMetadata, validateAiosEventEnvelope } from "@/lib/event-mesh/envelope";
import type {
  AiosEventEnvelope,
  DeadLetterRecord,
  DeliveryResult,
  EventDelivery,
  EventMesh,
  EventMeshConsumer,
  HealthResult,
  PublishResult,
} from "@/lib/event-mesh/types";

function buildFullyQualifiedNamespace(namespace: string): string {
  if (namespace.includes(".")) return namespace;
  return `${namespace}.servicebus.windows.net`;
}

/**
 * Transport selection for the Service Bus data plane. The SDK's default is
 * AMQP over TCP (ports 5671/5672): the standalone worker (Azure Container
 * Apps) can open those, but the web app (Vercel serverless) cannot — its
 * egress is web ports only, so a default client there never connects and
 * every publish fails (observed live 2026-12-30: web dispatches recorded in
 * the app's Activity log never reached the mesh). Outside the worker
 * process, route the data plane over AMQP-over-WebSockets (port 443) using
 * the runtime's global WebSocket (Node 22). The worker process — marked
 * AIOS_EVENT_MESH_WORKER=true — keeps its proven TCP path.
 */
export function serviceBusClientOptions(
  env: NodeJS.ProcessEnv = process.env,
): { webSocketOptions: { webSocket: typeof WebSocket } } | undefined {
  if (env.AIOS_EVENT_MESH_WORKER === "true") return undefined;
  const webSocketImpl = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
  if (!webSocketImpl) return undefined;
  return { webSocketOptions: { webSocket: webSocketImpl } };
}

function namespaceFromConnectionString(connectionString: string): string {
  const match = /Endpoint=sb:\/\/([^/;]+)/i.exec(connectionString);
  return match?.[1] ?? "connection-string";
}

function makeSubscriptionName(prefix: string, consumerName: string): string {
  const safe = `${prefix}-${consumerName}`.replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 50);
  return safe;
}

function encodeEnvelope(event: AiosEventEnvelope, useSessions: boolean): ServiceBusMessage {
  return {
    body: JSON.stringify(event),
    // messageId carries the idempotency key. NOTE: the deployed topic
    // (aios-r1-dev-execution-topic) is PARTITIONED, and Service Bus does not
    // offer duplicate detection on partitioned entities — so unlike the
    // postgres publish RPC (which dedupes on the key and reports
    // "duplicate"), this transport has NO broker-side dedupe. The key still
    // rides as messageId for correlation and consumer-side dedupe, and the
    // no-double-execution guarantee rests on the handlers' state-machine
    // idempotency (they check the message's persisted status before acting
    // and ack terminal states), exactly as it does for redeliveries on any
    // at-least-once transport.
    messageId: event.idempotencyKey,
    contentType: event.contentType,
    correlationId: event.correlationId,
    subject: event.eventType,
    // Only set on session-enabled topologies (see AzureServiceBusConfig).
    sessionId: useSessions ? (event.companyId ?? undefined) : undefined,
    applicationProperties: {
      eventId: event.eventId,
      traceId: event.traceId,
      companyId: event.companyId,
      approvalId: event.approvalId,
      risk: event.risk,
      attempt: event.attempt,
    },
  };
}

function decodeEnvelope(message: ServiceBusReceivedMessage): AiosEventEnvelope {
  const body = message.body as unknown;
  let parsed: unknown;

  if (typeof body === "string") {
    parsed = JSON.parse(body);
  } else if (body instanceof Uint8Array || Buffer.isBuffer(body)) {
    parsed = JSON.parse(Buffer.from(body).toString("utf8"));
  } else if (typeof body === "object" && body !== null) {
    parsed = body;
  } else {
    throw new Error("invalid_event_envelope:unsupported_body_type");
  }

  try {
    return validateAiosEventEnvelope(parsed);
  } catch (error) {
    throw new Error(`invalid_event_envelope:${error instanceof Error ? error.message : String(error)}`);
  }
}

export class AzureServiceBusEventMesh implements EventMesh {
  provider = "azure-service-bus" as const;

  private readonly fqNamespace: string;
  private readonly topicName: string;
  private readonly replayTopicName: string | null;
  private readonly subscriptionPrefix: string;
  private readonly replaySubscriptionPrefix: string;
  private readonly disableReplay: boolean;
  private readonly useSessions: boolean;
  private readonly serviceBusClient: ServiceBusClient;
  private readonly adminClient: ServiceBusAdministrationClient;
  private readonly sender: ServiceBusSender;
  private readonly stops = new Set<() => Promise<void>>();

  constructor(private readonly config: Pick<EventMeshRuntimeConfig, "workerId" | "azureServiceBus">) {
    this.topicName = config.azureServiceBus.topicName;
    this.replayTopicName = config.azureServiceBus.replayTopicName;
    this.subscriptionPrefix = config.azureServiceBus.subscriptionPrefix;
    this.replaySubscriptionPrefix = config.azureServiceBus.replaySubscriptionPrefix;
    this.disableReplay = config.azureServiceBus.disableReplay;
    this.useSessions = config.azureServiceBus.useSessions ?? false;

    const connectionString = config.azureServiceBus.connectionString ?? null;
    if (connectionString) {
      // Connection-string activation: the string embeds the namespace and is
      // the credential (namespace SAS). This is the flip-the-env switch.
      this.fqNamespace = namespaceFromConnectionString(connectionString);
      this.serviceBusClient = new ServiceBusClient(connectionString, serviceBusClientOptions());
      this.adminClient = new ServiceBusAdministrationClient(connectionString);
    } else {
      // Managed-identity activation: DefaultAzureCredential against the
      // configured namespace (requires the Service Bus data-plane RBAC roles
      // on the namespace for the caller's identity).
      this.fqNamespace = buildFullyQualifiedNamespace(config.azureServiceBus.namespace);
      const credential = new DefaultAzureCredential();
      this.serviceBusClient = new ServiceBusClient(this.fqNamespace, credential, serviceBusClientOptions());
      this.adminClient = new ServiceBusAdministrationClient(this.fqNamespace, credential);
    }
    this.sender = this.serviceBusClient.createSender(this.topicName);
  }

  async publish(event: AiosEventEnvelope): Promise<PublishResult> {
    try {
      validateAiosEventEnvelope(event);
    } catch (error) {
      return {
        ok: false,
        eventId: (event as Partial<AiosEventEnvelope>)?.eventId ?? "unknown_event",
        idempotencyKey: (event as Partial<AiosEventEnvelope>)?.idempotencyKey ?? "unknown_idempotency_key",
        status: "failed",
        transport: this.provider,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      const batch = (await this.sender.createMessageBatch()) as ServiceBusMessageBatch;
      const message = encodeEnvelope(event, this.useSessions);
      if (!batch.tryAddMessage(message)) {
        throw new Error("message_too_large_for_batch");
      }
      await this.sender.sendMessages(batch);
      return {
        ok: true,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        status: "published",
        transport: this.provider,
      };
    } catch (error) {
      return {
        ok: false,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        status: "failed",
        transport: this.provider,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async publishBatch(events: AiosEventEnvelope[]): Promise<PublishResult[]> {
    const results: PublishResult[] = [];
    let batch = (await this.sender.createMessageBatch()) as ServiceBusMessageBatch;
    const pending: AiosEventEnvelope[] = [];

    const flush = async (): Promise<void> => {
      if (!pending.length) return;
      try {
        await this.sender.sendMessages(batch);
        for (const event of pending) {
          results.push({ ok: true, eventId: event.eventId, idempotencyKey: event.idempotencyKey, status: "published", transport: this.provider });
        }
      } catch (error) {
        for (const event of pending) {
          results.push({
            ok: false,
            eventId: event.eventId,
            idempotencyKey: event.idempotencyKey,
            status: "failed",
            transport: this.provider,
            error: error instanceof Error ? error.message : "batch_publish_failed",
          });
        }
      }
      pending.length = 0;
      batch = (await this.sender.createMessageBatch()) as ServiceBusMessageBatch;
    };

    for (const event of events) {
      try {
        validateAiosEventEnvelope(event);
      } catch (error) {
        results.push({
          ok: false,
          eventId: event.eventId,
          idempotencyKey: event.idempotencyKey,
          status: "failed",
          transport: this.provider,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      const message = encodeEnvelope(event, this.useSessions);
      if (!batch.tryAddMessage(message)) {
        await flush();
        if (!batch.tryAddMessage(message)) {
          results.push({
            ok: false,
            eventId: event.eventId,
            idempotencyKey: event.idempotencyKey,
            status: "failed",
            transport: this.provider,
            error: "message_too_large_for_batch",
          });
          continue;
        }
      }
      pending.push(event);
    }
    await flush();
    return results;
  }

  private async ensureSubscription(consumer: EventMeshConsumer): Promise<void> {
    const name = makeSubscriptionName(this.subscriptionPrefix, consumer.consumerName);
    const exists = await this.adminClient.subscriptionExists(this.topicName, name);
    if (!exists) {
      await this.adminClient.createSubscription(this.topicName, name);
    }
  }

  private archiveDeadLetter(consumerName: string, event: AiosEventEnvelope, reason: string, attempt: number): void {
    const record: DeadLetterRecord = {
      id: `${consumerName}:${event.eventId}:${attempt}`,
      eventId: event.eventId,
      eventType: event.eventType,
      companyId: event.companyId,
      userId: event.userId,
      consumerName,
      reason,
      attempts: attempt,
      safeMetadata: safeEventMetadata(event),
      createdAt: new Date().toISOString(),
      replayable: true,
    };
    // Fire-and-forget: the archive module no-ops when storage is
    // unconfigured and swallows its own failures, so this can never break
    // settlement on the bus.
    void archiveDeadLetterRecord(record);
  }

  async registerConsumer(consumer: EventMeshConsumer): Promise<{ stop: () => Promise<void> }> {
    await this.ensureSubscription(consumer);
    const subscriptionName = makeSubscriptionName(this.subscriptionPrefix, consumer.consumerName);
    const receiver: ServiceBusReceiver = this.serviceBusClient.createReceiver(this.topicName, subscriptionName, {
      receiveMode: "peekLock",
      // Keep the peek lock alive across long handler runs (the worker wraps
      // handlers in a timeout, but execution can legitimately run minutes).
      // Previously parsed from env but never wired into the receiver.
      maxAutoLockRenewalDurationInMs: this.config.azureServiceBus.maxAutoLockRenewalInMs,
    });

    const close = async (): Promise<void> => {
      await receiver.close();
    };

    receiver.subscribe(
      {
        processMessage: async (message) => {
          let envelope: AiosEventEnvelope;
          try {
            envelope = decodeEnvelope(message);
          } catch (error) {
            // A message that cannot be decoded can never succeed: send it
            // straight to the dead-letter queue instead of letting the SDK
            // abandon-and-redeliver it until maxDeliveryCount, and archive
            // the trace. Settlement failures here are unrecoverable by
            // definition (the lock is already lost), so they are only logged.
            const reason = error instanceof Error ? error.message : "invalid_event_envelope";
            try {
              await receiver.deadLetterMessage(message, {
                deadLetterReason: "invalid_event_envelope",
                deadLetterErrorDescription: reason.slice(0, 1024),
              });
            } catch (settleError) {
              console.error("[event-mesh/azure-service-bus] dead-letter of undecodable message failed", {
                consumerName: consumer.consumerName,
                error: settleError instanceof Error ? settleError.message : String(settleError),
              });
            }
            void archiveUndecodableDeadLetter({
              consumerName: consumer.consumerName,
              messageId: typeof message.messageId === "string" ? message.messageId : null,
              subject: typeof message.subject === "string" ? message.subject : null,
              reason,
            });
            return;
          }
          if (!consumer.eventTypes.includes(envelope.eventType)) {
            await receiver.completeMessage(message);
            return;
          }
          const attempt = typeof message.deliveryCount === "number" ? message.deliveryCount : 1;
          const delivery: EventDelivery = {
            deliveryId: String(message.messageId ?? envelope.eventId),
            consumerName: consumer.consumerName,
            event: envelope,
            receivedAt: new Date().toISOString(),
            attempt,
            leaseExpiresAt: null,
            acknowledge: async (): Promise<DeliveryResult> => {
              await receiver.completeMessage(message);
              return { ok: true, action: "ack" };
            },
            negativeAcknowledge: async (reason: string, opts?: { retry?: boolean }): Promise<DeliveryResult> => {
              if (opts?.retry === false) {
                await receiver.deadLetterMessage(message, {
                  deadLetterReason: reason,
                  deadLetterErrorDescription: reason,
                });
                this.archiveDeadLetter(consumer.consumerName, envelope, reason, attempt);
                return { ok: true, action: "dead_letter" };
              }
              // NOTE: opts.delayMs (honored by the postgres transport via the
              // nack RPC) has no per-message equivalent on Service Bus —
              // abandon makes the message available again as soon as the lock
              // is released. Retry pacing on this transport is governed by
              // the subscription's lock duration, not by the handler's delay.
              await receiver.abandonMessage(message, {
                reason,
              });
              return { ok: true, action: "retry" };
            },
            deadLetter: async (reason: string): Promise<DeliveryResult> => {
              await receiver.deadLetterMessage(message, {
                deadLetterReason: reason,
                deadLetterErrorDescription: reason,
              });
              this.archiveDeadLetter(consumer.consumerName, envelope, reason, attempt);
              return { ok: true, action: "dead_letter" };
            },
          };

          try {
            await consumer.handler(delivery);
          } catch (error) {
            // Parity with the Postgres adapter, whose handleClaimed catches
            // handler errors and nacks the delivery row back to retry. On
            // Service Bus there is no equivalent recovery once the handler
            // has settled the message (acknowledge() is completeMessage —
            // an irreversible delete), so a post-settlement handler failure
            // cannot be retried or dead-lettered from here; what it must
            // never be is silent. Log it with the envelope identity so the
            // lost/failed delivery is visible in the worker log stream
            // instead of surfacing only as a missing downstream write
            // (the 2026-12-30 completion write-back gap looked exactly
            // like an idle mesh).
            console.error("[event-mesh/azure-service-bus] handler error", {
              consumerName: consumer.consumerName,
              eventId: envelope.eventId,
              eventType: envelope.eventType,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        },
        processError: async (args) => {
          // Never swallow receiver errors silently: a dead receiver with no
          // log line looks exactly like an idle mesh.
          console.error("[event-mesh/azure-service-bus] receiver error", {
            consumerName: consumer.consumerName,
            entityPath: args.entityPath,
            error: args.error instanceof Error ? args.error.message : String(args.error),
          });
        },
      },
      {
        autoCompleteMessages: false,
        maxConcurrentCalls: this.config.azureServiceBus.maxConcurrentCalls,
      },
    );

    this.stops.add(close);
    return {
      stop: async () => {
        this.stops.delete(close);
        await close();
      },
    };
  }

  async health(): Promise<HealthResult> {
    try {
      const topic = await this.adminClient.getTopic(this.topicName);
      return {
        ok: true,
        provider: this.provider,
        status: "healthy",
        details: {
          namespace: this.fqNamespace,
          topicName: this.topicName,
          status: topic.status,
          subscriptionPrefix: this.subscriptionPrefix,
        },
      };
    } catch (error) {
      return {
        ok: false,
        provider: this.provider,
        status: "degraded",
        details: {
          namespace: this.fqNamespace,
          topicName: this.topicName,
          error: error instanceof Error ? error.message : "health_check_failed",
        },
      };
    }
  }

  async replay(eventId: string, opts?: { consumerName?: string; reason?: string }): Promise<PublishResult> {
    if (this.disableReplay || !this.replayTopicName) {
      return {
        ok: false,
        eventId,
        idempotencyKey: eventId,
        status: "failed",
        transport: this.provider,
        error: "replay_not_supported_without_replay_topic",
      };
    }
    const replaySender = this.serviceBusClient.createSender(this.replayTopicName);
    try {
      await replaySender.sendMessages({
        body: JSON.stringify({ eventId, consumerName: opts?.consumerName ?? null, reason: opts?.reason ?? "manual_replay" }),
        messageId: eventId,
        contentType: "application/json",
        subject: "event-mesh.replay.requested",
        applicationProperties: {
          replaySubscriptionPrefix: this.replaySubscriptionPrefix,
        },
      });
      return { ok: true, eventId, idempotencyKey: eventId, status: "published", transport: this.provider };
    } catch (error) {
      return {
        ok: false,
        eventId,
        idempotencyKey: eventId,
        status: "failed",
        transport: this.provider,
        error: error instanceof Error ? error.message : "replay_failed",
      };
    } finally {
      await replaySender.close();
    }
  }

  async shutdown(): Promise<void> {
    for (const stop of Array.from(this.stops)) {
      await stop();
    }
    this.stops.clear();
    await this.sender.close();
    await this.serviceBusClient.close();
  }
}
