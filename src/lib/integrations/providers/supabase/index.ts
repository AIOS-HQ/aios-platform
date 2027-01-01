import "server-only";

import {
  runSupabaseDiagnostics,
  type DiagnosticItem,
} from "@/lib/integrations/clients/supabase-diagnostics";
import { registerCapabilityHandler } from "@/lib/integrations/runtime/runtime";

let registered = false;

/**
 * Register the Supabase read-only diagnostic capabilities (audit
 * remediation item 1, 2027-01-01). The diagnostic logic already exists
 * and runs today via the Diagnostics page and the Auditor
 * (clients/supabase-diagnostics.ts) — it was simply never wired into the
 * capability runtime, so the Integration Center reported "Healthy, 0/6"
 * for a connector whose checks work. Each handler runs the diagnostics
 * bundle and returns that capability's item. The handlers self-fetch the
 * stored connection secret (the runtime passes no token for api_key
 * connectors), exactly as the existing consumers do.
 *
 * Registry note: `destroy_database` and `monitor_database_health` were
 * removed from the catalog in the same change — the first must never
 * exist behind the user's own Management token, and the second has no
 * implementation (the runtime is on-demand only; nothing schedules or
 * repeats checks, and the Auditor already runs this bundle on its own
 * cadence).
 */
export function registerSupabaseCapabilities(): void {
  if (registered) return;
  registered = true;

  for (const capabilityId of [
    "db_health_check",
    "migration_verification",
    "public_table_inspection",
    "rls_diagnostics",
  ] as const) {
    registerCapabilityHandler<Record<string, unknown>, DiagnosticItem | { id: string; ok: false; detail: string }>(
      "supabase",
      capabilityId,
      async ({ userId }) => {
        const result = await runSupabaseDiagnostics(userId);
        const item = result.items.find((it) => it.id === capabilityId);
        return (
          item ?? {
            id: capabilityId,
            ok: false as const,
            detail: result.connected ? "unavailable" : "not_connected",
          }
        );
      },
    );
  }
}
