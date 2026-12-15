import "server-only";

import type {
  AccessIdentity,
  AccessInboundMessage,
  AccessReply,
  HarmonyChannelAdapter,
} from "../types";

/**
 * Generic webhook channel adapter — the reference implementation of the
 * HarmonyChannelAdapter contract.
 *
 * A trusted external bridge (e.g. a WhatsApp/Telegram bridge service, a
 * mobile push relay, an automation platform) POSTs:
 *   Headers: x-harmony-channel-secret: <HARMONY_ACCESS_WEBHOOK_SECRET>
 *   Body:    { "userId": "<aios user id>", "companyId": "<optional>",
 *              "text": "...", "externalRef": "<optional correlation id>" }
 * and receives the AccessReply as JSON.
 *
 * Trust model: the shared secret authenticates the BRIDGE, not the end
 * user; linking the bridge's external identities to AIOS user ids is the
 * bridge's responsibility (documented in the portability notes). The
 * adapter is inert — authenticate() always returns null — until
 * HARMONY_ACCESS_WEBHOOK_SECRET is configured, mirroring the autonomy
 * tick route's secret discipline.
 */
export const webhookChannelAdapter: HarmonyChannelAdapter = {
  id: "webhook",

  async authenticate(request: Request): Promise<AccessIdentity | null> {
    const secret = process.env.HARMONY_ACCESS_WEBHOOK_SECRET;
    if (!secret) return null;
    if (request.headers.get("x-harmony-channel-secret") !== secret) {
      return null;
    }
    let body: unknown;
    try {
      body = await request.clone().json();
    } catch {
      return null;
    }
    const userId =
      body && typeof body === "object"
        ? (body as Record<string, unknown>).userId
        : null;
    if (typeof userId !== "string" || !userId.trim()) return null;
    const companyId =
      body && typeof body === "object"
        ? (body as Record<string, unknown>).companyId
        : null;
    return {
      userId: userId.trim(),
      companyId: typeof companyId === "string" && companyId.trim() ? companyId.trim() : null,
      mode: "bridge",
      channel: "webhook",
    };
  },

  async parseInbound(request: Request): Promise<AccessInboundMessage | null> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return null;
    }
    if (!body || typeof body !== "object") return null;
    const obj = body as Record<string, unknown>;
    const text = typeof obj.text === "string" ? obj.text : "";
    if (!text.trim()) return null;
    return {
      text,
      agent: typeof obj.agent === "string" ? obj.agent : null,
      externalRef: typeof obj.externalRef === "string" ? obj.externalRef : null,
    };
  },

  formatReply(reply: AccessReply): Response {
    return Response.json({ ok: true, channel: "webhook", ...reply });
  },
};
