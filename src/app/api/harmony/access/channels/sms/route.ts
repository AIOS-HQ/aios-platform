import { NextResponse } from "next/server";
import {
  buildTwimlMessage,
  parseTwilioInbound,
  smsChannelAdapter,
} from "@/lib/harmony/access/channels/sms";
import { handleAccessMessage } from "@/lib/harmony/access/service";
import { resolveCompanyIdForUser } from "@/lib/harmony/access/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Portable Harmony — SMS channel (Twilio webhook).
 *
 * POST receives Twilio's form-encoded inbound message and answers
 * with TwiML: Harmony's reply rides the HTTP response, so no API key
 * is involved on the reply path. When TWILIO_AUTH_TOKEN is configured
 * the adapter requires a valid X-Twilio-Signature; authentication
 * failures answer 401 with an empty TwiML body (no reply SMS is sent
 * and Harmony is never touched).
 */
export async function POST(request: Request) {
  const form = await request
    .clone()
    .formData()
    .catch(() => null);
  const params: Record<string, string> = {};
  form?.forEach((value, key) => {
    if (typeof value === "string") params[key] = value;
  });
  // Malformed posts (no From/Body) get silence, not an error worth
  // retrying: an empty TwiML response sends nothing.
  if (!parseTwilioInbound(params)) {
    return new Response(buildTwimlMessage(""), {
      status: 200,
      headers: { "content-type": "text/xml; charset=utf-8" },
    });
  }
  const identity = await smsChannelAdapter.authenticate(request);
  if (!identity) {
    return new Response(buildTwimlMessage(""), {
      status: 401,
      headers: { "content-type": "text/xml; charset=utf-8" },
    });
  }
  const inbound = await smsChannelAdapter.parseInbound(request);
  if (!inbound) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const companyId =
    identity.companyId ?? (await resolveCompanyIdForUser(identity.userId).catch(() => null));
  const reply = await handleAccessMessage({ ...identity, companyId }, inbound);
  return smsChannelAdapter.formatReply(reply);
}
