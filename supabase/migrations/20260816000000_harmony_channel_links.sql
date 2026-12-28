-- ============================================================================
-- AIOS Core — Portable Harmony: external channel identity links
-- Backs the first-party channel adapters in src/lib/harmony/access
-- (WhatsApp, Telegram, SMS, email): an inbound message arrives carrying
-- only the sender's channel-side identity (phone number, Telegram user
-- id, email address), and src/lib/harmony/access/linking.ts resolves it
-- to an AIOS user through this table.
--
-- Rows are READ by their owner via RLS; they are WRITTEN only by the
-- service-role client (an admin/linking flow), which bypasses RLS (so
-- no insert/update/delete policies are granted to users). Resolution
-- never fabricates an identity: no row -> the channel authenticates
-- nobody and Harmony is never touched on behalf of an unknown sender.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- harmony_channel_links — one row per linked external identity.
-- external_id is stored in the channel's canonical form (see
-- normalizeExternalId in linking.ts): digits-only for whatsapp/sms,
-- the numeric user id for telegram, the bare lowercased address for
-- email. The (channel, external_id) unique constraint makes a channel
-- identity resolve to at most one AIOS user.
-- ---------------------------------------------------------------------------
create table if not exists public.harmony_channel_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  channel text not null,
  external_id text not null,
  created_at timestamptz not null default now(),
  unique (channel, external_id)
);
create index if not exists harmony_channel_links_user_idx on public.harmony_channel_links(user_id);

-- ---------------------------------------------------------------------------
-- Row Level Security — owner may READ; all writes go through the service role.
-- ---------------------------------------------------------------------------
alter table public.harmony_channel_links enable row level security;

drop policy if exists "owner_select" on public.harmony_channel_links;
create policy "owner_select" on public.harmony_channel_links
  for select using (auth.uid() = user_id);
