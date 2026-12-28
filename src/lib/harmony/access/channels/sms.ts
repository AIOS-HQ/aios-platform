import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizePhoneId, resolveLinkedUserId } from "../linking";
import type {
  AccessIdentity,
  AccessInboundMessage,
  AccessReply,
  ChannelConfig,
  HarmonyChannelAdapter,
} from "../types";

/**
 * SMS channel adapter — Twilio Programmable SMS webhook. Wire format:
 *
 *   Inbound (POST, application/x-www-form-urlencoded): From, Body,
 *   MessageSid, … posted by Twilio to the number's webhook URL.
 *
 *   Reply: TwiML in the HTTP response —
 *   <Response><Message>…</Message></Response> — so the reply path
 *   needs NO API key and NO outbound call; Twilio sends the SMS.
 *
 * Trust model: Twilio is the bridge. When TWILIO_AUTH_TOKEN is set,
 * every POST must carry a valid X-Twilio-Signature (HMAC-SHA1 over the
 * full webhook URL + the sorted POST parameters, per Twilio's request
 * validation spec); without the token the webhook is unauthenticated
 * and anyone who knows the URL could post — signature validation is
 * therefore strongly recommended, and the channel status reports it
 * as a (soft) missing item. Note the signature covers the exact URL
 * Twilio invoked: behind proxies/rewrites that must be the public
 * webhook URL, which is what `request.url` carries on Vercel.
 *
 * The sender's number is resolved to an AIOS user through the linking
 * layer (../linking.ts) — an unlinked number authenticates nobody.
 * Unlike the credential channels, SMS has no hard env gate: with no
 * token configured the channel still answers (validation off), exactly
 * as specified for the TwiML reply path.
 */

export function smsChannelConfig(
  env: NodeJS.ProcessEnv = process.env,
): ChannelConfig & { signatureValidation: boolean } {
  const signatureValidation = Boolean(env.TWILIO_AUTH_TOKEN);
  return {
    configured: true,
    missingEnv: [],
    signatureValidation,
  };
}

export interface TwilioInbound {
  /** Sender number as posted by Twilio (E.164, e.g. "+1849…"). */
  from: string;
  /** Sender number in canonical digits-only linking form. */
  fromId: string;
  body: string;
  messageSid: string | null;
}

/** Extract the inbound message from Twilio's form parameters. */
export function parseTwilioInbound(
  params: URLSearchParams | Record<string, string>,
): TwilioInbound | null {
  const get = (key: string): string | null =>
    params instanceof URLSearchParams
      ? params.get(key)
      : (params[key] ?? null);
  const from = get("From");
  const body = get("Body");
  if (!from || !from.trim()) return null;
  if (body === null || !body.trim()) return null;
  return {
    from,
    fromId: normalizePhoneId(from),
    body,
    messageSid: get("MessageSid"),
  };
}

/**
 * Twilio request validation: HMAC-SHA1 (base64) of the webhook URL with
 * each POST parameter appended as key+value in sorted key order, keyed
 * by the account auth token.
 */
export function validateTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>,
  signature: string | null,
): boolean {
  if (!signature) return false;
  let data = url;
  for (const key of Object.keys(params).sort()) {
    data += key + params[key];
  }
  const expected = createHmac("sha1", authToken).update(data).digest("base64");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** TwiML that sends `text` back as an SMS reply; empty text = no reply. */
export function buildTwimlMessage(text: string): string {
  if (!text.trim()) return `<?xml version="1.0" encoding="UTF-8"?><Response/>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(text)}</Message></Response>`;
}

async function readFormParams(
  request: Request,
): Promise<Record<string, string> | null> {
  try {
    const form = await request.clone().formData();
    const params: Record<string, string> = {};
    form.forEach((value, key) => {
      if (typeof value === "string") params[key] = value;
    });
    return params;
  } catch {
    return null;
  }
}

export const smsChannelAdapter: HarmonyChannelAdapter = {
  id: "sms",

  async authenticate(request: Request): Promise<AccessIdentity | null> {
    const params = await readFormParams(request);
    if (!params) return null;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    if (authToken) {
      const valid = validateTwilioSignature(
        authToken,
        request.url,
        params,
        request.headers.get("x-twilio-signature"),
      );
      if (!valid) return null;
    }
    const inbound = parseTwilioInbound(params);
    if (!inbound) return null;
    const userId = await resolveLinkedUserId("sms", inbound.fromId);
    if (!userId) return null;
    return { userId, companyId: null, mode: "bridge", channel: "sms" };
  },

  async parseInbound(request: Request): Promise<AccessInboundMessage | null> {
    const params = await readFormParams(request);
    if (!params) return null;
    const inbound = parseTwilioInbound(params);
    if (!inbound) return null;
    return { text: inbound.body, externalRef: inbound.messageSid };
  },

  formatReply(reply: AccessReply): Response {
    return new Response(buildTwimlMessage(reply.reply), {
      status: 200,
      headers: { "content-type": "text/xml; charset=utf-8" },
    });
  },
};
