import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizePhoneId, resolveLinkedUserId } from "../linking";
import type {
  AccessIdentity,
  AccessInboundMessage,
  AccessReply,
  ChannelConfig,
  OutboundChannelAdapter,
} from "../types";

/**
 * WhatsApp channel adapter — Meta WhatsApp Business Cloud API, direct
 * (no BSP). Wire format:
 *
 *   Verification (GET, handled by the route): Meta sends
 *   hub.mode=subscribe & hub.verify_token & hub.challenge; the route
 *   answers the challenge when the token matches WHATSAPP_VERIFY_TOKEN.
 *
 *   Inbound (POST): { entry: [{ changes: [{ value: {
 *     messages: [{ id, from: "<wa_id digits>", type: "text",
 *                  text: { body } }],
 *     statuses: [...] } }] }] }
 *   Delivery/status callbacks carry no `messages` and are acknowledged
 *   without touching Harmony.
 *
 *   Reply: POST https://graph.facebook.com/v21.0/<WHATSAPP_PHONE_NUMBER_ID>/messages
 *   with Bearer WHATSAPP_ACCESS_TOKEN.
 *
 * Trust model: Meta is the bridge. When WHATSAPP_APP_SECRET is set,
 * POST authenticity is verified via the X-Hub-Signature-256 HMAC over
 * the raw body; the sender's wa_id is then resolved to an AIOS user
 * through the linking layer (../linking.ts) — an unlinked number
 * authenticates nobody. The adapter is inert until WHATSAPP_ACCESS_TOKEN,
 * WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_VERIFY_TOKEN are all configured.
 */

const GRAPH_API_BASE = "https://graph.facebook.com/v21.0";

export function whatsappChannelConfig(
  env: NodeJS.ProcessEnv = process.env,
): ChannelConfig {
  const missingEnv: string[] = [];
  if (!env.WHATSAPP_ACCESS_TOKEN) missingEnv.push("WHATSAPP_ACCESS_TOKEN");
  if (!env.WHATSAPP_PHONE_NUMBER_ID) missingEnv.push("WHATSAPP_PHONE_NUMBER_ID");
  if (!env.WHATSAPP_VERIFY_TOKEN) missingEnv.push("WHATSAPP_VERIFY_TOKEN");
  return { configured: missingEnv.length === 0, missingEnv };
}

/** Meta webhook-verification handshake: returns the challenge to echo. */
export function whatsappVerificationChallenge(
  params: URLSearchParams,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const verifyToken = env.WHATSAPP_VERIFY_TOKEN;
  if (!verifyToken) return null;
  if (params.get("hub.mode") !== "subscribe") return null;
  if (params.get("hub.verify_token") !== verifyToken) return null;
  const challenge = params.get("hub.challenge");
  return challenge && challenge.length > 0 ? challenge : null;
}

/** X-Hub-Signature-256 check (only when WHATSAPP_APP_SECRET is set). */
export function verifyWhatsAppSignature(
  rawBody: string,
  signatureHeader: string | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const appSecret = env.WHATSAPP_APP_SECRET;
  if (!appSecret) return true; // signature not configured — nothing to verify
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const presented = signatureHeader.slice("sha256=".length);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(presented, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface WhatsAppInbound {
  /** Sender wa_id (digits, no "+"). Also the reply recipient. */
  from: string;
  text: string;
  messageId: string | null;
}

/** Extract the first inbound text message from a Cloud API payload. */
export function parseWhatsAppInbound(body: unknown): WhatsAppInbound | null {
  if (!body || typeof body !== "object") return null;
  const entries = (body as Record<string, unknown>).entry;
  if (!Array.isArray(entries)) return null;
  for (const entry of entries) {
    const changes = (entry as Record<string, unknown>)?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as Record<string, unknown>)?.value;
      if (!value || typeof value !== "object") continue;
      const messages = (value as Record<string, unknown>).messages;
      if (!Array.isArray(messages)) continue;
      for (const message of messages) {
        const msg = message as Record<string, unknown>;
        if (msg?.type !== "text") continue;
        const text = (msg.text as Record<string, unknown>)?.body;
        const from = msg.from;
        if (typeof text !== "string" || !text.trim()) continue;
        if (typeof from !== "string" || !from.trim()) continue;
        return {
          from: normalizePhoneId(from),
          text,
          messageId: typeof msg.id === "string" ? msg.id : null,
        };
      }
    }
  }
  return null;
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.clone().json();
  } catch {
    return null;
  }
}

export const whatsappChannelAdapter: OutboundChannelAdapter = {
  id: "whatsapp",

  async authenticate(request: Request): Promise<AccessIdentity | null> {
    if (!whatsappChannelConfig().configured) return null;
    if (process.env.WHATSAPP_APP_SECRET) {
      let rawBody = "";
      try {
        rawBody = await request.clone().text();
      } catch {
        return null;
      }
      if (
        !verifyWhatsAppSignature(
          rawBody,
          request.headers.get("x-hub-signature-256"),
        )
      ) {
        return null;
      }
    }
    const inbound = parseWhatsAppInbound(await readJsonBody(request));
    if (!inbound) return null;
    const userId = await resolveLinkedUserId("whatsapp", inbound.from);
    if (!userId) return null;
    return { userId, companyId: null, mode: "bridge", channel: "whatsapp" };
  },

  async parseInbound(request: Request): Promise<AccessInboundMessage | null> {
    const inbound = parseWhatsAppInbound(await readJsonBody(request));
    if (!inbound) return null;
    return { text: inbound.text, externalRef: inbound.messageId };
  },

  async recipientOf(request: Request): Promise<string | null> {
    const inbound = parseWhatsAppInbound(await readJsonBody(request));
    return inbound?.from ?? null;
  },

  async sendReply(recipient: string, reply: AccessReply): Promise<boolean> {
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) return false;
    try {
      const res = await fetch(`${GRAPH_API_BASE}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: recipient,
          type: "text",
          text: { body: reply.reply },
        }),
      });
      if (!res.ok) {
        console.error(
          "[harmony/access/whatsapp] send failed",
          res.status,
          await res.text().catch(() => ""),
        );
        return false;
      }
      return true;
    } catch (err) {
      console.error("[harmony/access/whatsapp] send error", err);
      return false;
    }
  },

  formatReply(reply: AccessReply): Response {
    // Meta expects a bare 200 acknowledgement; the reply itself is
    // delivered through the Graph API by sendReply.
    return Response.json({ ok: true, channel: "whatsapp", ...reply });
  },
};
