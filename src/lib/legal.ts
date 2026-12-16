/**
 * Legal document versioning — the single source of truth for the version of
 * the legal documents (Terms of Service, Privacy Policy, Refund Policy) in
 * force.
 *
 * The version is displayed on the legal pages and recorded with every signup
 * acceptance (see `src/lib/legal/store.ts`), so the copy a user accepted can
 * always be identified later. Bump it whenever the legal copy changes
 * materially; existing acceptance records keep the version they accepted.
 */
export const TERMS_VERSION = "2026-12-16";
