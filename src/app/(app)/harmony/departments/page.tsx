import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowRight, Plus, Users } from "lucide-react";
import { requireUser } from "@/lib/auth/user";
import { listCompanies } from "@/lib/data/os/companies";
import { listDepartments } from "@/lib/data/os/departments";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DepartmentDialog } from "@/components/harmony/os/department-dialog";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("os.departments");
  return { title: t("title") };
}

/**
 * Departments index. The [id] detail route always existed, but with no
 * index page /harmony/departments itself 404'd. This follows the sibling
 * index conventions (Objectives / Companies): the owner's RLS-scoped
 * departments, grouped by company with the active company first, each
 * card linking to its detail page. Gating is unchanged — the Harmony
 * template treats this as a Founder OS route, as it does [id].
 */
export default async function DepartmentsPage() {
  const t = await getTranslations("os.departments");
  await requireUser();

  const [departments, companies, activeCompanyId] = await Promise.all([
    listDepartments(),
    listCompanies(),
    resolvePrimaryCompanyId(),
  ]);

  const orderedCompanies = [...companies].sort((a, b) =>
    a.id === activeCompanyId ? -1 : b.id === activeCompanyId ? 1 : 0,
  );
  const groups = orderedCompanies
    .map((company) => ({
      company,
      departments: departments.filter((d) => d.company_id === company.id),
    }))
    .filter((g) => g.departments.length > 0);
  const groupedIds = new Set(groups.flatMap((g) => g.departments.map((d) => d.id)));
  const orphans = departments.filter((d) => !groupedIds.has(d.id));
  if (orphans.length > 0) {
    groups.push({
      company: {
        id: "unknown",
        name: t("unknownCompany"),
      } as (typeof companies)[number],
      departments: orphans,
    });
  }

  return (
    <>
      <PageHeader title={t("title")} description={t("subtitle")}>
        {activeCompanyId ? (
          <DepartmentDialog companyId={activeCompanyId}>
            <Button>
              <Plus className="size-4" aria-hidden="true" />
              {t("new")}
            </Button>
          </DepartmentDialog>
        ) : null}
      </PageHeader>

      {departments.length === 0 ? (
        <EmptyState icon={Users} title={t("empty.title")} description={t("empty.description")}>
          <Button asChild variant="outline">
            <Link href="/harmony/companies">{t("emptyAction")}</Link>
          </Button>
        </EmptyState>
      ) : (
        <div className="space-y-6">
          {groups.map((group) => (
            <section key={group.company.id}>
              <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground/70">
                {group.company.name}
              </h2>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {group.departments.map((d) => (
                  <Link
                    key={d.id}
                    href={`/harmony/departments/${d.id}`}
                    className="group flex flex-col rounded-xl border p-5 transition-colors hover:border-primary/40 hover:bg-accent"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-lg font-semibold">{d.name}</span>
                      <ArrowRight
                        className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                        aria-hidden="true"
                      />
                    </div>
                    <p className="mt-1 line-clamp-3 text-sm text-muted-foreground">
                      {d.description || t("noDescription")}
                    </p>
                    <div className="mt-3">
                      <Badge variant="secondary">
                        {t("autonomyLabel")}: {d.autonomy_level}
                      </Badge>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
