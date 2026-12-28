# Billing wiring — verification note (2026-12-27)

Founder order 2026-12-27: «Wire stripe correctly and create a fully autonomous
working app as designed». This note records what was wired, what was verified
locally, and what can only be proven after deployment. Stripe stays in **test
mode** throughout; no live keys were touched.

## The defect

The 2026-12-27 end-to-end loop test stopped at checkout **by design**:
`src/app/pricing/page.tsx` hardcoded the Founder Beta launch-list surface
("Join the launch list" CTAs, "Billing is not enabled" notice), and the
existing `CheckoutButton` component was rendered by **no page**. The API
routes (`POST /api/billing/checkout`, `POST /api/billing/portal`,
`POST /api/stripe/webhook`), the plan model (`src/lib/billing/plans.ts`), the
persistence layer (`store.ts`) and the enforcement module (`enforce.ts`) were
already complete — only the user-facing surface was unwired.

## What changed

1. **`src/app/pricing/page.tsx`** — the page now switches on the existing
   operator flag: when `BILLING_ENFORCEMENT=on` **and** Stripe is configured
   (`STRIPE_SECRET_KEY` present), the three self-serve plans (Starter,
   Professional, Business) render the existing `CheckoutButton` with live
   copy; Enterprise stays contact-sales (`/help`). Otherwise the Founder Beta
   launch-list page serves **unchanged** (same copy, same "Billing is not
   enabled" notice). The `?billing=canceled` return now shows a short
   no-charge notice on the live surface. Page metadata description no longer
   claims billing is disabled.
   - Signed-out path: `CheckoutButton` already handles the checkout route's
     401 by routing to `/login?next=/pricing`, and the login action honors
     `next` via `safeRedirectPath` — verified in code, so a signed-out
     visitor signs in and lands back on /pricing.
2. **`messages/pages/en.json` / `es.json`** — new `pricing.live` block
   (subtitle, trial note, hubs note, checkout CTA, canceled notice), EN + ES.
   `npm run i18n:check` passes (928/928 keys, 0 missing, 0 ICU mismatches).
3. **`src/components/billing/billing-settings-section.tsx` +
   `billing-card.tsx`** — "Manage subscription" (Stripe Billing Portal) is
   now keyed on **having a Stripe customer**, matching the portal route's own
   rule (409 only when no `billing_customers` mapping exists). Previously the
   button appeared only while a subscription row was active, so a user whose
   subscription had canceled — but who still has a customer — lost portal
   access. Customer presence is resolved from the `billing_customers` mapping
   (`getCustomerIdForUser`), falling back to the subscription row's
   `stripe_customer_id`. Plan state continues to come from the existing data
   layer (`getPlanContext`).

## Sweep of the billing/account area (same pass)

- **Legal acceptance (`legal_acceptances`)** — checked and found **wired as
  designed**: the signup form requires the Terms+Privacy checkbox, the
  `signUp` server action enforces it and calls `recordLegalAcceptance`
  (`src/lib/legal/store.ts`, service-role upsert at `TERMS_VERSION`).
  Acceptance fires at **app signup**, not at sign-in. The loop test saw no
  acceptance row because its user was created directly in the Supabase
  dashboard, bypassing the app signup flow — expected, not a defect. There is
  no OAuth signup path in the app (no `signInWithOAuth` call sites), so no
  unwired acceptance route exists. Unit tests: `legal-acceptance.test.ts`
  (13) pass.
- **Hub gating** — `enforceHubAccess` runs from the Harmony template for
  every `/harmony/*` route; unlisted routes fall back to the Personal hub.
  This is why the grandfathering cutoff below matters.
- Nothing else designed-but-unwired was found in the billing/account area.
  One copy nit, left as-is: the enforcement gate banner on /pricing still
  uses the launch-era `pricing.gate` wording ("request access") in live
  mode. Cosmetic only; not changed.

## Enforcement posture for the test loop (production env)

Set in Vercel **Production** (values only — setting them is part of the
deployment step, not this commit):

| Var | Value | Why |
|---|---|---|
| `BILLING_ENFORCEMENT` | `on` | Master switch: serves the live /pricing surface and activates hub gating. |
| `BILLING_ENFORCEMENT_CUTOFF` | `2026-12-28` | Grandfathering: every account created before this date (all current users, incl. the disposable loop-test user created 2026-12-27) is exempt from hub gating. Billing gates paid hubs for new signups; it never locks an existing user out of the app or out of sign-in. |

Already set in Vercel Production on 2026-12-27 (do not change):
`STRIPE_SECRET_KEY` (test), `STRIPE_WEBHOOK_SECRET`,
`STRIPE_PRICE_STARTER` = `price_1UrO2cRixTk4IKOk3muODMAk`,
`STRIPE_PRICE_PROFESSIONAL` = `price_1UrO2cRixTk4IKOkSaLbGlBV`,
`STRIPE_PRICE_BUSINESS` = `price_1UrO2cRixTk4IKOk7JwawwlA`.
`STRIPE_PRICE_ENTERPRISE` stays unset (contact-sales by design).

## Verified locally (this machine, 2026-12-27)

- `npm run typecheck` — pass.
- `npm run build` — pass (Next.js production build; `/pricing` compiles as a
  dynamic route).
- `npm run i18n:check` — pass.
- Targeted unit tests — `billing-past-due`, `legal-acceptance`,
  `authenticated-experience`: 21/21 pass. Full suite: the only failures are
  in three unrelated files (`evidence-certification-route`,
  `approval-center-page-runtime`, `event-mesh-workforce-handlers`; the count
  varies 4–7 between runs — flaky). Verified pre-existing: with this change
  stashed, the pristine tree fails the same 7 tests in the same 3 files.
- Runtime smoke test against the production build (`next start`):
  - Default env → launch-list surface serves (launch-list CTAs, "Billing is
    not enabled" box present, no checkout buttons rendered).
  - `BILLING_ENFORCEMENT=on` + a Stripe secret present → live surface
    serves: exactly 3 rendered checkout buttons ("Start 14-day free trial"),
    no launch-list CTAs, no "Billing is not enabled" box, and
    `?billing=canceled` renders the no-charge notice.

## Only provable after deployment

- Real Stripe Checkout session creation against the test account, the
  4242-card flow, webhook delivery to `/api/stripe/webhook`, the resulting
  `billing_customers` / `subscriptions` rows, hub gating behavior for a
  non-grandfathered user, and the Billing Portal session. These need the
  deployed build + the env values above; the loop re-run script is in the
  handoff report that accompanies this change.
