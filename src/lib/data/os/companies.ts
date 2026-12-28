import "server-only";

import { createClient } from "@/lib/supabase/server";
import { DOMAINS, type CompanyDomain } from "@/lib/harmony/os/catalog";
import type { Company } from "@/types/database";

/**
 * Coerce a raw `companies.domain` value to a valid CompanyDomain.
 *
 * The domain column arrived in a later migration than the table itself
 * (20260601000700, default 'business'); a database whose companies rows
 * predate it — or any row written without the column — surfaces domain as
 * undefined/garbage through `select *`. The Companies page groups rows by
 * domain, so an unrecognized value silently dropped the company from EVERY
 * section while the non-empty list also suppressed the empty state: the
 * page rendered its header over a permanently empty list. Unknown values
 * fall back to the schema default so a company can never vanish that way.
 */
export function normalizeCompanyDomain(value: unknown): CompanyDomain {
  return (DOMAINS as readonly unknown[]).includes(value)
    ? (value as CompanyDomain)
    : "business";
}

export interface CompanyGroup {
  /** Null for the trailing group of companies whose domain matched no
   *  known domain even after normalization (defensive; renders unheaded). */
  domain: CompanyDomain | null;
  companies: Company[];
}

/**
 * Group companies for display: one group per known domain (in DOMAINS
 * order), then a final unheaded group holding any company not covered.
 * Total by construction — every input company appears exactly once — so
 * the Companies page can never render a non-empty list as an empty area.
 */
export function groupCompaniesForDisplay(companies: Company[]): CompanyGroup[] {
  const groups: CompanyGroup[] = [];
  const grouped = new Set<string>();
  for (const domain of DOMAINS) {
    const inDomain = companies.filter((c) => c.domain === domain);
    if (inDomain.length > 0) {
      groups.push({ domain, companies: inDomain });
      for (const c of inDomain) grouped.add(c.id);
    }
  }
  const rest = companies.filter((c) => !grouped.has(c.id));
  if (rest.length > 0) groups.push({ domain: null, companies: rest });
  return groups;
}

/** List the owner's companies (RLS scopes to the owner). */
export async function listCompanies(): Promise<Company[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("companies")
    .select("*")
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) console.error("[data/os/companies] listCompanies", error);
  const rows = (data as Company[] | null) ?? [];
  return rows.map((c) => ({ ...c, domain: normalizeCompanyDomain(c.domain) }));
}

export async function getCompany(id: string): Promise<Company | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("companies")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) console.error("[data/os/companies] getCompany", error);
  return (data as Company | null) ?? null;
}

export async function getCompanyBySlug(slug: string): Promise<Company | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("companies")
    .select("*")
    .eq("slug", slug)
    .maybeSingle();
  if (error) console.error("[data/os/companies] getCompanyBySlug", error);
  return (data as Company | null) ?? null;
}
