import { NextResponse } from "next/server";
import {
  parseTelegramInbound,
  telegramChannelAdapter,
  telegramChannelConfig,
  verifyTelegramRequest,
} from "@/lib/harmony/access/channels/telegram";
import { handleAccessMessage } from "@/lib/harmony/access/service";
import { resolveCompanyIdForUser } from "@/lib/harmony/access/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Portable Harmony — Telegram channel (Bot API webhook).
 *
 * POST receives Bot API updates and delivers Harmony's reply through
 * sendMessage. Inert (503) until TELEGRAM_BOT_TOKEN is configured;
 * when TELEGRAM_WEBHOOK_SECRET is set, the secret-token header is
 * required on every update.
 */
export async function POST(request: Request) {
  if (!telegramChannelConfig().configured) {
    return NextResponse.json(
      { error: "channel_not_configured" },
      { status: 503 },
    );
  }
  if (!verifyTelegramRequest(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // Non-message updates (reactions, member changes, …) carry no
  // instruction: acknowledge them without touching Harmony.
  const probe = parseTelegramInbound(
    await request
      .clone()
      .json()
      .catch(() => null),
  );
  if (!probe) {
    return NextResponse.json({ ok: true, channel: "telegram", ignored: true });
  }
  const identity = await telegramChannelAdapter.authenticate(request);
  if (!identity) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const inbound = await telegramChannelAdapter.parseInbound(request);
  if (!inbound) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const companyId =
    identity.companyId ?? (await resolveCompanyIdForUser(identity.userId).catch(() => null));
  const reply = await handleAccessMessage({ ...identity, companyId }, inbound);
  const recipient = await telegramChannelAdapter.recipientOf(request);
  if (recipient) {
    await telegramChannelAdapter.sendReply(recipient, reply);
  }
  return telegramChannelAdapter.formatReply(reply);
}
