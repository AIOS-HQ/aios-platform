import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Supabase client resolution for the Event Mesh workforce handlers.
 *
 * Inside the Next app the handlers run within a request scope and use the
 * cookie-bound anon client (RLS as the signed-in user) — unchanged. The
 * standalone Event Mesh worker (scripts/event-mesh-worker.ts, plain tsx)
 * has no request scope, so `cookies()` from next/headers throws and the
 * cookie client can never be built there. The worker entry marks its
 * process with AIOS_EVENT_MESH_WORKER=true (see markEventMeshWorkerProcess)
 * and the handlers then resolve the service-role admin client instead —
 * the same client the mesh adapters already use. Every handler query is
 * filtered by user_id/company_id, so the admin client stays tenant-scoped
 * on this call path.
 */
export const EVENT_MESH_WORKER_ENV = "AIOS_EVENT_MESH_WORKER";

/** Called once by the standalone worker entry before any handler runs. */
export function markEventMeshWorkerProcess(): void {
  process.env[EVENT_MESH_WORKER_ENV] = "true";
}

export function isEventMeshWorkerProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[EVENT_MESH_WORKER_ENV] === "true";
}

export async function createWorkforceClient(): Promise<SupabaseClient> {
  if (isEventMeshWorkerProcess()) {
    const admin = createAdminClient();
    if (!admin) {
      throw new Error(
        "Event Mesh worker cannot build a Supabase client: SUPABASE_SERVICE_ROLE_KEY is not configured.",
      );
    }
    return admin;
  }
  return createClient();
}
