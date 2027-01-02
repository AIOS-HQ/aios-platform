"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowRight, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * The landing page's single conversion point: the 10-day trial lead form.
 * Posts to /api/harmony-demo/lead, which validates again server-side, stores
 * the lead, and notifies the Founder. Client-side checks mirror the server
 * rules only to give instant feedback — the server is authoritative, and its
 * typed error codes are mapped back to localized messages here.
 */
const VERTICALS = ["real_estate", "retail", "services", "other"] as const;
type Vertical = (typeof VERTICALS)[number];

const selectClass =
  "flex h-11 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

export function LeadForm() {
  const t = useTranslations("harmonyWhatsapp");
  const locale = useLocale();
  const [businessName, setBusinessName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [vertical, setVertical] = useState<Vertical | "">("");
  const [status, setStatus] = useState<"idle" | "loading" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  const verticalLabels: Record<Vertical, string> = {
    real_estate: t("form.verticalRealEstate"),
    retail: t("form.verticalRetail"),
    services: t("form.verticalServices"),
    other: t("form.verticalOther"),
  };

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (businessName.trim().length < 2) {
      setError(t("form.invalidBusiness"));
      return;
    }
    const digits = whatsapp.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      setError(t("form.invalidPhone"));
      return;
    }
    if (!vertical) {
      setError(t("form.invalidVertical"));
      return;
    }
    setError(null);
    setStatus("loading");
    try {
      const res = await fetch("/api/harmony-demo/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessName: businessName.trim(),
          ownerName: ownerName.trim() || undefined,
          whatsappNumber: whatsapp.trim(),
          vertical,
          locale,
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        const map: Record<string, string> = {
          invalid_business: t("form.invalidBusiness"),
          invalid_phone: t("form.invalidPhone"),
          invalid_vertical: t("form.invalidVertical"),
        };
        throw new Error(map[data?.error ?? ""] ?? t("form.error"));
      }
      setStatus("done");
      toast.success(t("form.success"));
    } catch (err) {
      setStatus("idle");
      setError(err instanceof Error && err.message ? err.message : t("form.error"));
    }
  }

  if (status === "done") {
    return (
      <div
        className="flex items-center justify-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-4 py-4 text-sm font-medium text-foreground"
        role="status"
      >
        <CheckCircle2 className="size-5 shrink-0 text-primary" aria-hidden="true" />
        {t("form.success")}
      </div>
    );
  }

  const fieldLabel = "mb-1.5 block text-sm font-medium text-foreground";

  return (
    <form onSubmit={onSubmit} className="mx-auto w-full max-w-xl space-y-4" noValidate>
      <div>
        <label htmlFor="lead-business" className={fieldLabel}>
          {t("form.businessName")}
        </label>
        <Input
          id="lead-business"
          type="text"
          autoComplete="organization"
          placeholder={t("form.businessNamePlaceholder")}
          value={businessName}
          onChange={(e) => setBusinessName(e.target.value)}
          className="h-11 text-base"
          maxLength={120}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="lead-owner" className={fieldLabel}>
            {t("form.ownerName")}{" "}
            <span className="font-normal text-muted-foreground">({t("form.optional")})</span>
          </label>
          <Input
            id="lead-owner"
            type="text"
            autoComplete="name"
            value={ownerName}
            onChange={(e) => setOwnerName(e.target.value)}
            className="h-11 text-base"
            maxLength={120}
          />
        </div>
        <div>
          <label htmlFor="lead-whatsapp" className={fieldLabel}>
            {t("form.whatsapp")}
          </label>
          <Input
            id="lead-whatsapp"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder={t("form.whatsappPlaceholder")}
            value={whatsapp}
            onChange={(e) => setWhatsapp(e.target.value)}
            className="h-11 text-base"
            maxLength={25}
          />
        </div>
      </div>
      <div>
        <label htmlFor="lead-vertical" className={fieldLabel}>
          {t("form.vertical")}
        </label>
        <select
          id="lead-vertical"
          value={vertical}
          onChange={(e) => setVertical(e.target.value as Vertical)}
          className={cn(selectClass, !vertical && "text-muted-foreground")}
        >
          <option value="" disabled>
            {t("form.vertical")}
          </option>
          {VERTICALS.map((v) => (
            <option key={v} value={v}>
              {verticalLabels[v]}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" size="lg" className="h-12 w-full text-base" disabled={status === "loading"}>
        {status === "loading" ? (
          <>
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            {t("form.submitting")}
          </>
        ) : (
          <>
            {t("form.submit")}
            <ArrowRight className="size-4" aria-hidden="true" />
          </>
        )}
      </Button>
    </form>
  );
}
