import "server-only";

import { normalizeEmailId, resolveLinkedUserId } from "../linking";
import type {
  AccessIdentity,
  AccessInboundMessage,
  AccessReply,
  ChannelConfig,
  OutboundChannelAdapter,
} from "../types";

/**
 * Email channel adapter — inbound-email provider webhook + Resend send.
 *
 *   Inbound (POST, JSON): { "from": "sender@example.com",
 *   "subject": "…", "text": "…" } — the normalized shape an inbound
 *   email provider's webhook (Resend Inbound, Postmark, SES→forwarder,
 *   …) is configured to forward. The message text sent to Harmony is
 *   the email body, prefixed with the subject when one is present.
 *
 *   Reply: POST https://api.resend.com/emails with Bearer
 *   RESEND_API_KEY, from HARMONY_EMAIL_FROM, subject "Re: <subject>".
 *
 * Trust model: the forwarding provider is the bridge. When
 * HARMONY_EMAIL_WEBHOOK_SECRET is set, the webhook must present it via
 * the x-harmony-channel-secret header (the same header the generic
 * webhook channel uses). The sender address is resolved to an AIOS
 * user through the linking layer (../linking.ts) — explicit link row,
 * or the account-email fallback on `profiles`. The adapter is inert
 * until RESEND_API_KEY and HARMONY_EMAIL_FROM are both configured.
 */

const RESEND_API_URL = "https://api.resend.com/emails";

export function emailChannelConfig(
  env: NodeJS.ProcessEnv = process.env,
): ChannelConfig {
  const missingEnv: string[] = [];
  if (!env.RESEND_API_KEY) missingEnv.push("RESEND_API_KEY");
  if (!env.HARMONY_EMAIL_FROM) missingEnv.push("HARMONY_EMAIL_FROM");
  return { configured: missingEnv.length === 0, missingEnv };
}

/** Optional shared-secret check for the inbound webhook forwarder. */
export function verifyEmailWebhookRequest(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const secret = env.HARMONY_EMAIL_WEBHOOK_SECRET;
  if (!secret) return true;
  return request.headers.get("x-harmony-channel-secret") === secret;
}

export interface EmailInbound {
  /** Sender address (bare, lowercased) — linking key and reply recipient. */
  from: string;
  subject: string | null;
  text: string;
}

/** Extract the inbound message from the provider webhook payload. */
export function parseEmailInbound(body: unknown): EmailInbound | null {
  if (!body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;
  const fromRaw = typeof obj.from === "string" ? obj.from : "";
  const text = typeof obj.text === "string" ? obj.text : "";
  if (!fromRaw.trim() || !text.trim()) return null;
  const from = normalizeEmailId(fromRaw);
  if (!from.includes("@")) return null;
  return {
    from,
    subject: typeof obj.subject === "string" && obj.subject.trim()
      ? obj.subject.trim()
      : null,
    text,
  };
}

/** The Resend send payload for a Harmony reply. */
export function buildResendPayload(input: {
  from: string;
  to: string;
  subject: string | null;
  replyText: string;
}): { from: string; to: string; subject: string; text: string } {
  const base = input.subject?.trim() ?? "";
  const subject = base
    ? base.toLowerCase().startsWith("re:")
      ? base
      : `Re: ${base}`
    : "Harmony";
  return { from: input.from, to: input.to, subject, text: input.replyText };
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.clone().json();
  } catch {
    return null;
  }
}

export const emailChannelAdapter: OutboundChannelAdapter = {
  id: "email",

  async authenticate(request: Request): Promise<AccessIdentity | null> {
    if (!emailChannelConfig().configured) return null;
    if (!verifyEmailWebhookRequest(request)) return null;
    const inbound = parseEmailInbound(await readJsonBody(request));
    if (!inbound) return null;
    const userId = await resolveLinkedUserId("email", inbound.from);
    if (!userId) return null;
    return { userId, companyId: null, mode: "bridge", channel: "email" };
  },

  async parseInbound(request: Request): Promise<AccessInboundMessage | null> {
    const inbound = parseEmailInbound(await readJsonBody(request));
    if (!inbound) return null;
    const text = inbound.subject
      ? `${inbound.subject}\n\n${inbound.text}`
      : inbound.text;
    return { text, externalRef: inbound.subject };
  },

  async recipientOf(request: Request): Promise<string | null> {
    const inbound = parseEmailInbound(await readJsonBody(request));
    return inbound?.from ?? null;
  },

  async sendReply(
    recipient: string,
    reply: AccessReply,
    context?: { subject?: string | null },
  ): Promise<boolean> {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.HARMONY_EMAIL_FROM;
    if (!apiKey || !from) return false;
    try {
      const res = await fetch(RESEND_API_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(
          buildResendPayload({
            from,
            to: recipient,
            subject: context?.subject ?? null,
            replyText: reply.reply,
          }),
        ),
      });
      if (!res.ok) {
        console.error(
          "[harmony/access/email] send failed",
          res.status,
          await res.text().catch(() => ""),
        );
        return false;
      }
      return true;
    } catch (err) {
      console.error("[harmony/access/email] send error", err);
      return false;
    }
  },

  formatReply(reply: AccessReply): Response {
    // The forwarder expects a bare acknowledgement; the reply itself is
    // delivered through Resend by sendReply.
    return Response.json({ ok: true, channel: "email", ...reply });
  },
};
