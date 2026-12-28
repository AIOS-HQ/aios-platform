import { NextResponse } from "next/server";
import {
  emailChannelAdapter,
  emailChannelConfig,
  parseEmailInbound,
} from "@/lib/harmony/access/channels/email";
import { handleAccessMessage } from "@/lib/harmony/access/service";
import { resolveCompanyIdForUser } from "@/lib/harmony/access/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Portable Harmony — email channel (inbound provider webhook + Resend).
 *
 * POST receives the normalized inbound-email payload
 * { from, subject, text } from the provider's forwarder and delivers
 * Harmony's reply through Resend. Inert (503) until RESEND_API_KEY
 * and HARMONY_EMAIL_FROM are configured; when
 * HARMONY_EMAIL_WEBHOOK_SECRET is set, the forwarder must present it
 * via the x-harmony-channel-secret header.
 */
export async function POST(request: Request) {
  if (!emailChannelConfig().configured) {
    return NextResponse.json(
      { error: "channel_not_configured" },
      { status: 503 },
    );
  }
  const probe = parseEmailInbound(
    await request
      .clone()
      .json()
      .catch(() => null),
  );
  if (!probe) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const identity = await emailChannelAdapter.authenticate(request);
  if (!identity) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const inbound = await emailChannelAdapter.parseInbound(request);
  if (!inbound) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const companyId =
    identity.companyId ?? (await resolveCompanyIdForUser(identity.userId).catch(() => null));
  const reply = await handleAccessMessage({ ...identity, companyId }, inbound);
  const recipient = await emailChannelAdapter.recipientOf(request);
  if (recipient) {
    await emailChannelAdapter.sendReply(recipient, reply, {
      subject: probe.subject,
    });
  }
  return emailChannelAdapter.formatReply(reply);
}
