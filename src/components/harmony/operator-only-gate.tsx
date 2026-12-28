import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ShieldAlert } from "lucide-react";
import { EmptyState } from "@/components/shared/empty-state";
import { Button } from "@/components/ui/button";

/**
 * Explicit gate rendered by the Harmony template when a non-operator opens
 * an operator-only section (the Developer Platform). Access stays admin-only
 * by design — this panel exists so the boundary is EXPLAINED instead of the
 * old behavior: a silent redirect to the personal dashboard that read as a
 * bug or an empty product.
 */
export async function OperatorOnlyGate() {
  const t = await getTranslations("operatorGate");
  return (
    <EmptyState icon={ShieldAlert} title={t("title")} description={t("description")}>
      <Button asChild variant="outline">
        <Link href="/harmony/personal">{t("back")}</Link>
      </Button>
    </EmptyState>
  );
}
