-- AIOS Core — persistent company branding paths.
-- Companion to 20260713010000_profile_photo_path.
--
-- The Branding & Profile page offers company logo/banner uploads into the
-- owner-scoped `aios-uploads` bucket, but nothing recorded where those
-- objects live: completeUpload persisted only the profile photo, and the
-- page never read a path back for the company slots, so both rendered empty
-- on every load no matter how many times the founder uploaded.
--
-- Store the storage paths on the founder's profile row — the same record
-- that carries profile_photo_path, and the same owner scoping the page and
-- the bucket already use (the branding page has no per-company selector;
-- its uploads live under `${userId}/company-logo|company-banner/...`).
-- The app stores only the path and mints short-lived signed URLs on read.

alter table public.profiles
  add column if not exists company_logo_path text,
  add column if not exists company_banner_path text;

comment on column public.profiles.company_logo_path is
  'Owner-scoped path in the private aios-uploads bucket for the current company logo.';
comment on column public.profiles.company_banner_path is
  'Owner-scoped path in the private aios-uploads bucket for the current company banner.';
