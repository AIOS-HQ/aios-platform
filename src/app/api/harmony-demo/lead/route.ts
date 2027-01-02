import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { rateLimit, clientIp } from "@/lib/security/rate-limit";
import { notifyFounderOfLead, storeLead, validateLeadInput } from "@/lib/harmony/demo/leads";

/**
 * Public trial-lead capture — POST /api/harmony-demo/lead.
 *
 * The landing page's single conversion point ("Quiero mi prueba de 10
 * días"). Validates server-side, stores the lead with the service-role
 * client (harmony_demo_leads is RLS deny-all; there is no public read or
 * direct insert path), and notifies the Founder via an activity_events
 * row in his in-app Activity feed. Fails honestly: if persistence is
 * unavailable the form gets a 503 and shows a retry message — a lead is
 * never silently dropped behind a success response.
 */
export async function POST(request: Request) {
  const rl = rateLimit(`harmony-demo-lead:${clientIp(request)}`, {
    limit: 5,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: "rate_limited" },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))),
        },
      },
    );
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const validation = validateLeadInput(body);
  if (!validation.ok) {
    return NextResponse.json({ ok: false, error: validation.error }, { status: 400 });
  }

  const admin = createAdminClient();
  if (!admin) {
    console.error("[harmony-demo/lead] admin client unavailable (service role not configured)");
    return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
  }

  const locale =
    typeof body?.locale === "string" && (body.locale === "es" || body.locale === "en")
      ? body.locale
      : null;

  const stored = await storeLead(admin, validation.lead, { locale });
  if (!stored) {
    return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
  }

  // Best-effort founder notification (activity feed). Never fails the lead.
  await notifyFounderOfLead(admin, validation.lead, stored.id);

  return NextResponse.json({ ok: true });
}

export async function GET() {
  return NextResponse.json({ ok: true, service: "harmony-demo-lead" });
}
