-- ============================================================================
-- AIOS — Round 19: Mason proactive daily cap (design §3.3).
--
-- The proactive loop's daily dispatch cap is a Founder-adjustable
-- autonomy setting: "a daily cap on proactive runs (design parameter,
-- default 5, adjustable in the autonomy settings)". This adds the one
-- column the setting needs on agent_autonomy_global — the same table
-- every other global autonomy control lives on — with the design
-- default as the column default, so existing rows are capped at 5 the
-- moment the column lands.
--
-- AUTHORED ONLY — NOT APPLIED by the Round 19 build. Production
-- migrations are curated and applied through the Founder's process;
-- until this runs, the proactive reader (getMasonProactiveDailyCap)
-- finds no column, the read errors, and the design default (5)
-- applies — the platform's standard graceful degradation for an
-- absent migration. The autonomy settings form persists the value
-- through a best-effort upsert that is swallowed pre-migration for
-- the same reason.
--
-- Idempotent.
-- ============================================================================

alter table public.agent_autonomy_global
  add column if not exists proactive_daily_cap integer not null default 5;

comment on column public.agent_autonomy_global.proactive_daily_cap is
  'Round 19 (design §3.3): maximum proactive Mason fixes dispatched per day by the proactive watcher. Default 5; 0 disables proactive dispatch. Only proven fix shapes on non-protected paths are ever dispatched.';
