import "server-only";

import { cookies } from "next/headers";

/**
 * The ONE active-company selection mechanism, shared by the header switcher
 * (display) and every server-side resolver (which company a page acts on).
 *
 * The user's pick lives in a cookie. Server resolution prefers the cookie's
 * company when the user still owns it and otherwise falls back to their first
 * company (see resolvePrimaryCompanyId in @/lib/julius/wiring and
 * resolveActiveCompany in ./multi-company). Before this existed, the switcher
 * derived its label from the URL alone — so the selection "reverted" to
 * "All companies" on every page except the company page, while the server
 * silently kept acting on the first company.
 */
export const ACTIVE_COMPANY_COOKIE = "aios_active_company";

/** The user's stored company selection (a company id), or null when unset. */
export async function getActiveCompanyPreference(): Promise<string | null> {
  const store = await cookies();
  const value = store.get(ACTIVE_COMPANY_COOKIE)?.value?.trim();
  return value ? value : null;
}
