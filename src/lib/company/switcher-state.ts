/**
 * Pure switcher-state resolution for the header CompanySwitcher.
 *
 * One rule, used for the label on every page: the company named by the URL
 * (on /harmony/companies/[slug]) wins; otherwise the durable selection made
 * in the switcher (the aios_active_company cookie, surfaced to the client as
 * `selectedCompanyId`); otherwise there is no selection and the switcher
 * shows "All companies". This mirrors the server's active-company resolution
 * (cookie preference first, first company as the acting fallback) so the
 * chrome never claims one company while the server acts on another.
 */

export interface SwitcherCompanyOption {
  id: string;
  name: string;
  slug: string;
}

export function pickSwitcherCompany(
  companies: SwitcherCompanyOption[],
  activeSlug: string | undefined,
  selectedCompanyId: string | null | undefined,
): SwitcherCompanyOption | null {
  if (activeSlug) {
    const bySlug = companies.find((c) => c.slug === activeSlug);
    if (bySlug) return bySlug;
  }
  if (selectedCompanyId) {
    const byId = companies.find((c) => c.id === selectedCompanyId);
    if (byId) return byId;
  }
  return null;
}
