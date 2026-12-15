import type { Metadata } from "next";
import { PublicFooter } from "@/components/marketing/public-footer";
import { PublicNavbar } from "@/components/marketing/public-navbar";
import { TERMS_VERSION } from "@/lib/legal";

export const metadata: Metadata = {
  title: "Refunds · AIOS",
  description:
    "AIOS Founder Beta refund policy: cancel anytime, keep access until the end of the paid period, and a 14-day first-purchase guarantee.",
};

const SECTIONS = [
  {
    title: "Cancel anytime",
    body: "You can cancel your subscription at any time from Settings → Billing. Cancellation stops the next renewal — it is not a refund of the current period.",
  },
  {
    title: "Access until the end of the period",
    body: "After cancelling, you keep full access until the end of the billing period you already paid for.",
  },
  {
    title: "14-day first-purchase guarantee",
    body: "If AIOS is not for you, email [CONTACT EMAIL] within 14 days of your first paid charge and we will refund that charge in full — no forms, no exit interview. (If your plan started with a free trial, the 14 days run from the first charge after the trial.)",
  },
  {
    title: "No partial-month refunds after the guarantee",
    body: "After the first 14 days, monthly fees are not refunded or prorated for partial periods, including for unused time or unused seats.",
  },
  {
    title: "Exceptions we always honor",
    body: "We will refund where: you were charged in error, or charged twice for the same period; a material service failure on our side made AIOS unusable for a substantial part of a paid period; the Terms of Service promise a refund (for example, removal of a core feature during the beta); or the law requires it.",
  },
  {
    title: "Setup fees",
    body: "Any one-time setup/onboarding fee is refundable only under the 14-day first-purchase guarantee in point 3. [ALEX DECISION: confirm — applies only if the pilot charges a setup fee.]",
  },
  {
    title: "How refunds are paid",
    body: "Refunds go back to the original payment method through our payment processor and typically appear within 5–10 business days, depending on your bank.",
  },
  {
    title: "Chargebacks",
    body: "If something is wrong, contact us first — we would rather fix it or refund you. Filing a chargeback for a charge covered by this policy may lead to immediate account closure.",
  },
  {
    title: "Questions",
    body: "Questions about this policy: [CONTACT EMAIL]",
  },
];

export default function RefundPage() {
  return (
    <div className="harmony-marketing min-h-dvh bg-background text-foreground">
      <PublicNavbar />
      <main id="main-content">
        <section className="border-b border-white/[0.06]">
          <div className="mx-auto w-full max-w-4xl px-4 py-20 sm:px-6 lg:px-8">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-primary">Legal</p>
            <h1 className="mt-4 text-balance text-4xl font-bold tracking-tight sm:text-5xl">
              Refund Policy
            </h1>
            <p className="mt-5 max-w-2xl text-pretty text-lg text-muted-foreground">
              DRAFT — FOR ALEX&apos;S REVIEW ONLY. NOT YET IN FORCE. This refund policy for the
              AIOS Founder Beta is an [ALEX DECISION] and should be finalized before production
              launch.
            </p>
            <p className="mt-3 text-xs text-muted-foreground">
              Effective date: [EFFECTIVE DATE] · Operator: [COMPANY NAME] — contact: [CONTACT
              EMAIL] · Document version: {TERMS_VERSION}
            </p>
          </div>
        </section>

        <section className="mx-auto grid w-full max-w-4xl gap-5 px-4 py-14 sm:px-6 lg:px-8">
          {SECTIONS.map((section) => (
            <article key={section.title} className="rounded-2xl border border-white/10 bg-white/[0.03] p-6">
              <h2 className="text-lg font-semibold">{section.title}</h2>
              <p className="mt-3 text-sm leading-7 text-muted-foreground">{section.body}</p>
            </article>
          ))}
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}
