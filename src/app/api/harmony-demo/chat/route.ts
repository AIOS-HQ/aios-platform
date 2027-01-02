import { NextResponse } from "next/server";
import { getProvider, isRealProviderConfigured } from "@/lib/ai/provider";
import { rateLimitDistributed, clientIp } from "@/lib/security/rate-limit";
import {
  MAX_SESSION_USER_MESSAGES,
  cannedReply,
  isSessionCapped,
  normalizeSessionId,
  sanitizeHistory,
} from "@/lib/harmony/demo/guardrails";
import { buildDemoPrompt, buildDemoSystemPrompt } from "@/lib/harmony/demo/prompt";
import { resolveDemoVertical } from "@/lib/harmony/demo/profiles";

/**
 * Public "Try Harmony" demo chat — POST /api/harmony-demo/chat.
 *
 * A DEDICATED, SCOPED surface, deliberately separate from the internal
 * Harmony command chat (/api/harmony/chat): it never imports or calls the
 * operator brain, tools, integrations, or any company/founder data. The
 * model performs only as the WhatsApp clerk of the fictional sample
 * business for the vertical the visitor picked (see
 * @/lib/harmony/demo/profiles) via a plain provider `generate` call. The
 * `vertical` body field is optional: a missing or unknown value falls back
 * to the default real-estate profile rather than failing the chat — the
 * demo is a sales surface, and the field only selects which fictional
 * business Harmony performs for.
 *
 * Abuse posture (public + unauthenticated + spends tokens):
 * - Rate limits: per IP and per session (distributed limiter, in-memory
 *   fallback), sized for a sales demo, not a chat product.
 * - Per-session message cap: past the cap the route returns a canned reply
 *   and never calls the provider.
 * - Transcript re-validated and truncated server-side on every turn.
 * - When no real AI provider is configured, the route returns a graceful
 *   canned reply instead of the mock provider's echo (which would parrot
 *   the transcript back at the visitor).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function tooMany(resetAt: number) {
  return NextResponse.json(
    { ok: false, error: "rate_limited" },
    {
      status: 429,
      headers: {
        "Retry-After": String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))),
      },
    },
  );
}

export async function POST(request: Request) {
  const ip = clientIp(request);

  const ipLimit = await rateLimitDistributed(`harmony-demo:ip:${ip}`, {
    limit: 30,
    windowMs: 10 * 60_000,
  });
  if (!ipLimit.ok) return tooMany(ipLimit.resetAt);

  const body = (await request.json().catch(() => null)) as {
    sessionId?: unknown;
    locale?: unknown;
    vertical?: unknown;
    messages?: unknown;
  } | null;
  const vertical = resolveDemoVertical(body?.vertical);

  const sessionId = normalizeSessionId(body?.sessionId);
  if (sessionId) {
    const sessionLimit = await rateLimitDistributed(`harmony-demo:session:${sessionId}`, {
      limit: 40,
      windowMs: 60 * 60_000,
    });
    if (!sessionLimit.ok) return tooMany(sessionLimit.resetAt);
  }

  const sanitized = sanitizeHistory(body?.messages);
  if (!sanitized.ok) {
    return NextResponse.json({ ok: false, error: sanitized.error }, { status: 400 });
  }
  const history = sanitized.messages;

  // Session cap: answer from the can, never from the provider. The
  // authoritative counter is server-side (one increment per valid turn,
  // 24 h window) because the sanitized transcript is a truncated window —
  // counting it alone could never reach the cap. The transcript check is
  // kept as a second stop for a single oversized transcript.
  if (sessionId) {
    const cap = await rateLimitDistributed(`harmony-demo:cap:${sessionId}`, {
      limit: MAX_SESSION_USER_MESSAGES,
      windowMs: 24 * 60 * 60_000,
    });
    if (!cap.ok) {
      return NextResponse.json({
        ok: true,
        reply: cannedReply("capped", body?.locale),
        capped: true,
      });
    }
  }
  if (isSessionCapped(history)) {
    return NextResponse.json({
      ok: true,
      reply: cannedReply("capped", body?.locale),
      capped: true,
    });
  }

  if (!isRealProviderConfigured()) {
    return NextResponse.json({
      ok: true,
      reply: cannedReply("unavailable", body?.locale),
      unavailable: true,
    });
  }

  try {
    const provider = getProvider();
    const reply = await provider.generate(
      buildDemoPrompt(history),
      buildDemoSystemPrompt(vertical),
    );
    const clean = (reply ?? "").trim();
    if (!clean) {
      return NextResponse.json({
        ok: true,
        reply: cannedReply("unavailable", body?.locale),
        unavailable: true,
      });
    }
    return NextResponse.json({ ok: true, reply: clean });
  } catch (err) {
    console.error("[harmony-demo/chat] provider failed", err);
    return NextResponse.json({
      ok: true,
      reply: cannedReply("unavailable", body?.locale),
      unavailable: true,
    });
  }
}

export async function GET() {
  return NextResponse.json({ ok: true, service: "harmony-demo-chat" });
}
