/**
 * Harmony adapter webhook receiver — core logic (pure, dependency-free).
 *
 * This module deliberately imports nothing from @azure/functions or
 * @azure/service-bus so it can be unit-tested from the platform repo's
 * vitest suite and reviewed on its own. The thin handler in
 * src/functions/adapterWebhook.ts adapts HttpRequest → these primitives;
 * src/serviceBus.ts adapts the sender interface → Service Bus.
 *
 * The verification and payload contract MIRROR the platform's generic
 * webhook channel (src/lib/harmony/access/channels/webhook.ts), which is
 * the production reference implementation:
 *   Headers: x-harmony-channel-secret: <HARMONY_ACCESS_WEBHOOK_SECRET>
 *   Body:    { "userId": "<aios user id>", "companyId": "<optional>",
 *              "text": "...", "agent": "<optional>",
 *              "externalRef": "<optional correlation id>" }
 * Trust model (identical to production): the shared secret authenticates
 * the BRIDGE, not the end user. The receiver is inert — it authenticates
 * nobody (401) — until HARMONY_ACCESS_WEBHOOK_SECRET is configured.
 *
 * Hand-off: the verified inbound message is wrapped in the platform's
 * event envelope shape (eventType "workforce.message.sent", the same type
 * the a2a layer publishes for message dispatches) and enqueued to the
 * event-mesh Service Bus topic via the injected sender. See README.md for
 * exactly what remains to connect on the consuming side.
 */

import { randomUUID, timingSafeEqual } from "node:crypto";

export const WEBHOOK_SECRET_HEADER = "x-harmony-channel-secret";

/** Channels with portable adapters in the platform (src/lib/harmony/access/channels). */
export const KNOWN_CHANNELS = ["webhook", "whatsapp", "telegram", "sms", "email"] as const;
export type KnownChannel = (typeof KNOWN_CHANNELS)[number];

export interface VerifiedInbound {
  channel: string;
  userId: string;
  companyId: string | null;
  text: string;
  agent: string | null;
  externalRef: string | null;
}

export type VerifyResult =
  | { ok: true; inbound: VerifiedInbound }
  | { ok: false; status: number; error: string };

