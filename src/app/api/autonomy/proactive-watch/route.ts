import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/user";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import {
  assembleProactiveState,
  clearParkedFingerprint,
  runMasonProactiveWatch,
} from "@/lib/harmony/autonomy/mason-proactive-data";

export const runtime = "nodejs";

/**
 * Mason proactive watch API (Round 19, design §3).
 *
 * GET → the proactive state computed from records: the proven-shape
 * registry, every open/parked/resolved issue with its bucket and
 * reason, the daily cap and today's dispatch count. Read-only.
 *
 * POST → run one watch pass now (the same pass the worker runs after
 * every Auditor sweep): file new sightings from the Auditor and the
 * execution ledger, park fingerprints that failed twice, and dispatch
 * FIX NOW-eligible fixes through the governed Mason handler. With
 * `{ "action": "clear", "fingerprint": "…" }` it instead records the
 * Founder's clear of a parked fingerprint (§3.3).
 *
 * Owner-scoped like the rest of the autonomy surface: every read and
 * write is keyed to the authenticated Founder and their primary
 * company, over RLS-protected tables.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const companyId = await resolvePrimaryCompanyId();
  if (!companyId) {
    return NextResponse.json({ error: "no_company_scope" }, { status: 400 });
  }
  const state = await assembleProactiveState({ userId: user.id, companyId });
  return NextResponse.json({ ok: true, state });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const companyId = await resolvePrimaryCompanyId();
  if (!companyId) {
    return NextResponse.json({ error: "no_company_scope" }, { status: 400 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    fingerprint?: string;
  };

  if (body.action === "clear") {
    if (!body.fingerprint) {
      return NextResponse.json({ error: "fingerprint_required" }, { status: 400 });
    }
    const result = await clearParkedFingerprint({
      userId: user.id,
      companyId,
      fingerprint: body.fingerprint,
    });
    return NextResponse.json({ ok: result.cleared, ...result });
  }

  const summary = await runMasonProactiveWatch({ userId: user.id, companyId });
  return NextResponse.json({ ok: true, summary });
}
