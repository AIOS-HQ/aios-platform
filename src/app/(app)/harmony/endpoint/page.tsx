import type { Metadata } from "next";
import { PageHeader } from "@/components/shared/page-header";
import { requireUser } from "@/lib/auth/user";
import { getOwnerDashboard } from "@/lib/endpoint/owner";
import { SupabaseEndpointStore } from "@/lib/endpoint/store-supabase";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import { EndpointConsole } from "./endpoint-console";

export const metadata: Metadata = {
  title: "Endpoint",
};

export const dynamic = "force-dynamic";

/**
 * Harmony Endpoint — owner dashboard (Phase A).
 *
 * Generate an enrollment code, see your enrolled devices, revoke one,
 * and read the results history. Read-only diagnostics only: the agent
 * on each computer can report health from a fixed menu of checks — it
 * cannot change anything on the machine, and there is no way to send
 * it a command. Server-rendered from the endpoint service layer,
 * scoped to the signed-in owner's tenant.
 */
export default async function EndpointPage() {
  const user = await requireUser();
  const companyId = await resolvePrimaryCompanyId();
  const dashboard = companyId
    ? await getOwnerDashboard(new SupabaseEndpointStore(), {
        userId: user.id,
        companyId,
      })
    : { devices: [], jobs: [] };

  return (
    <div>
      <PageHeader
        title="Harmony Endpoint"
        description="Computer health monitoring for your own machines: enroll a computer, let Harmony check its health from a fixed menu of read-only diagnostics, and revoke access instantly whenever you want."
      />
      <EndpointConsole
        hasCompany={Boolean(companyId)}
        devices={dashboard.devices}
        jobs={dashboard.jobs}
      />
    </div>
  );
}
