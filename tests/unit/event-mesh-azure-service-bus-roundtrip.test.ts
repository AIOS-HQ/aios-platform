import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiosEventEnvelope } from "@/lib/event-mesh/types";
import { createAiosEventEnvelope } from "@/lib/event-mesh/envelope";

const clientCtorArgs: unknown[][] = [];
const sentMessages: unknown[] = [];
const completeMessageMock = vi.fn();
const abandonMessageMock = vi.fn();
const deadLetterMessageMock = vi.fn();
const archiveDeadLetterRecordMock = vi.fn();
const archiveUndecodableDeadLetterMock = vi.fn();

let processMessageHandler: ((message: never) => Promise<void>) | null = null;
let processErrorHandler: ((args: never) => Promise<void>) | null = null;

vi.mock("@azure/identity", () => ({
  DefaultAzureCredential: vi.fn(),
}));

vi.mock("@/lib/event-mesh/dead-letter-archive", () => ({
  archiveDeadLetterRecord: archiveDeadLetterRecordMock,
  archiveUndecodableDeadLetter: archiveUndecodableDeadLetterMock,
}));

vi.mock("@azure/service-bus", () => {
  class ServiceBusClient {
    constructor(...args: unknown[]) {
      clientCtorArgs.push(args);
    }
    createSender = vi.fn(() => ({
      createMessageBatch: vi.fn(async () => ({
        tryAddMessage: (message: unknown) => {
          sentMessages.push(message);
          return true;
        },
      })),
      sendMessages: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
    }));
    createReceiver = vi.fn(() => ({
      subscribe: (handlers: { processMessage: never; processError: never }) => {
        processMessageHandler = handlers.processMessage;
        processErrorHandler = handlers.processError;
        return { close: vi.fn(async () => undefined) };
      },
      completeMessage: completeMessageMock,
      abandonMessage: abandonMessageMock,
      deadLetterMessage: deadLetterMessageMock,
      close: vi.fn(async () => undefined),
    }));
    close = vi.fn(async () => undefined);
  }

  class ServiceBusAdministrationClient {
    subscriptionExists = vi.fn(async () => true);
    createSubscription = vi.fn(async () => undefined);
    getTopic = vi.fn(async () => ({ status: "Active" }));
  }

  return { ServiceBusClient, ServiceBusAdministrationClient };
});

function makeEnvelope(overrides: Partial<AiosEventEnvelope> = {}): AiosEventEnvelope {
  return createAiosEventEnvelope({
    eventType: "workforce.task.created",
    companyId: "company-1",
    userId: "user-1",
    sourceAgent: "mason",
    targetAgent: "julius",
    payload: { task: "run", nested: { n: 1 } },
    context: { env: "test" },
    ...overrides,
  });
}

function makeConfig(overrides: Record<string, unknown> = {}) {
  return {
    workerId: "runtime-r1",
    azureServiceBus: {
      namespace: "aios-test-namespace",
      connectionString: null,
      useSessions: false,
      topicName: "aios-r1-dev-execution-topic",
      replayTopicName: null,
      subscriptionPrefix: "aios-runtime-r1",
      replaySubscriptionPrefix: "aios-runtime-r1-replay",
      disableReplay: true,
      maxConcurrentCalls: 8,
      maxAutoLockRenewalInMs: 120000,
      ...overrides,
    },
  } as const;
}