function secretMatches(presented: string | null, configured: string): boolean {
  if (!presented) return false;
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(configured, "utf8");
  // timingSafeEqual throws on length mismatch; a length difference is a
  // mismatch by definition, so it is safe to short-circuit on it.
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Verify + parse one webhook call, mirroring the production route's exact
 * decision order (src/app/api/harmony/access/channels/webhook/route.ts):
 * authenticate (secret + userId) → 401, then parse (text) → 400.
 */
export function verifyAndParse(input: {
  channel: string;
  secretHeader: string | null;
  rawBody: string;
  configuredSecret: string | undefined;
}): VerifyResult {
  if (!(KNOWN_CHANNELS as readonly string[]).includes(input.channel)) {
    return { ok: false, status: 404, error: "unknown_channel" };
  }
  // Inert until configured — the production adapter authenticates nobody
  // without the secret, and the route answers 401.
  if (!input.configuredSecret) return { ok: false, status: 401, error: "unauthorized" };
  if (!secretMatches(input.secretHeader, input.configuredSecret)) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  let body: unknown;
  try {
    body = JSON.parse(input.rawBody);
  } catch {
    // The production authenticate() reads the body for userId and returns
    // null on unparseable JSON → 401, before parseInbound ever runs.
    return { ok: false, status: 401, error: "unauthorized" };
  }
  if (!body || typeof body !== "object") return { ok: false, status: 401, error: "unauthorized" };
  const obj = body as Record<string, unknown>;

  const userId = typeof obj.userId === "string" ? obj.userId.trim() : "";
  if (!userId) return { ok: false, status: 401, error: "unauthorized" };

  const text = typeof obj.text === "string" ? obj.text : "";
  if (!text.trim()) return { ok: false, status: 400, error: "invalid_payload" };

  const companyId =
    typeof obj.companyId === "string" && obj.companyId.trim() ? obj.companyId.trim() : null;

  return {
    ok: true,
    inbound: {
      channel: input.channel,
      userId,
      companyId,
      text,
      agent: typeof obj.agent === "string" ? obj.agent : null,
      externalRef: typeof obj.externalRef === "string" ? obj.externalRef : null,
    },
  };
}

/**
 * The platform event envelope, mirrored field-for-field from
 * createAiosEventEnvelope (src/lib/event-mesh/envelope.ts) so a message
 * enqueued by this function is indistinguishable in shape from one the
 * platform publishes itself. This folder is a separate deployment unit and
 * cannot import the platform module; the shape is pinned by unit tests.
 */
export interface AccessEventEnvelope {
  eventId: string;
  eventType: "workforce.message.sent";
  eventVersion: 1;
  occurredAt: string;
  publishedAt: string;
  companyId: string | null;
  userId: string | null;
  actor: { type: "system"; id: string };
  sourceAgent: string | null;
  targetAgent: string | null;
  audience: string[];
  taskRef: null;
  objectiveId: string | null;
  approvalId: string | null;
  risk: "routine";
  category: string | null;
  priority: "normal";
  traceId: string;
  correlationId: string;
  causationId: string | null;
  idempotencyKey: string;
  attempt: number;
  maximumAttempts: number;
  scheduledFor: string | null;
  payload: Record<string, unknown>;
  context: Record<string, unknown>;
  attachmentRefs: [];
  contentType: "application/vnd.aios.event+json";
}

export function buildAccessEnvelope(
  inbound: VerifiedInbound,
  deps: { now?: Date; uuid?: () => string } = {},
): AccessEventEnvelope {
  const now = (deps.now ?? new Date()).toISOString();
  const uuid = deps.uuid ?? randomUUID;
  const traceId = uuid();
  const eventId = uuid();
  return {
    eventId,
    eventType: "workforce.message.sent",
    eventVersion: 1,
    occurredAt: now,
    publishedAt: now,
    companyId: inbound.companyId,
    userId: inbound.userId,
    actor: { type: "system", id: "harmony-access-function" },
    sourceAgent: null,
    targetAgent: inbound.agent,
    audience: [],
    taskRef: null,
    objectiveId: null,
    approvalId: null,
    risk: "routine",
    category: "harmony-access",
    priority: "normal",
    traceId,
    // The bridge's correlation id wins when present (same precedence the
    // platform envelope factory gives an explicit correlationId).
    correlationId: inbound.externalRef ?? traceId,
    causationId: null,
    // Deterministic from the bridge's externalRef when one is supplied:
    // a bridge retry of the same message produces the same idempotency key,
    // which rides as the Service Bus messageId. The deployed topic is
    // partitioned (no broker duplicate detection), so this key is what the
    // eventual consumer dedupes on — retries stay recognizable, never
    // silently indistinguishable from new messages.
    idempotencyKey: inbound.externalRef
      ? `harmony-access:${inbound.channel}:${inbound.externalRef}`
      : eventId,
    attempt: 0,
    maximumAttempts: 5,
    scheduledFor: null,
    payload: {
      kind: "message",
      channel: inbound.channel,
      text: inbound.text,
      externalRef: inbound.externalRef,
    },
    context: {
      traceSource: "harmony-access-function",
      channel: inbound.channel,
      // The workforce dispatcher dead-letters task work that arrives
      // without an execution identity; stamp one, as the a2a layer does.
      executionId: uuid(),
    },
    attachmentRefs: [],
    contentType: "application/vnd.aios.event+json",
  };
}

export interface EnvelopeSender {
  send(envelope: AccessEventEnvelope): Promise<void>;
}

export interface WebhookOutcome {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Orchestrate one webhook call: verify → build envelope → enqueue.
 * A send failure is a 502 (or 503 when the bus is not configured) so the
 * bridge retries — safe whenever the bridge supplies an externalRef,
 * because the retry carries the same idempotency key.
 */
export async function handleAdapterWebhook(
  input: {
    channel: string;
    secretHeader: string | null;
    rawBody: string;
    configuredSecret: string | undefined;
  },
  sender: EnvelopeSender,
  deps: { now?: Date; uuid?: () => string } = {},
): Promise<WebhookOutcome> {
  const verified = verifyAndParse(input);
  if (!verified.ok) {
    return { status: verified.status, body: { error: verified.error } };
  }
  const envelope = buildAccessEnvelope(verified.inbound, deps);
  try {
    await sender.send(envelope);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "service_bus_not_configured") {
      return { status: 503, body: { error: "enqueue_not_configured" } };
    }
    return { status: 502, body: { error: "enqueue_failed" } };
  }
  return {
    status: 202,
    body: { ok: true, channel: verified.inbound.channel, eventId: envelope.eventId, status: "accepted" },
  };
}
