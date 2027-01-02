-- ============================================================================
-- AIOS — Harmony WhatsApp demo: public trial leads
-- Backs Phase A of the Harmony-on-WhatsApp promotion plan
-- (harmony-whatsapp-promotion-plan-2027-01-01): the public landing page at
-- /whatsapp captures 10-day-trial leads (business name, owner, WhatsApp
-- number, vertical) through POST /api/harmony-demo/lead.
--
-- Rows are WRITTEN only by the service-role client from that route, after
-- server-side validation + rate limiting (see src/lib/harmony/demo/leads.ts),
-- which bypasses RLS — so NO insert/update/delete policies are granted to
-- anon or authenticated users, and there is NO public read. The Founder is
-- notified through activity_events (kind "system", ref_type
-- "harmony_demo_lead"); the full table is readable only with the service
-- role (dashboard/SQL) until a Founder-facing leads view is built.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- harmony_demo_leads — one row per submitted trial lead.
-- whatsapp_number is stored digits-only (country code included when the
-- visitor provided it); vertical is constrained to the form's four options.
-- ---------------------------------------------------------------------------
create table if not exists public.harmony_demo_leads (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  owner_name text,
  whatsapp_number text not null,
  vertical text not null check (vertical in ('real_estate', 'retail', 'services', 'other')),
  source text not null default 'whatsapp-landing',
  locale text,
  created_at timestamptz not null default now()
);
create index if not exists harmony_demo_leads_created_idx
  on public.harmony_demo_leads(created_at desc);

-- ---------------------------------------------------------------------------
-- Row Level Security — deny-all for anon/authenticated; service role only.
-- ---------------------------------------------------------------------------
alter table public.harmony_demo_leads enable row level security;
