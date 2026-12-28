import { NextResponse } from "next/server";
import {
  parseWhatsAppInbound,
  whatsappChannelAdapter,
  whatsappChannelConfig,
  whatsappVerificationChallenge,
} from "@/lib/harmony/access/channels/whatsapp";
import { handleAccessMessage } from "@/lib/harmony/access/service";
import { resolveCompanyIdForUser } from "@/lib/harmony/access/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Portable Harmony — WhatsApp channel (Meta Cloud API).
 *
 * GET is Meta's webhook-verification handshake. POST receives inbound
 * messages and delivers Harmony's reply through the Graph API.
 * Inert (503) until WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID
 * and WHATSAPP_VERIFY_TOKEN are configured.
 */
export async function GET(request: Request) {
  const challenge = whatsappVerificationChallenge(
    new URL(request.url).searchParams,
  );
  if (challenge === null) {
    return NextResponse.json(
      { error: "verification_failed" },
      { status: 403 },
    );
  }
  return new Response(challenge, {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

export async function POST(request: Request) {
  if (!whatsappChannelConfig().configured) {
    return NextResponse.json(
      { error: "channel_not_configured" },
      { status: 503 },
    );
  }
  // Delivery/status callbacks and non-text events carry no inbound
  // message: acknowledge them without touching Harmony (Meta retries
  // non-200 webhooks, and there is nothing to execute).
  const probe = parseWhatsAppInbound(
    await request
      .clone()
      .json()
      .catch(() => null),
  );
  if (!probe) {
    return NextResponse.json({ ok: true, channel: "whatsapp", ignored: true });
  }
  const identity = await whatsappChannelAdapter.authenticate(request);
  if (!identity) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const inbound = await whatsappChannelAdapter.parseInbound(request);
  if (!inbound) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const companyId =
    identity.companyId ?? (await resolveCompanyIdForUser(identity.userId).catch(() => null));
  const reply = await handleAccessMessage({ ...identity, companyId }, inbound);
  const recipient = await whatsappChannelAdapter.recipientOf(request);
  if (recipient) {
    await whatsappChannelAdapter.sendReply(recipient, reply);
  }
  return whatsappChannelAdapter.formatReply(reply);
}
