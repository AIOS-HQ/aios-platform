-- ============================================================================
-- AIOS Core — Harmony Endpoint remediation lane: standing pre-approval
-- policies + rejected-fix memory.
-- Backs the Phase B service layer in src/lib/endpoint (remediation.ts,
-- dispatch.ts). Plan: mason-endpoint-repair-plan-2026-12-29.md §2/§4.
--
-- endpoint_preapproval_policies — a human's approval, written and signed
-- in advance (repair plan §4.4): a NAMED list of operations, scoped to
-- ONE tenant (user_id + company_id). A policy can only ever cover
-- devices owned by that same tenant, and the release rule in
-- src/lib/endpoint/remediation.ts additionally enforces a code-level
-- ceiling of operations a standing policy may release at all (the
-- Founder's standing policy: disk.cleanup.safe + network.dns.repair,
-- Founder Decision #2). Revocation is a status flip; expiry is a
-- timestamp the service layer checks on every dispatch.
--
-- endpoint_fix_rejections — rejected fixes, remembered (repair plan
-- §2.2 step 4 / §6.4): when a human rejects a remediation approval, the
-- rejection is recorded here so the same fix is not re-proposed blindly
-- on the same device — a later proposal for the same device + operation
-- surfaces this record in its approval payload.
--
-- Same posture as the other endpoint tables: rows are READ by their
-- owner via RLS; all writes go through the service-role / workforce
-- client, tenant-scoped by explicit user_id/company_id filters in
-- src/lib/endpoint.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- endpoint_preapproval_policies — standing, written, revocable approval.
-- ---------------------------------------------------------------------------
create table if not exists public.endpoint_preapproval_policies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null,
  operations text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'revoked')),
  granted_by text not null,
  granted_at timestamptz not null default now(),
  expires_at timestamptz
);
create index if not exists endpoint_preapproval_policies_tenant_idx
  on public.endpoint_preapproval_policies(user_id, company_id, status);

-- ---------------------------------------------------------------------------
-- endpoint_fix_rejections — one row per rejected remediation approval.
-- ---------------------------------------------------------------------------
create table if not exists public.endpoint_fix_rejections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null,
  device_id uuid not null references public.endpoint_devices(id) on delete cascade,
  operation text not null,
  params jsonb not null default '{}'::jsonb,
  approval_id text not null,
  reason text not null,
  rejected_at timestamptz not null default now()
);
create index if not exists endpoint_fix_rejections_lookup_idx
  on public.endpoint_fix_rejections(user_id, company_id, device_id, operation);

-- ---------------------------------------------------------------------------
-- Row Level Security — owner may READ; all writes go through the service
-- role / workforce client (same posture as the other endpoint tables).
-- ---------------------------------------------------------------------------
alter table public.endpoint_preapproval_policies enable row level security;
alter table public.endpoint_fix_rejections enable row level security;

drop policy if exists "owner_select" on public.endpoint_preapproval_policies;
create policy "owner_select" on public.endpoint_preapproval_policies
  for select using (auth.uid() = user_id);

drop policy if exists "owner_select" on public.endpoint_fix_rejections;
create policy "owner_select" on public.endpoint_fix_rejections
  for select using (auth.uid() = user_id);
