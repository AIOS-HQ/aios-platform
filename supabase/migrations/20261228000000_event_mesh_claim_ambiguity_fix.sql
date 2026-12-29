-- ============================================================================
-- AIOS Event Mesh — fix 42702 in public.claim_event_mesh_deliveries.
--
-- The function is RETURNS TABLE(delivery_id, consumer_name, attempt,
-- lease_expires_at, event). In PL/pgSQL those output columns are variables
-- in scope for every statement in the body, so the bare references
-- `consumer_name` and `attempt` in the attempts CTE's SELECT list — and
-- `delivery_id` in its RETURNING clause — matched both a column and a
-- variable and raised:
--   ERROR: column reference "consumer_name" is ambiguous (SQLSTATE 42702)
-- on every claim. The function aborted before its checkpoint upsert, so no
-- event_mesh_consumer_checkpoints row was ever written and
-- event_mesh_health() reported workerCount 0.
--
-- Fix: qualify the CTE references with the `updated` range alias (u.) and
-- qualify the attempts INSERT ... RETURNING with the target alias (att.).
-- No signature, semantics, or other statement changes. CREATE OR REPLACE
-- preserves the existing EXECUTE grants from 20260713000000_event_mesh.sql.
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

  insert into public.event_mesh_consumer_checkpoints(consumer_name, worker_id, heartbeat_at)
  values (p_consumer, p_worker, now())
  on conflict (consumer_name) do update
    set worker_id = excluded.worker_id, heartbeat_at = excluded.heartbeat_at;
end;
$$;
