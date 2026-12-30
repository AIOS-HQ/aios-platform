-- ============================================================================
-- AIOS Core — Harmony Endpoint: one-time enrollment codes (Phase A follow-up)
-- Follow-up to 20261229000000_harmony_endpoint.sql, which created
-- endpoint_devices + endpoint_jobs. The Supabase store
-- (src/lib/endpoint/store-supabase.ts) reads and writes enrollment codes
-- against this table; without it the enroll route cannot run against a
-- real database. Design: harmony-endpoint-design-2026-12-29.md §3/§7.
--
-- Only the code's SHA-256 hash is stored (code_hash) — the raw code is
-- shown to the owner exactly once, at issue time, by the service layer
-- (src/lib/endpoint/device-registry.ts). A code enrolls exactly one
-- device: the exchange consumes it (used_at) in the same flow, and the
-- store's consume is conditional on used_at still being null, so two
-- racing exchanges cannot both succeed. Codes carry the owner's
-- user_id + company_id; the enrolled device copies its tenant scope
-- from the code — never from anything the device asserts.
--
-- AUTHORED ONLY — not applied by the Phase A build. Production applies
-- migrations through the curated production process, never in bulk.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- endpoint_enrollment_codes — one row per issued one-time code.
-- ---------------------------------------------------------------------------
create table if not exists public.endpoint_enrollment_codes (
  code_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists endpoint_enrollment_codes_user_idx
  on public.endpoint_enrollment_codes(user_id);

-- ---------------------------------------------------------------------------
-- Row Level Security — owner may READ their own codes; all writes go
-- through the service role / workforce client (same posture as
-- endpoint_devices / endpoint_jobs).
-- ---------------------------------------------------------------------------
alter table public.endpoint_enrollment_codes enable row level security;

drop policy if exists "owner_select" on public.endpoint_enrollment_codes;
create policy "owner_select" on public.endpoint_enrollment_codes
  for select using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Service-role data grants for this table. Production proved (Round 10,
-- 20261228020000_service_role_grants.sql) that tables created outside
-- the dashboard path can lack the standard service_role DML grants; the
-- endpoint service layer runs through the workforce (service-role)
-- client, so grant explicitly instead of relying on default privileges.
-- ---------------------------------------------------------------------------
grant select, insert, update, delete on public.endpoint_enrollment_codes to service_role;
