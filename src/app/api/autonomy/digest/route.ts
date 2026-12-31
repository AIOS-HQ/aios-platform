import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/user";
import { currentUserIsAdmin } from "@/lib/auth/roles";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import { assembleMasonDigest } from "@/lib/harmony/autonomy/mason-digest-data";

export const runtime = "nodejs";

/**
 * Mason daily digest API (Round 20, design §3.4).
 *
 * GET → the digest for the authenticated Founder's company: completed
 * fixes with §1.5 evidence, in-flight runs, what is waiting on the
 * Founder, escalations, the proactive section (empty until Round 19
 * ships its watcher) and the Decision 5 immediate notices — all
 * computed from the execution ledger and approval records, never from
 * Mason's narrative.
 *
 * Owner-scoped like the rest of the autonomy surface: the reads are
 * keyed to the authenticated user and their primary company, and the
 * underlying tables are RLS-protected. Founder-gated (Divergence Round,
 * audit D-8): Mason is founder-only at every other layer, so this route
 * requires the founder/admin role — a merely authenticated account gets
 * a 403, not their company's Mason digest. Read-only — this route never
 * writes, dispatches, or changes any autonomy setting.
 *
 * Query: `hours` — window length in hours, 1–168, default 24.
 */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!(await currentUserIsAdmin())) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const url = new URL(request.url);
  const parsedHours = Number.parseInt(url.searchParams.get("hours") ?? "", 10);
  const windowHours = Number.isFinite(parsedHours)
    ? Math.min(168, Math.max(1, parsedHours))
    : undefined;

  const companyId = await resolvePrimaryCompanyId();
  const digest = await assembleMasonDigest({ userId: user.id, companyId, windowHours });
  return NextResponse.json({ ok: true, digest });
}
