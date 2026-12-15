-- ============================================================================
-- AIOS Core — Legal: Terms/Privacy acceptance records
-- Backs the signup Terms+Privacy checkbox: every account creation records
-- which version of the legal documents the user accepted, and when.
--
-- Rows are READ by their owner via RLS; they are WRITTEN only by the
-- service-role client from the signup flow (see src/lib/legal/store.ts),
-- which bypasses RLS (so no insert/update/delete policies are granted to
-- users). Service-role writes are required because a user who still has to
-- confirm their email has no session at signup time.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- legal_acceptances — one row per user per accepted document version.
-- The (user_id, document_version) unique constraint makes recording
-- idempotent: re-recording the same acceptance is an upsert, not a dupe.
-- ---------------------------------------------------------------------------
create table if not exists public.legal_acceptances (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_version text not null,
  accepted_at timestamptz not null default now(),
  unique (user_id, document_version)
);
create index if not exists legal_acceptances_user_idx on public.legal_acceptances(user_id);

-- ---------------------------------------------------------------------------
-- Row Level Security — owner may READ; all writes go through the service role.
-- ---------------------------------------------------------------------------
alter table public.legal_acceptances enable row level security;

drop policy if exists "owner_select" on public.legal_acceptances;
create policy "owner_select" on public.legal_acceptances
  for select using (auth.uid() = user_id);
