import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Building2 } from "lucide-react";
import { EmptyState } from "@/components/shared/empty-state";
import { Button } from "@/components/ui/button";

/**
 * Explicit empty state rendered by the Harmony template when a non-founder
 * with NO company opens a company-gated section (workforce, content, comms,
 * social, autonomy, code, developer, executive, oversight, briefing).
 *
 * These sections are entirely company-scoped, so without a company there is
 * nothing to show — but silently redirecting to the personal dashboard read
 * as "the product is empty". This panel names the missing prerequisite and
 * routes the user to the Company Builder, which is the flow that creates
 * their first company.
 */
export async function NoCompanyGate() {
  const t = await getTranslations("companyGate");
  return (
    <EmptyState icon={Building2} title={t("title")} description={t("description")}>
      <div className="flex flex-wrap justify-center gap-2">
        <Button asChild>
          <Link href="/harmony/build">{t("cta")}</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/harmony/personal">{t("back")}</Link>
        </Button>
      </div>
    </EmptyState>
  );
}
