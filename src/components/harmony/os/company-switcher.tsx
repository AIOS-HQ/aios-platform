"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { Building2, ChevronsUpDown, Plus } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { setActiveCompany } from "@/lib/harmony/os/company-actions";
import {
  pickSwitcherCompany,
  type SwitcherCompanyOption,
} from "@/lib/company/switcher-state";

type CompanyOption = SwitcherCompanyOption;

/**
 * Header switcher to jump between companies / the Command Center.
 *
 * Selecting a company persists the choice (aios_active_company cookie, via
 * the setActiveCompany server action) BEFORE navigating, so the selection —
 * and the label — survives on every page, and the server resolves the same
 * active company the switcher displays (cookie preference, else first
 * company). Previously the label was derived from the URL alone and reverted
 * to "All companies" off the company page while the server kept acting on
 * the first company.
 */
export function CompanySwitcher({
  companies,
  selectedCompanyId = null,
}: {
  companies: CompanyOption[];
  /** The durable selection from the cookie, resolved in the app layout. */
  selectedCompanyId?: string | null;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const t = useTranslations("os.companies");

  const match = pathname.match(/^\/harmony\/companies\/([^/]+)/);
  const active = pickSwitcherCompany(companies, match?.[1], selectedCompanyId);
  const label = active?.name ?? t("allCompanies");

  function choose(company: CompanyOption) {
    startTransition(async () => {
      await setActiveCompany(company.id);
      router.push(`/harmony/companies/${company.slug}`);
      router.refresh();
    });
  }

  function chooseAll() {
    startTransition(async () => {
      await setActiveCompany(null);
      router.push("/harmony");
      router.refresh();
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="max-w-[12rem] gap-2"
          aria-label={t("switchLabel")}
        >
          <Building2 className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{label}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>{t("switchLabel")}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => chooseAll()}>
          {t("allCompanies")}
        </DropdownMenuItem>
        {companies.length > 0 && <DropdownMenuSeparator />}
        {companies.map((c) => (
          <DropdownMenuItem key={c.id} onSelect={() => choose(c)}>
            <span className="truncate">{c.name}</span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/harmony/companies">
            <Plus className="size-4" aria-hidden="true" />
            {t("new")}
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
