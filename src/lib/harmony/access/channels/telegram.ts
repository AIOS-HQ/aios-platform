import "server-only";

import { resolveLinkedUserId } from "../linking";
import type {
  AccessIdentity,
  AccessInboundMessage,
  AccessReply,
  ChannelConfig,
  OutboundChannelAdapter,
} from "../types";

/**
 * Telegram channel adapter — Telegram Bot API webhook. Wire format:
 *
 *   Inbound (POST): an Update object; text messages arrive as
 *   { update_id, message: { message_id, from: { id }, chat: { id },
 *     text } }. Non-message updates (reactions, member changes, …)
 *   parse to null and are acknowledged without touching Harmony.
 *
 *   Reply: POST https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/sendMessage
 *   with { chat_id, text }.
 *
 * Trust model: Telegram is the bridge. When TELEGRAM_WEBHOOK_SECRET is
 * set (the `secret_token` given to setWebhook), every POST must present
 * it in the x-telegram-bot-api-secret-token header. The sender's
 * Telegram user id is resolved to an AIOS user through the linking
 * layer (../linking.ts) — an unlinked sender authenticates nobody. The
 * adapter is inert until TELEGRAM_BOT_TOKEN is configured.
 */

export function telegramChannelConfig(
  env: NodeJS.ProcessEnv = process.env,
): ChannelConfig {
  const missingEnv: string[] = [];
  if (!env.TELEGRAM_BOT_TOKEN) missingEnv.push("TELEGRAM_BOT_TOKEN");
  return { configured: missingEnv.length === 0, missingEnv };
}

/** Webhook secret-header check; a no-op pass when no secret is set. */
export function verifyTelegramRequest(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const secret = env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) return true;
  return request.headers.get("x-telegram-bot-api-secret-token") === secret;
}

export interface TelegramInbound {
  /** Telegram user id of the sender — the linking key. */
  fromId: string;
  /** Chat to reply to — the reply recipient. */
  chatId: string;
  text: string;
  messageId: string | null;
}

/** Extract an inbound text message from a Telegram Update payload. */
export function parseTelegramInbound(body: unknown): TelegramInbound | null {
  if (!body || typeof body !== "object") return null;
  const message = (body as Record<string, unknown>).message;
  if (!message || typeof message !== "object") return null;
  const msg = message as Record<string, unknown>;
  const text = msg.text;
  if (typeof text !== "string" || !text.trim()) return null;
  const from = msg.from as Record<string, unknown> | undefined;
  const chat = msg.chat as Record<string, unknown> | undefined;
  const fromId = from?.id;
  const chatId = chat?.id;
  if (typeof fromId !== "number" && typeof fromId !== "string") return null;
  if (typeof chatId !== "number" && typeof chatId !== "string") return null;
  return {
    fromId: String(fromId),
    chatId: String(chatId),
    text,
    messageId:
      typeof msg.message_id === "number" ? String(msg.message_id) : null,
  };
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.clone().json();
  } catch {
    return null;
  }
}

export const telegramChannelAdapter: OutboundChannelAdapter = {
  id: "telegram",

  async authenticate(request: Request): Promise<AccessIdentity | null> {
    if (!telegramChannelConfig().configured) return null;
    if (!verifyTelegramRequest(request)) return null;
    const inbound = parseTelegramInbound(await readJsonBody(request));
    if (!inbound) return null;
    const userId = await resolveLinkedUserId("telegram", inbound.fromId);
    if (!userId) return null;
    return { userId, companyId: null, mode: "bridge", channel: "telegram" };
  },

  async parseInbound(request: Request): Promise<AccessInboundMessage | null> {
    const inbound = parseTelegramInbound(await readJsonBody(request));
    if (!inbound) return null;
    return { text: inbound.text, externalRef: inbound.messageId };
  },

  async recipientOf(request: Request): Promise<string | null> {
    const inbound = parseTelegramInbound(await readJsonBody(request));
    return inbound?.chatId ?? null;
  },

  async sendReply(recipient: string, reply: AccessReply): Promise<boolean> {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) return false;
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: recipient, text: reply.reply }),
        },
      );
      if (!res.ok) {
        console.error(
          "[harmony/access/telegram] send failed",
          res.status,
          await res.text().catch(() => ""),
        );
        return false;
      }
      return true;
    } catch (err) {
      console.error("[harmony/access/telegram] send error", err);
      return false;
    }
  },

  formatReply(reply: AccessReply): Response {
    // Telegram expects a bare 200 acknowledgement; the reply itself is
    // delivered through the Bot API by sendReply.
    return Response.json({ ok: true, channel: "telegram", ...reply });
  },
};
