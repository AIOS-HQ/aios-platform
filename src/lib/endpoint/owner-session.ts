import "server-only";

/**
 * Harmony Endpoint — owner-route session resolution.
 *
 * Owner API routes authenticate with the normal AIOS session (the
 * device routes use per-device credentials instead — the two surfaces
 * never share an auth path). Returns the caller's tenant scope, or the
 * HTTP failure the route should answer with: 401 when there is no
 * signed-in user, 409 when the user has no company to scope to.
 */
import { getCurrentUser } from "@/lib/auth/user";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import type { EndpointOwnerScope } from "./owner";

export type OwnerScopeResolution =
  | { ok: true; scope: EndpointOwnerScope }
  | { ok: false; status: 401 | 409; error: "unauthorized" | "no_company" };

export async function resolveEndpointOwnerScope(): Promise<OwnerScopeResolution> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, status: 401, error: "unauthorized" };
  const companyId = await resolvePrimaryCompanyId();
  if (!companyId) return { ok: false, status: 409, error: "no_company" };
  return { ok: true, scope: { userId: user.id, companyId } };
}
