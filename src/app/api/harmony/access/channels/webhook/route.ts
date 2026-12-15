import { NextResponse } from "next/server";
import { webhookChannelAdapter } from "@/lib/harmony/access/channels/webhook";
import { handleAccessMessage } from "@/lib/harmony/access/service";
import { resolveCompanyIdForUser } from "@/lib/harmony/access/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Portable Harmony — generic webhook channel.
 *
 * Reference channel implementation (see the adapter for the wire format
 * and trust model). Inert until HARMONY_ACCESS_WEBHOOK_SECRET is set:
 * without it the adapter authenticates nobody and this route answers 401.
 */
export async function POST(request: Request) {
  const identity = await webhookChannelAdapter.authenticate(request);
  if (!identity) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const inbound = await webhookChannelAdapter.parseInbound(request);
  if (!inbound) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const companyId =
    identity.companyId ?? (await resolveCompanyIdForUser(identity.userId).catch(() => null));
  const reply = await handleAccessMessage({ ...identity, companyId }, inbound);
  return webhookChannelAdapter.formatReply(reply);
}
