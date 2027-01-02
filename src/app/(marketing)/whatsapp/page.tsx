import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { CalendarCheck, Check, MessagesSquare, MoonStar, UserCheck } from "lucide-react";
import { MarketingHero, Section, Card, CtaLink } from "@/components/marketing/sections";
import { DemoChat } from "@/components/marketing/harmony-whatsapp/demo-chat";
import { LeadForm } from "@/components/marketing/harmony-whatsapp/lead-form";

/**
 * Harmony-on-WhatsApp landing page (Phase A of the promotion plan,
 * harmony-whatsapp-promotion-plan-2027-01-01).
 *
 * One page, one job: a Dominican business owner watches Harmony answer live
 * (the embedded scoped demo — the visitor picks a business type and Harmony
 * performs as that kind of business's clerk), reads the offer WITH the price
 * from the beginning, and leaves a trial lead. Copy lives in the `harmonyWhatsapp`
 * catalog (messages/harmony-whatsapp/{en,es}.json), Spanish-primary for the
 * audience; the demo and the form are the only interactive surfaces, both
 * backed by dedicated public routes (/api/harmony-demo/*) — nothing here
 * touches the internal Harmony command surface.
 */
/** Public «AIOS · Harmony» WhatsApp Channel (launched 2027-01-02). */
const WHATSAPP_CHANNEL_URL = "https://whatsapp.com/channel/0029VbEnhYs2ZjCqEdTO7c0M";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("harmonyWhatsapp");
  return {
    title: t("meta.title"),
    description: t("meta.description"),
  };
}

export default async function HarmonyWhatsappPage() {
  const t = await getTranslations("harmonyWhatsapp");

  const features = [
    { icon: MoonStar, title: t("features.instant.title"), text: t("features.instant.text") },
    { icon: UserCheck, title: t("features.qualify.title"), text: t("features.qualify.text") },
    { icon: CalendarCheck, title: t("features.booking.title"), text: t("features.booking.text") },
    { icon: MessagesSquare, title: t("features.digest.title"), text: t("features.digest.text") },
  ];
  const offerPoints = [t("offer.pointDigest"), t("offer.pointEitherWay"), t("offer.pointCancel")];

  return (
    <>
      <MarketingHero
        eyebrow={t("hero.eyebrow")}
        title={t("hero.title")}
        subtitle={t("hero.subtitle")}
      >
        <CtaLink href="#demo">{t("hero.ctaDemo")}</CtaLink>
        <CtaLink href="#prueba" variant="outline">
          {t("hero.ctaTrial")}
        </CtaLink>
      </MarketingHero>

      <Section title={t("features.title")} subtitle={t("features.subtitle")}>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {features.map((f) => (
            <Card key={f.title} title={f.title}>
              <f.icon className="mb-3 size-6 text-primary" aria-hidden="true" />
              <p>{f.text}</p>
            </Card>
          ))}
        </div>
      </Section>

      <section id="demo" className="border-y bg-muted/30">
        <div className="mx-auto max-w-3xl px-5 py-14 sm:py-16">
          <div className="mb-8 max-w-2xl">
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{t("demo.title")}</h2>
            <p className="mt-2 text-muted-foreground">{t("demo.subtitle")}</p>
          </div>
          <DemoChat />
          <div className="mt-10 text-center">
            <p className="mx-auto max-w-xl text-muted-foreground">{t("channel.text")}</p>
            <div className="mt-4">
              <CtaLink href={WHATSAPP_CHANNEL_URL} target="_blank" rel="noopener">
                {t("channel.cta")}
              </CtaLink>
            </div>
          </div>
        </div>
      </section>

      <Section title={t("offer.title")} subtitle={t("offer.subtitle")}>
        <div id="prueba" className="grid gap-5 lg:grid-cols-2">
          <div className="rounded-2xl border bg-card p-6">
            <p className="text-sm font-semibold uppercase tracking-wide text-primary">
              {t("offer.trialLabel")}
            </p>
            <p className="mt-3 text-3xl font-bold tracking-tight">10 días · RD$0</p>
            <p className="mt-2 text-sm text-muted-foreground">{t("offer.trialText")}</p>
          </div>
          <div className="rounded-2xl border border-primary/30 bg-primary/5 p-6">
            <p className="text-sm font-semibold uppercase tracking-wide text-primary">
              {t("offer.priceLabel")}
            </p>
            <p className="mt-3 text-3xl font-bold tracking-tight">{t("offer.priceValue")}</p>
            <p className="mt-2 text-sm text-muted-foreground">{t("offer.priceNote")}</p>
          </div>
        </div>
        <ul className="mt-6 space-y-2.5">
          {offerPoints.map((point) => (
            <li key={point} className="flex items-start gap-2.5 text-sm">
              <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              <span>{point}</span>
            </li>
          ))}
        </ul>
      </Section>

      <section className="border-t bg-muted/30">
        <div className="mx-auto max-w-6xl px-5 py-14 sm:py-16">
          <div className="mb-8 text-center">
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{t("form.title")}</h2>
            <p className="mx-auto mt-2 max-w-xl text-muted-foreground">{t("form.subtitle")}</p>
          </div>
          <LeadForm />
        </div>
      </section>
    </>
  );
}
