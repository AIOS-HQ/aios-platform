import type { Metadata } from "next";
import { PublicFooter } from "@/components/marketing/public-footer";
import { PublicNavbar } from "@/components/marketing/public-navbar";
import { TERMS_VERSION } from "@/lib/legal";

export const metadata: Metadata = {
  title: "Terms · AIOS",
  description:
    "AIOS Founder Beta terms of service: the service, subscriptions and billing, AI-output responsibility, acceptable use, and liability.",
};

const SECTIONS = [
  {
    title: "1. The Service",
    body: "AIOS is a subscription software service that gives your business an AI chief of staff, Harmony, coordinating a specialist AI workforce (including Auditor, Mason, Catalyst, Ambassador, Atlas, Pulse, Horizon, Aegis, and Ledger). The workforce drafts, organizes, schedules, researches, and prepares work inside your workspace, under your direction and approval settings. You keep control: actions that send, publish, spend, delete, or otherwise affect third parties are approval-gated unless you explicitly configure a higher autonomy level for your workspace.",
  },
  {
    title: "2. Founder Beta",
    body: "AIOS is in a paid Founder Beta. By subscribing during the beta you understand and agree that: features may change, be added, or be removed, and the service may have interruptions, defects, or incomplete functionality; we may modify beta functionality on reasonable notice, and material changes that remove a core feature you rely on entitle you to cancel and receive a refund of prepaid, unused fees for the current period; and the beta is offered to a limited cohort — we may pause new signups at any time.",
  },
  {
    title: "3. Accounts and eligibility",
    body: "You must be at least 18 years old and authorized to bind the business you register. You are responsible for your account credentials, for everyone who accesses your workspace, and for keeping connected-account authorizations accurate. You may connect third-party accounts (for example Google, Slack, or GitHub) through OAuth. You are responsible for having the right to connect them.",
  },
  {
    title: "4. Subscriptions, billing, and taxes",
    body: "Paid plans are billed in advance on a recurring monthly basis through our payment processor, [PAYMENT PROCESSOR — the code is built on Stripe; switching to Paddle is an [ALEX DECISION]]. Card details are processed by the processor and are never stored on our servers. Plan names, features, and prices are those shown at checkout or in your pilot offer. The pilot price for your cohort is [PRICE — ALEX DECISION] per month, plus any setup fee stated in your offer. If a plan includes a free trial, billing begins when the trial ends unless you cancel before it ends. Failed payments may lead to suspension after a grace period and notice. Prices may change for future billing periods with at least 30 days' notice. You are responsible for any taxes applicable to your purchase, other than taxes on our income. Refunds are governed by the Refund Policy (/refund).",
  },
  {
    title: "5. AI output — your responsibility to review",
    body: "Harmony and the workforce produce drafts and assistance: text, summaries, plans, schedules, analyses, and similar output. AI output can be incomplete, outdated, or wrong. AI output is not legal, tax, accounting, medical, or other professional advice. You are responsible for reviewing AI output before relying on it, sending it, publishing it, or acting on it. You are responsible for everything your workspace sends, publishes, or commits to, whether drafted by a person or by the AI workforce. We do not guarantee that AI output is unique, non-infringing, or fit for a particular purpose.",
  },
  {
    title: "6. Acceptable use",
    body: "You agree not to: use AIOS for unlawful, fraudulent, deceptive, or harmful activity, including spam, impersonation, or unauthorized access to third-party systems; upload or process content you do not have the right to use; attempt to breach, probe, or overload the service, or to extract other customers' data; use the service to build a competing product by systematically copying its functionality, or resell access without our written consent; or configure autonomy settings to send communications or take actions you would not be permitted to take yourself. We may suspend or terminate accounts that violate this section.",
  },
  {
    title: "7. Your data and content",
    body: "You own your workspace content and the data you connect or upload (\"Customer Data\"). We claim no ownership of it. You grant us the limited license needed to host, process, transmit, and display Customer Data solely to operate the service for you, including sending relevant content to the AI engine and integrations you connect. Our handling of personal data is described in the Privacy Policy (/privacy). You may export your company data using the export tools provided, and may request deletion as described in the Privacy Policy.",
  },
  {
    title: "8. Feedback",
    body: "If you give us suggestions or feedback about the beta, you grant us a royalty-free, perpetual right to use it to improve the service, without obligation or compensation. This is essential to the beta: the product is being finished with its first customers.",
  },
  {
    title: "9. Our intellectual property",
    body: "AIOS, Harmony, the workforce software, and all related branding and technology are our property or our licensors'. These terms grant you a subscription right to use the service — nothing more.",
  },
  {
    title: "10. Third-party services",
    body: "AIOS connects to third-party services (including the AI engine and the integrations you authorize). Your use of those services through AIOS is also subject to their terms. We are not responsible for third-party services' availability or conduct.",
  },
  {
    title: "11. Availability and support",
    body: "The beta is provided on a commercially reasonable, best-efforts basis. No uptime SLA applies during the Founder Beta. Support is provided as described in your pilot offer.",
  },
  {
    title: "12. Disclaimers",
    body: "To the maximum extent permitted by law, the service is provided \"as is\" and \"as available\" during the beta, without warranties of merchantability, fitness for a particular purpose, or non-infringement.",
  },
  {
    title: "13. Liability cap",
    body: "To the maximum extent permitted by law, our total liability arising out of or relating to the service is limited to the fees you paid us in the three (3) months before the event giving rise to the claim. Neither party is liable for indirect, incidental, or consequential damages, or lost profits. Nothing in these terms limits liability that cannot be limited by law.",
  },
  {
    title: "14. Termination",
    body: "You may cancel at any time from billing settings; access continues until the end of the paid period, subject to the Refund Policy. We may suspend or terminate your account for material breach (including Section 6 violations or non-payment) — with notice and a chance to cure where the breach is curable. On termination we will make Customer Data available for export for 30 days, then delete it as described in the Privacy Policy, except records we must keep by law.",
  },
  {
    title: "15. Governing law",
    body: "[ALEX DECISION: governing law and venue. Drafted as: the laws of the Dominican Republic, with the courts of Santo Domingo, Dominican Republic as venue — confirm or replace before publication.]",
  },
  {
    title: "16. Changes to these terms",
    body: "We may update these terms. Material changes will be announced by email or in-app notice at least 14 days before they take effect for existing customers; continued use after the effective date is acceptance.",
  },
  {
    title: "17. General",
    body: "These terms, the Privacy Policy, the Refund Policy, and your pilot offer are the entire agreement for the beta. If a provision is unenforceable, the rest stand. You may not assign these terms without our consent; we may assign them in connection with a sale of the business. Questions: [CONTACT EMAIL]",
  },
];

export default function TermsPage() {
  return (
    <div className="harmony-marketing min-h-dvh bg-background text-foreground">
      <PublicNavbar />
      <main id="main-content">
        <section className="border-b border-white/[0.06]">
          <div className="mx-auto w-full max-w-4xl px-4 py-20 sm:px-6 lg:px-8">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-primary">Legal</p>
            <h1 className="mt-4 text-balance text-4xl font-bold tracking-tight sm:text-5xl">
              Terms of Service
            </h1>
            <p className="mt-5 max-w-2xl text-pretty text-lg text-muted-foreground">
              DRAFT — FOR ALEX&apos;S REVIEW ONLY. NOT LEGAL ADVICE, NOT YET IN FORCE. Every
              [PLACEHOLDER] and [ALEX DECISION] in this text must be resolved before it is
              published.
            </p>
            <p className="mt-3 text-xs text-muted-foreground">
              Effective date: [EFFECTIVE DATE] · Operator: [COMPANY NAME] (&quot;AIOS&quot;,
              &quot;we&quot;, &quot;us&quot;), [COMPANY ADDRESS], Dominican Republic · Contact:
              [CONTACT EMAIL] · Document version: {TERMS_VERSION}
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
