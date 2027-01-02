import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Trial-lead capture for the public Harmony WhatsApp landing page.
 *
 * Flow: the route validates with {@link validateLeadInput} (pure, tested),
 * inserts with the service-role client (the table is RLS deny-all — see
 * migration 20270101020000_harmony_demo_leads), then notifies the Founder
 * with an `activity_events` row (kind "system", ref_type
 * "harmony_demo_lead") so the lead appears in the in-app Activity feed —
 * the same founder-facing surface the endpoint audit trail uses.
 * Notification is best-effort: a stored lead is never lost because the
 * activity write failed; the failure is logged, not silent.
 */

export const LEAD_VERTICALS = ["real_estate", "retail", "services", "other"] as const;
export type LeadVertical = (typeof LEAD_VERTICALS)[number];

export interface DemoLead {
  businessName: string;
  ownerName: string | null;
  /** Digits only, country code included when provided. */
  whatsappNumber: string;
  vertical: LeadVertical;
}

export type LeadValidation =
  | { ok: true; lead: DemoLead }
  | { ok: false; error: "invalid_business" | "invalid_phone" | "invalid_vertical" | "invalid_owner" };

const MAX_FIELD = 120;

function cleanString(v: unknown): string {
  return typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
}

/**
 * Normalize a WhatsApp number to digits only. Accepts the shapes a Dominican
 * owner actually types: "849-572-9189", "+1 (809) 555-1234", "18095551234".
 * Requires 10–15 digits (national significant number through full E.164).
 */
export function normalizeWhatsappNumber(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = input.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

export function validateLeadInput(body: unknown): LeadValidation {
  const b = (body ?? {}) as Record<string, unknown>;

  const businessName = cleanString(b.businessName);
  if (businessName.length < 2 || businessName.length > MAX_FIELD) {
    return { ok: false, error: "invalid_business" };
  }

  const ownerRaw = cleanString(b.ownerName);
  if (ownerRaw.length > MAX_FIELD) return { ok: false, error: "invalid_owner" };
  const ownerName = ownerRaw || null;

  const whatsappNumber = normalizeWhatsappNumber(b.whatsappNumber);
  if (!whatsappNumber) return { ok: false, error: "invalid_phone" };

  const vertical = typeof b.vertical === "string" ? b.vertical : "";
  if (!(LEAD_VERTICALS as readonly string[]).includes(vertical)) {
    return { ok: false, error: "invalid_vertical" };
  }

  return {
    ok: true,
    lead: { businessName, ownerName, whatsappNumber, vertical: vertical as LeadVertical },
  };
}

/** Insert the lead (service-role client; RLS is deny-all by design). */
export async function storeLead(
  admin: SupabaseClient,
  lead: DemoLead,
  meta: { locale?: string | null; source?: string },
): Promise<{ id: string } | null> {
  const { data, error } = await admin
    .from("harmony_demo_leads")
    .insert({
      business_name: lead.businessName,
      owner_name: lead.ownerName,
      whatsapp_number: lead.whatsappNumber,
      vertical: lead.vertical,
      source: meta.source ?? "whatsapp-landing",
      locale: meta.locale ?? null,
    })
    .select("id")
    .single();
  if (error) {
    console.error("[harmony-demo/lead] insert failed", error);
    return null;
  }
  return { id: String(data.id) };
}

const VERTICAL_LABEL: Record<LeadVertical, string> = {
  real_estate: "Real estate",
  retail: "Retail",
  services: "Services",
  other: "Other",
};

/**
 * Resolve the Founder's user id from the codebase's own definition of
 * founder: the first email in AIOS_ADMIN_EMAILS, matched against profiles
 * (falling back to the auth user list). Returns null when unresolvable —
 * the caller still keeps the stored lead.
 */
async function resolveFounderUserId(admin: SupabaseClient): Promise<string | null> {
  const email = (process.env.AIOS_ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)[0];
  if (!email) return null;

  const { data: profile } = await admin
    .from("profiles")
    .select("id")
    .eq("email", email)
    .maybeSingle();
  if (profile?.id) return String(profile.id);

  const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
  const match = list?.users?.find((u) => u.email?.toLowerCase() === email);
  return match?.id ?? null;
}

/**
 * Founder notification: an activity_events row in the Founder's own feed
 * (the in-app Activity surface). Best-effort by design — see module header.
 */
export async function notifyFounderOfLead(
  admin: SupabaseClient,
  lead: DemoLead,
  leadId: string,
): Promise<boolean> {
  try {
    const founderId = await resolveFounderUserId(admin);
    if (!founderId) {
      console.error("[harmony-demo/lead] founder unresolved; lead stored without activity notification", { leadId });
      return false;
    }
    const summary =
      `New Harmony WhatsApp trial lead: ${lead.businessName} (${VERTICAL_LABEL[lead.vertical]})` +
      (lead.ownerName ? ` — ${lead.ownerName}` : "") +
      ` — WhatsApp +${lead.whatsappNumber}`;
    const { error } = await admin.from("activity_events").insert({
      user_id: founderId,
      company_id: null,
      department_id: null,
      actor_type: "system",
      actor_id: null,
      kind: "system",
      summary,
      ref_type: "harmony_demo_lead",
      ref_id: leadId,
    });
    if (error) {
      console.error("[harmony-demo/lead] activity write failed", error);
      return false;
    }
    return true;
  } catch (e) {
    console.error("[harmony-demo/lead] notify failed", e);
    return false;
  }
}
