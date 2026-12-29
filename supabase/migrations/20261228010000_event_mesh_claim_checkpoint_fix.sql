-- ============================================================================
-- AIOS Event Mesh — Round 9: production-true fix for
-- public.claim_event_mesh_deliveries (SQLSTATE 42702 at the checkpoint
-- upsert, found live 2026-12-28 during the worker go-live).
--
-- Production truth established 2026-12-28 by direct execution and
-- information_schema (the production migration line had diverged from this
-- repo's 20260713000000_event_mesh.sql):
--   * deliveries/outbox/attempts/checkpoints columns match the repo schema
--     (deliveries: locked_by, available_at, max_attempts; outbox PK is
--     event_id; attempts has the repo shape).
--   * The stored function's RETURN QUERY was already ambiguity-free, but its
--     closing checkpoint upsert used
--       insert ... on conflict (consumer_name) do update ...
--     In PL/pgSQL the bare `consumer_name` in the ON CONFLICT arbiter
--     collides with the RETURNS TABLE output variable of the same name, so
--     EVERY claim that reached the upsert died with 42702
--     ("column reference \"consumer_name\" is ambiguous", line 40) — no
--     checkpoint was ever written and event_mesh_health() reported
--     workerCount 0 while the worker crash-looped on the error.
--
-- This migration is the Round 7 fix (qualified attempts CTE) PLUS the
-- checkpoint upsert rewritten as update-first / insert-on-miss, which
-- contains no ON CONFLICT clause and therefore no ambiguous reference.
-- The insert supplies safe_metadata/created_at/updated_at explicitly
-- (all NOT NULL in production). Semantics are otherwise unchanged from
-- 20260713000000_event_mesh.sql. CREATE OR REPLACE preserves grants.
-- ============================================================================

create or replace function public.claim_event_mesh_deliveries(
  p_consumer text,
  p_worker text,
  p_event_types text[],
  p_limit int default 10,
  p_lease_seconds int default 60
)
returns table(delivery_id uuid, consumer_name text, attempt int, lease_expires_at timestamptz, event jsonb)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with claimable as (
    select d.id
    from public.event_mesh_deliveries d
    join public.event_mesh_outbox o on o.event_id = d.event_id
    where d.consumer_name = p_consumer
      and o.event_type = any(p_event_types)
      and d.status in ('pending', 'retry', 'leased')
      and d.available_at <= now()
      and (d.lease_expires_at is null or d.lease_expires_at < now())
      and d.attempt < d.max_attempts
    order by
      case o.priority when 'critical' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,
      d.available_at asc
    limit greatest(p_limit, 1)
    for update skip locked
  ),
  updated as (
    update public.event_mesh_deliveries d
    set status = 'leased',
        locked_by = p_worker,
        attempt = d.attempt + 1,
        lease_expires_at = now() + make_interval(secs => p_lease_seconds)
    from claimable c
    where d.id = c.id
    returning d.*
  ),
  attempts as (
    insert into public.event_mesh_delivery_attempts as att (delivery_id, event_id, consumer_name, worker_id, attempt, status)
    select u.id, u.event_id, u.consumer_name, p_worker, u.attempt, 'claimed'
    from updated u
    returning att.delivery_id
  )
  select u.id, u.consumer_name, u.attempt, u.lease_expires_at, o.envelope
  from updated u
  join public.event_mesh_outbox o on o.event_id = u.event_id;

  update public.event_mesh_consumer_checkpoints c
  set worker_id = p_worker, heartbeat_at = now(), updated_at = now()
  where c.consumer_name = p_consumer;
  if not found then
    begin
      insert into public.event_mesh_consumer_checkpoints(consumer_name, worker_id, heartbeat_at, safe_metadata, created_at, updated_at)
      values (p_consumer, p_worker, now(), '{}'::jsonb, now(), now());
    exception when unique_violation then
      update public.event_mesh_consumer_checkpoints c
      set worker_id = p_worker, heartbeat_at = now(), updated_at = now()
      where c.consumer_name = p_consumer;
    end;
  end if;
end;
$$;