describe("AzureServiceBusEventMesh switch behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clientCtorArgs.length = 0;
    sentMessages.length = 0;
    processMessageHandler = null;
    processErrorHandler = null;
    completeMessageMock.mockResolvedValue(undefined);
    abandonMessageMock.mockResolvedValue(undefined);
    deadLetterMessageMock.mockResolvedValue(undefined);
    archiveDeadLetterRecordMock.mockResolvedValue(true);
    archiveUndecodableDeadLetterMock.mockResolvedValue(true);
  });

  it("round-trips an envelope: publish → broker message → consumer handler receives an equal envelope", async () => {
    const { AzureServiceBusEventMesh } = await import("@/lib/event-mesh/adapters/azure-service-bus");
    const adapter = new AzureServiceBusEventMesh(makeConfig());
    const event = makeEnvelope();

    const published = await adapter.publish(event);
    expect(published.ok).toBe(true);
    expect(sentMessages).toHaveLength(1);

    const wire = sentMessages[0] as { body: string; messageId: string; subject: string; sessionId?: string };
    // The idempotency key rides as the broker messageId (duplicate detection).
    expect(wire.messageId).toBe(event.idempotencyKey);
    expect(wire.subject).toBe(event.eventType);
    // Non-session topology: no sessionId is set by default.
    expect(wire.sessionId).toBeUndefined();

    const received: AiosEventEnvelope[] = [];
    await adapter.registerConsumer({
      consumerName: "aios-workforce-dispatcher",
      eventTypes: ["workforce.task.created"],
      handler: async (delivery) => {
        received.push(delivery.event);
        await delivery.acknowledge();
      },
    });
    expect(processMessageHandler).toBeTypeOf("function");

    await processMessageHandler!({
      body: wire.body,
      messageId: wire.messageId,
      deliveryCount: 1,
    } as never);

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(event);
    expect(completeMessageMock).toHaveBeenCalledTimes(1);
  });

  it("sets sessionId = companyId only when sessions are enabled", async () => {
    const { AzureServiceBusEventMesh } = await import("@/lib/event-mesh/adapters/azure-service-bus");
    const adapter = new AzureServiceBusEventMesh(makeConfig({ useSessions: true }));
    const event = makeEnvelope();

    await adapter.publish(event);

    const wire = sentMessages[0] as { sessionId?: string };
    expect(wire.sessionId).toBe("company-1");
  });

  it("constructs the clients from the connection string when one is configured", async () => {
    const { AzureServiceBusEventMesh } = await import("@/lib/event-mesh/adapters/azure-service-bus");
    const conn = "Endpoint=sb://aiosr1deveastusmsg01.servicebus.windows.net/;SharedAccessKeyName=mesh;SharedAccessKey=abc";
    new AzureServiceBusEventMesh(makeConfig({ connectionString: conn, namespace: "" }));

    expect(clientCtorArgs.length).toBeGreaterThanOrEqual(1);
    expect(clientCtorArgs[0]).toEqual([conn, { webSocketOptions: { webSocket: WebSocket } }]);
  });

  it("dead-letters an undecodable message immediately and archives the trace", async () => {
    const { AzureServiceBusEventMesh } = await import("@/lib/event-mesh/adapters/azure-service-bus");
    const adapter = new AzureServiceBusEventMesh(makeConfig());
    const handler = vi.fn(async () => undefined);
    await adapter.registerConsumer({
      consumerName: "aios-workforce-dispatcher",
      eventTypes: ["workforce.task.created"],
      handler,
    });

    await processMessageHandler!({ body: "{not-json", messageId: "m-1", deliveryCount: 1 } as never);

    expect(handler).not.toHaveBeenCalled();
    expect(abandonMessageMock).not.toHaveBeenCalled();
    expect(deadLetterMessageMock).toHaveBeenCalledTimes(1);
    expect(deadLetterMessageMock.mock.calls[0]?.[1]).toMatchObject({ deadLetterReason: "invalid_event_envelope" });
    expect(archiveUndecodableDeadLetterMock).toHaveBeenCalledTimes(1);
    expect(archiveUndecodableDeadLetterMock.mock.calls[0]?.[0]).toMatchObject({
      consumerName: "aios-workforce-dispatcher",
      messageId: "m-1",
    });
  });

  it("archives a record when a handler dead-letters a delivery", async () => {
    const { AzureServiceBusEventMesh } = await import("@/lib/event-mesh/adapters/azure-service-bus");
    const adapter = new AzureServiceBusEventMesh(makeConfig());
    const event = makeEnvelope();
    await adapter.registerConsumer({
      consumerName: "aios-workforce-dispatcher",
      eventTypes: ["workforce.task.created"],
      handler: async (delivery) => {
        await delivery.deadLetter("agent_message_not_found");
      },
    });

    await processMessageHandler!({
      body: JSON.stringify(event),
      messageId: event.idempotencyKey,
      deliveryCount: 2,
    } as never);

    expect(deadLetterMessageMock).toHaveBeenCalledTimes(1);
    expect(archiveDeadLetterRecordMock).toHaveBeenCalledTimes(1);
    expect(archiveDeadLetterRecordMock.mock.calls[0]?.[0]).toMatchObject({
      eventId: event.eventId,
      eventType: "workforce.task.created",
      consumerName: "aios-workforce-dispatcher",
      reason: "agent_message_not_found",
      attempts: 2,
    });
  });

  it("logs receiver errors instead of swallowing them", async () => {
    const { AzureServiceBusEventMesh } = await import("@/lib/event-mesh/adapters/azure-service-bus");
    const adapter = new AzureServiceBusEventMesh(makeConfig());
    await adapter.registerConsumer({
      consumerName: "aios-workforce-dispatcher",
      eventTypes: ["workforce.task.created"],
      handler: async () => undefined,
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await processErrorHandler!({ entityPath: "aios.events/subscriptions/x", error: new Error("amqp_link_detached") } as never);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]?.[1]?.error ?? "")).toContain("amqp_link_detached");
    } finally {
      errorSpy.mockRestore();
    }
  });
});
