-- Purge frozen July-era Mason runtime-status rows from agent chat.
--
-- Context (audit remediation item 4, Founder-approved 2027-01-01): Mason's
-- agent page renders persisted chat rows alongside the LIVE certification
-- card. A retired health probe once wrote one-line status verdicts into
-- chat in the format:
--   "Mason runtime: blocked. GitHub=false, Vercel=true, Supabase=false,
--    HyperAgent=false. GitHub integration disconnected."
-- That probe no longer exists: the current probe (masonRuntimeHealth)
-- has no Supabase/HyperAgent fields and writes outcomes to the
-- mason_execution_events ledger, not chat. Nothing ever expired the old
-- rows, so the page permanently contradicted the card ("Ready" beside
-- "runtime: blocked … GitHub integration disconnected").
--
-- Match rule (deliberately narrow): agent = 'mason', role = 'assistant',
-- and the content carries BOTH retired-format markers ('Supabase=' and
-- 'HyperAgent='). No current code emits either marker, and genuine
-- conversation does not contain them, so this delete cannot touch real
-- exchanges — including current-format runtime results recorded after a
-- founder chat request, which stay. The count is raised as a notice
-- before deleting so the applied-migration log enumerates the purge.
--
-- The agent page additionally hides any row matching the same predicate
-- at render time (isRetiredRuntimeStatusMessage), so the fix is visible
-- even in an environment where this migration has not been applied yet.

do $$
declare
  stale_count integer;
begin
  select count(*) into stale_count
    from public.agent_chat_messages
   where agent = 'mason'
     and role = 'assistant'
     and content like '%Supabase=%'
     and content like '%HyperAgent=%';

  raise notice 'purge_stale_mason_chat_status: deleting % retired-format status rows', stale_count;

  delete from public.agent_chat_messages
   where agent = 'mason'
     and role = 'assistant'
     and content like '%Supabase=%'
     and content like '%HyperAgent=%';
end $$;
