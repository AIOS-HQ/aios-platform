import { describe, expect, it, vi } from "vitest";

// The Azure Functions app in functions/ is a separate deployment unit; its
// pure core is imported here by relative path so the platform suite pins
// the contract it mirrors (the production webhook channel adapter).
import {
  buildAccessEnvelope,
  handleAdapterWebhook,
  verifyAndParse,
  type AccessEventEnvelope,
} from "../../functions/src/core";

const SECRET = "test-bridge-secret";

function body(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ userId: "user-1", text: "hello harmony", ...overrides });
}

function fixedDeps() {
  let n = 0;
  return {
    now: new Date("2026-12-30T12:00:00.000Z"),
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  };
}

describe("adapter webhook verification (mirrors the production webhook channel)", () => {
  it("is inert when HARMONY_ACCESS_WEBHOOK_SECRET is not configured", () => {
    const result = verifyAndParse({ channel: "webhook", secretHeader: SECRET, rawBody: body(), configuredSecret: undefined });
    expect(result).toEqual({ ok: false, status: 401, error: "unauthorized" });
  });

  it("rejects a missing or wrong secret header", () => {
    expect(verifyAndParse({ channel: "webhook", secretHeader: null, rawBody: body(), configuredSecret: SECRET }).ok).toBe(false);
    const wrong = verifyAndParse({ channel: "webhook", secretHeader: "wrong-secret-value", rawBody: body(), configuredSecret: SECRET });
    expect(wrong).toEqual({ ok: false, status: 401, error: "unauthorized" });
  });

  it("rejects unknown channels with 404 before checking the secret", () => {
    const result = verifyAndParse({ channel: "smoke-signals", secretHeader: null, rawBody: body(), configuredSecret: undefined });
    expect(result).toEqual({ ok: false, status: 404, error: "unknown_channel" });
  });

  it("mirrors the production order: unparseable body / missing userId → 401, missing text → 400", () => {
    expect(verifyAndParse({ channel: "whatsapp", secretHeader: SECRET, rawBody: "{nope", configuredSecret: SECRET })).toEqual({
      ok: false,
      status: 401,
      error: "unauthorized",
    });
    expect(verifyAndParse({ channel: "whatsapp", secretHeader: SECRET, rawBody: body({ userId: "  " }), configuredSecret: SECRET })).toEqual({
      ok: false,
      status: 401,
      error: "unauthorized",
    });
    expect(verifyAndParse({ channel: "whatsapp", secretHeader: SECRET, rawBody: body({ text: "   " }), configuredSecret: SECRET })).toEqual({
      ok: false,
      status: 400,
      error: "invalid_payload",
    });
  });

  it("accepts a well-formed bridge payload and normalizes the identity", () => {
    const result = verifyAndParse({
      channel: "telegram",
      secretHeader: SECRET,
      rawBody: body({ companyId: " company-9 ", agent: "harmony", externalRef: "tg-123" }),
      configuredSecret: SECRET,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.inbound).toEqual({
        channel: "telegram",
        userId: "user-1",
        companyId: "company-9",
        text: "hello harmony",
        agent: "harmony",
        externalRef: "tg-123",
      });
    }
  });
});

describe("access envelope (platform shape)", () => {
  it("builds a workforce.message.sent envelope with deterministic idempotency from externalRef", () => {
    const envelope = buildAccessEnvelope(
      { channel: "whatsapp", userId: "user-1", companyId: null, text: "hi", agent: null, externalRef: "wa-42" },
      fixedDeps(),
    );

    expect(envelope.eventType).toBe("workforce.message.sent");
    expect(envelope.eventVersion).toBe(1);
    expect(envelope.contentType).toBe("application/vnd.aios.event+json");
    expect(envelope.idempotencyKey).toBe("harmony-access:whatsapp:wa-42");
    expect(envelope.correlationId).toBe("wa-42");
    expect(envelope.companyId).toBeNull();
    expect(envelope.payload).toMatchObject({ kind: "message", channel: "whatsapp", text: "hi", externalRef: "wa-42" });
    expect(envelope.context).toMatchObject({ traceSource: "harmony-access-function", channel: "whatsapp" });
    expect(typeof envelope.context.executionId).toBe("string");
    expect(envelope.attempt).toBe(0);
    expect(envelope.maximumAttempts).toBe(5);
    expect(envelope.occurredAt).toBe("2026-12-30T12:00:00.000Z");
  });

  it("falls back to the event id as idempotency key without an externalRef", () => {
    const envelope = buildAccessEnvelope(
      { channel: "webhook", userId: "user-1", companyId: "c-1", text: "hi", agent: "mason", externalRef: null },
      fixedDeps(),
    );
    expect(envelope.idempotencyKey).toBe(envelope.eventId);
    expect(envelope.targetAgent).toBe("mason");
    expect(envelope.correlationId).toBe(envelope.traceId);
  });
});

describe("handleAdapterWebhook hand-off", () => {
  it("enqueues the envelope and answers 202 with the event id", async () => {
    const sent: AccessEventEnvelope[] = [];
    const sender = {
      send: vi.fn(async (envelope: AccessEventEnvelope) => {
        sent.push(envelope);
      }),
    };

    const outcome = await handleAdapterWebhook(
      { channel: "sms", secretHeader: SECRET, rawBody: body({ externalRef: "sms-7" }), configuredSecret: SECRET },
      sender,
      fixedDeps(),
    );

    expect(outcome.status).toBe(202);
    expect(outcome.body).toMatchObject({ ok: true, channel: "sms", status: "accepted" });
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sent[0]?.idempotencyKey).toBe("harmony-access:sms:sms-7");
    expect(outcome.body.eventId).toBe(sent[0]?.eventId);
  });

  it("never calls the sender when verification fails", async () => {
    const sender = { send: vi.fn(async () => undefined) };
    const outcome = await handleAdapterWebhook(
      { channel: "webhook", secretHeader: "nope-nope", rawBody: body(), configuredSecret: SECRET },
      sender,
    );
    expect(outcome.status).toBe(401);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("maps a sender failure to 502 so the bridge retries", async () => {
    const sender = {
      send: vi.fn(async () => {
        throw new Error("amqp_down");
      }),
    };
    const outcome = await handleAdapterWebhook(
      { channel: "email", secretHeader: SECRET, rawBody: body(), configuredSecret: SECRET },
      sender,
    );
    expect(outcome).toEqual({ status: 502, body: { error: "enqueue_failed" } });
  });

  it("maps an unconfigured bus to 503", async () => {
    const sender = {
      send: vi.fn(async () => {
        throw new Error("service_bus_not_configured");
      }),
    };
    const outcome = await handleAdapterWebhook(
      { channel: "email", secretHeader: SECRET, rawBody: body(), configuredSecret: SECRET },
      sender,
    );
    expect(outcome).toEqual({ status: 503, body: { error: "enqueue_not_configured" } });
  });
});
