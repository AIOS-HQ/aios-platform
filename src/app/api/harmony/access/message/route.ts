import { NextResponse } from "next/server";
import { resolveAccessIdentity } from "@/lib/harmony/access/auth";
import { handleAccessMessage } from "@/lib/harmony/access/service";
import { runOperator } from "@/lib/harmony/operator-actions";
import { sendAgentChat } from "@/lib/workforce/chat";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Portable Harmony — message endpoint.
 *
 * POST { text, agent? }
 * Auth: Supabase cookie session OR Authorization: Bearer <supabase jwt>
 * (see src/lib/harmony/access/types.ts for the full auth model).
 *
 * - Session callers talk to the canonical Harmony brain (runOperator) —
 *   the exact code path the web chat uses — or, with `agent` set, to a
 *   specialist's chat.
 * - Bearer callers execute through the governed work path
 *   (handleAccessMessage): same workforce, same approval gates, real
 *   outcome reported back.
 */
export async function POST(request: Request) {
  const identity = await resolveAccessIdentity(request, "api");
  if (!identity) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    text?: string;
    agent?: string | null;
  } | null;
  const text = typeof body?.text === "string" ? body.text : "";
  if (!text.trim()) {
    return NextResponse.json({ error: "text_required" }, { status: 400 });
  }

  if (identity.mode === "session") {
    const agent = typeof body?.agent === "string" ? body.agent : null;
    if (agent && agent !== "harmony") {
      const companyId = identity.companyId ?? (await resolvePrimaryCompanyId().catch(() => null));
      const sent = await sendAgentChat({
        userId: identity.userId,
        companyId,
        agent,
        message: text,
      });
      return NextResponse.json({
        ok: sent,
        reply: sent ? `Message delivered to ${agent}.` : `Could not reach ${agent}.`,
        intent: "agent_chat",
        agent,
      });
    }
    const result = await runOperator(text);
    return NextResponse.json({ ok: true, ...result });
  }

  const reply = await handleAccessMessage(identity, { text, agent: body?.agent ?? null });
  return NextResponse.json({ ok: reply.outcome !== "blocked", ...reply });
}
