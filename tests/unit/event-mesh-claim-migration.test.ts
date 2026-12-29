import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ORIGINAL_PATH = "supabase/migrations/20260713000000_event_mesh.sql";
const FIX_PATH = "supabase/migrations/20261228000000_event_mesh_claim_ambiguity_fix.sql";

const original = readFileSync(ORIGINAL_PATH, "utf8");
const fix = readFileSync(FIX_PATH, "utf8");

function claimFunction(sql: string): string {
  const match = sql.match(
    /create or replace function public\.claim_event_mesh_deliveries\([\s\S]*?\n\$\$;\n/,
  );
  if (!match) throw new Error("claim_event_mesh_deliveries definition not found");
  return match[0];
}

// Regression guard for the production failure:
//   [event-mesh/postgres] claim column reference "consumer_name" is ambiguous
// claim_event_mesh_deliveries is RETURNS TABLE(delivery_id, consumer_name,
// attempt, lease_expires_at, event). In PL/pgSQL those output columns are
// variables in scope, so bare `consumer_name` / `attempt` / `delivery_id`
// references against the `updated` CTE or the attempts target table raise
// SQLSTATE 42702 and abort the function before its checkpoint upsert.
describe("event mesh claim ambiguity fix migration", () => {
  it("ships as a later migration than the applied event mesh foundation", () => {
    expect("20260713000000_event_mesh.sql" < "20261228000000_event_mesh_claim_ambiguity_fix.sql").toBe(true);
    expect(original).toContain("create or replace function public.claim_event_mesh_deliveries");
  });

  it("replaces the function without changing its RPC contract", () => {
    const fn = claimFunction(fix);
    expect(fn).toContain(
      "returns table(delivery_id uuid, consumer_name text, attempt int, lease_expires_at timestamptz, event jsonb)",
    );
    expect(fn).toContain("language plpgsql");
    expect(fn).toContain("security definer");
  });

  it("qualifies the attempts CTE references that collided with the OUT variables", () => {
    const fn = claimFunction(fix);
    expect(fn).toContain(
      "insert into public.event_mesh_delivery_attempts as att (delivery_id, event_id, consumer_name, worker_id, attempt, status)",
    );
    expect(fn).toContain("select u.id, u.event_id, u.consumer_name, p_worker, u.attempt, 'claimed'");
    expect(fn).toContain("from updated u");
    expect(fn).toContain("returning att.delivery_id");
  });

  it("contains no bare consumer_name / attempt / delivery_id references in the attempts CTE", () => {
    const fn = claimFunction(fix);
    expect(fn).not.toContain("select id, event_id, consumer_name, p_worker, attempt, 'claimed'");
    expect(fn).not.toMatch(/returning\s+delivery_id/);
    expect(fn).not.toMatch(/from\s+updated\s*\n/);
  });

  it("keeps the checkpoint upsert that the ambiguity error was starving", () => {
    const fn = claimFunction(fix);
    expect(fn).toContain(
      "insert into public.event_mesh_consumer_checkpoints(consumer_name, worker_id, heartbeat_at)",
    );
    expect(fn).toContain("on conflict (consumer_name) do update");
  });

  it("documents the historical bug in the original migration for contrast", () => {
    const fn = claimFunction(original);
    expect(fn).toContain("select id, event_id, consumer_name, p_worker, attempt, 'claimed'");
  });
});
