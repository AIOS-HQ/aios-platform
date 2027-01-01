-- Purge the SECOND retired Mason runtime-status format from agent chat.
--
-- Context (audit remediation item 4 follow-up, Founder-approved
-- 2027-01-01): migration 20270101000000 purged the July-era variant
-- ("…Supabase=false, HyperAgent=false…"), and live verification after
-- that promotion showed Mason's agent page still carrying rows in an
-- older probe's format, e.g.:
--   "Mason runtime: blocked. Mason runtime blocked. GitHub=false,
--    Vercel=true, Harmony=true."
-- That probe's summary template is evidenced in git history:
--   `Mason runtime blocked. GitHub=${health.github},
--    Vercel=${health.vercel}, Harmony=${health.harmony}.`
-- — every field a bare boolean. The chat layer framed it as
-- "Mason runtime: <status>.\n<summary>", which is how the stored rows
-- read today.
--
-- Match rule (deliberately narrow, mirroring the render-time predicate
-- isRetiredRuntimeStatusMessage): agent = 'mason', role = 'assistant',
-- and ALL of:
--   * the content opens with the "Mason runtime" status framing
--     (leading whitespace tolerated);
--   * it carries at least three boolean field assignments from the
--     retired field set (GitHub/Vercel/Supabase/HyperAgent/Harmony);
--   * it does NOT carry the current format's evidence-tier marker —
--     the current summary is "Vercel=<status> (<evidence tier>)", so
--     its Vercel value is never a bare boolean and the row holds at
--     most two boolean fields; the explicit exclusion keeps current-
--     format rows untouchable even if their shape drifts;
--   * it is not a variant-1 row (Supabase= + HyperAgent=) — those were
--     enumerated and deleted by 20270101000000; keeping the two purges
--     disjoint keeps this count meaningful.
-- Genuine conversation cannot match: prose does not open with the
-- status framing and run three boolean field assignments. The count is
-- raised as a notice before deleting so the applied-migration log
-- enumerates the purge.
--
-- The agent page additionally hides any row matching the same
-- predicate at render time, so the fix is visible even in an
-- environment where this migration has not been applied yet.

do $$
declare
  stale_count integer;
begin
  select count(*) into stale_count
    from public.agent_chat_messages
   where agent = 'mason'
     and role = 'assistant'
     and content ~ '^\s*Mason runtime'
     and (select count(*)
            from regexp_matches(content, '\m(GitHub|Vercel|Supabase|HyperAgent|Harmony)=(true|false)\M', 'g')) >= 3
     and content !~ 'Vercel=[A-Za-z_]+ \('
     and not (content like '%Supabase=%' and content like '%HyperAgent=%');

  raise notice 'purge_stale_mason_chat_status_v2: deleting % retired-format status rows', stale_count;

  delete from public.agent_chat_messages
   where agent = 'mason'
     and role = 'assistant'
     and content ~ '^\s*Mason runtime'
     and (select count(*)
            from regexp_matches(content, '\m(GitHub|Vercel|Supabase|HyperAgent|Harmony)=(true|false)\M', 'g')) >= 3
     and content !~ 'Vercel=[A-Za-z_]+ \('
     and not (content like '%Supabase=%' and content like '%HyperAgent=%');
end $$;
