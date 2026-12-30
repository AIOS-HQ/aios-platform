import { describe, expect, it } from "vitest";

import { getEventMeshConfig } from "@/lib/event-mesh/config";

const CONN = "Endpoint=sb://aiosr1deveastusmsg01.servicebus.windows.net/;SharedAccessKeyName=mesh;SharedAccessKey=abc123";

describe("event mesh Service Bus switch (connection string)", () => {
  it("selects azure-service-bus from AZURE_SERVICE_BUS_CONNECTION_STRING alone", () => {
    const config = getEventMeshConfig({
      NODE_ENV: "production",
      AZURE_SERVICE_BUS_CONNECTION_STRING: CONN,
    });

    expect(config.provider).toBe("azure-service-bus");
    expect(config.azureServiceBus.connectionString).toBe(CONN);
    // Namespace is embedded in the connection string: not required.
    expect(config.azureServiceBus.namespace).toBe("");
    expect(config.azureServiceBus.useSessions).toBe(false);
  });

  it("accepts the AIOS_-prefixed connection string variable", () => {
    const config = getEventMeshConfig({
      NODE_ENV: "production",
      AIOS_EVENT_MESH_AZURE_SERVICEBUS_CONNECTION_STRING: CONN,
    });

    expect(config.provider).toBe("azure-service-bus");
    expect(config.azureServiceBus.connectionString).toBe(CONN);
  });

  it("explicit provider wins over the connection string switch", () => {
    const config = getEventMeshConfig({
      NODE_ENV: "production",
      AIOS_EVENT_MESH_PROVIDER: "postgres",
      AZURE_SERVICE_BUS_CONNECTION_STRING: CONN,
    });

    expect(config.provider).toBe("postgres");
  });

  it("explicit azure-service-bus provider + connection string needs no namespace", () => {
    const config = getEventMeshConfig({
      NODE_ENV: "production",
      AIOS_EVENT_MESH_PROVIDER: "azure-service-bus",
      AZURE_SERVICE_BUS_CONNECTION_STRING: CONN,
      AIOS_EVENT_MESH_AZURE_SERVICEBUS_TOPIC: "aios.events",
    });

    expect(config.provider).toBe("azure-service-bus");
    expect(config.azureServiceBus.topicName).toBe("aios.events");
    expect(config.azureServiceBus.connectionString).toBe(CONN);
  });

  it("unconfigured behavior is unchanged: production default stays postgres", () => {
    const config = getEventMeshConfig({ NODE_ENV: "production" });

    expect(config.provider).toBe("postgres");
    expect(config.azureServiceBus.connectionString).toBeNull();
  });

  it("parses the sessions opt-in", () => {
    const config = getEventMeshConfig({
      NODE_ENV: "production",
      AZURE_SERVICE_BUS_CONNECTION_STRING: CONN,
      AIOS_EVENT_MESH_AZURE_SERVICEBUS_USE_SESSIONS: "true",
    });

    expect(config.azureServiceBus.useSessions).toBe(true);
  });
});
