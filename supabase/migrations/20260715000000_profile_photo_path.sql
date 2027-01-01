-- Add profiles.profile_photo_path.
--
-- The branding upload path (settings/branding/upload-action.ts) has always
-- mapped the profile-photo category to this column, and the branding page
-- reads it back to mint the preview URL — but no migration ever created it.
-- Every branding upload therefore failed in completeUpload's upsert/read-back
-- (Postgres 42703), a failure the pre-#566 UI masked as a fake success.
-- The column was confirmed missing from production on 2027-01-01
-- (information_schema: profiles held only the two company_* path columns
-- added by 20260714000000) and was added live the same day under the
-- Founder-approved branding fix; this migration records it in schema
-- history so future environments match production.

alter table public.profiles
  add column if not exists profile_photo_path text;

notify pgrst, 'reload schema';
