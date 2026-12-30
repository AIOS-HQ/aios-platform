-- ============================================================================
-- AIOS Core — Harmony Endpoint: enrolled devices + diagnostic jobs
-- Backs the device-facing API in src/app/api/endpoint and the service layer
-- in src/lib/endpoint. Design: harmony-endpoint-design-2026-12-29.md.
--
-- A device is a NEW principal type: it is not a user and holds no session.
-- The owner generates a one-time enrollment code (hash stored by the
-- service layer); the agent exchanges it for a per-device credential.
-- Only the credential's SHA-256 hash is ever stored (credential_hash) —
-- the raw token is returned exactly once, at enrollment.
--
-- Rows are READ by their owner via RLS; all writes go through the
-- service-role / workforce client (which bypasses RLS and is tenant-scoped
-- by explicit user_id/company_id filters in src/lib/endpoint). Devices
-- never touch the database directly: they authenticate per request with
-- device id + token headers against credential_hash, and revocation
-- (status = 'revoked') is checked on every poll and result submission.
--
-- v1 is READ-ONLY diagnostics: endpoint_jobs.operation is constrained by
-- the application-layer catalog (src/lib/endpoint/catalog.ts); there is no
-- command/script field anywhere in this schema, by design.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- endpoint_devices — one row per enrolled computer.
-- ---------------------------------------------------------------------------
create table if not exists public.endpoint_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null,
  name text not null,
  platform text not null check (platform in ('windows', 'macos', 'linux')),
  credential_hash text not null,
  status text not null default 'active' check (status in ('active', 'revoked')),
  enrolled_at timestamptz not null default now(),
  last_seen_at timestamptz
);
create index if not exists endpoint_devices_user_idx on public.endpoint_devices(user_id);
create index if not exists endpoint_devices_company_idx on public.endpoint_devices(company_id);

-- ---------------------------------------------------------------------------
-- endpoint_jobs — one row per catalog operation dispatched to a device.
-- Lifecycle: queued -> claimed -> completed | failed. The agent claims via
-- the poll route and reports via the result route; both transitions are
-- written by the service layer together with their audit records.
-- ---------------------------------------------------------------------------
create table if not exists public.endpoint_jobs (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.endpoint_devices(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null,
  operation text not null,
  params jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'claimed', 'completed', 'failed')),
  result jsonb,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  completed_at timestamptz
);
create index if not exists endpoint_jobs_device_status_idx
  on public.endpoint_jobs(device_id, status);
create index if not exists endpoint_jobs_user_idx on public.endpoint_jobs(user_id);

-- ---------------------------------------------------------------------------
-- Row Level Security — owner may READ; all writes go through the service
-- role / workforce client (same posture as harmony_channel_links).
-- ---------------------------------------------------------------------------
alter table public.endpoint_devices enable row level security;
alter table public.endpoint_jobs enable row level security;

drop policy if exists "owner_select" on public.endpoint_devices;
create policy "owner_select" on public.endpoint_devices
  for select using (auth.uid() = user_id);

drop policy if exists "owner_select" on public.endpoint_jobs;
create policy "owner_select" on public.endpoint_jobs
  for select using (auth.uid() = user_id);
