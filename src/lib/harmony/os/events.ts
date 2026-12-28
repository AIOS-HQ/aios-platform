import "server-only";

import { createWorkforceClient } from "@/lib/event-mesh/workforce-client";
import { recordOpsEvent } from "@/lib/observability/ops";
import type { ActivityActor, ActivityKind } from "@/types/database";

/**
 * Append an event to the unified activity feed. Best-effort for the originating
 * action (the feed is observability, not source of truth), but NOT silent: a
 * dropped audit write is itself recorded to the ops_events channel so the gap is
 * visible in the Command Center. Owner-scoped via RLS.
 *
 * The client resolves through the Event Mesh workforce resolver: inside the
 * Next app that is exactly the cookie-bound request client (unchanged), and
 * in the standalone Event Mesh worker — where emitActivity runs on the
 * shadow-delivery path and `cookies()` throws outside a request scope — it
 * is the service-role admin client. Client construction itself is inside
 * the failure path below: a build failure must degrade to the ops channel,
 * never throw into callers (in the worker, a throw here nacked an
 * already-acked delivery and dead-lettered the message).
 */
export async function emitActivity(input: {
  userId: string;
  kind: ActivityKind;
  summary: string;
  companyId?: string | null;
  departmentId?: string | null;
  actorType?: ActivityActor;
  actorId?: string | null;
  refType?: string | null;
  refId?: string | null;
}): Promise<void> {
  let error: { message: string } | null = null;
  try {
    const supabase = await createWorkforceClient();
    const result = await supabase.from("activity_events").insert({
      user_id: input.userId,
      company_id: input.companyId ?? null,
      department_id: input.departmentId ?? null,
      actor_type: input.actorType ?? "founder",
      actor_id: input.actorId ?? null,
      kind: input.kind,
      summary: input.summary,
      ref_type: input.refType ?? null,
      ref_id: input.refId ?? null,
    });
    error = result.error;
  } catch (e) {
    error = { message: e instanceof Error ? e.message : String(e) };
  }
  if (error) {
    console.error("[os/events] emitActivity", error);
    // Non-silent: surface the dropped audit write on the operational channel.
    await recordOpsEvent({
      userId: input.userId,
      companyId: input.companyId ?? null,
      level: "error",
      source: "activity",
      message: `Activity write failed: ${input.summary}`,
      context: {
        kind: input.kind,
        refType: input.refType ?? null,
        error: error.message,
      },
    });
  }
}
