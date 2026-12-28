import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import {
  CheckCircle2,
  Clapperboard,
  Clock3,
  ListChecks,
  Plug,
  Plus,
  Sparkles,
  Timer,
  Users,
  Wand2,
} from "lucide-react";
import { requireUser } from "@/lib/auth/user";
import { listDepartments } from "@/lib/data/os/departments";
import { listCompanies } from "@/lib/data/os/companies";
import { listAllAgents } from "@/lib/data/os/agents";
import { listWorkItems } from "@/lib/data/os/work-items";
import { listProjects } from "@/lib/data/os/projects";
import { WORK_STATUSES } from "@/lib/harmony/os/catalog";
import { CONTENT_TASK_TYPES } from "@/lib/harmony/content/catalog";
import {
  CONTENT_ENGINE_CATEGORIES,
  contentEnginesByCategory,
} from "@/lib/harmony/content/providers";
import { enableContentDepartment } from "@/lib/harmony/content/content-actions";
import { formatDate } from "@/lib/format";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ContentEngineIcon } from "@/components/brand/brand-icons";
import { WorkStatusSelect } from "@/components/harmony/os/work-status-select";
import { WorkDialog } from "@/components/harmony/os/work-dialog";
import { GenerateContentDialog } from "@/components/harmony/content/generate-dialog";
import { ContentSubnav } from "@/components/harmony/content/content-subnav";
import { CatalystWorkspace } from "@/components/harmony/content/catalyst-workspace";
import { DiscoveredConnectors } from "@/components/integrations/discovered-connectors";
import { InlineEmpty } from "@/components/shared/inline-empty";
import {
  ExecutiveList,
  ExecutiveSection,
  MetricTile,
  SignalPill,
} from "@/components/shared/executive";
import { ActionButton } from "@/components/shared/action-button";
import { cn } from "@/lib/utils";
import type { TaskPriority } from "@/types/database";

const priorityVariant: Record<TaskPriority, "secondary" | "warning" | "destructive"> = {
  low: "secondary",
  medium: "warning",
  high: "destructive",
};

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("os.content");
  return { title: t("title") };
}

export default async function ContentDepartmentPage({
  searchParams,
}: {
  searchParams: Promise<{ item?: string }>;
}) {
  const highlightId = (await searchParams).item;
  const t = await getTranslations("os.content");
  const tt = await getTranslations("os.contentTask");
  const th = await getTranslations("os.contentHelper");
  const te = await getTranslations("os.contentEngineCategory");
  const tw = await getTranslations("os.workStatus");
  const tp = await getTranslations("os.priority");
  const locale = await getLocale();
  await requireUser();

  const [departments, companies, agents, allWork, projects] = await Promise.all([
    listDepartments(),
    listCompanies(),
    listAllAgents(),
    listWorkItems(),
    listProjects(),
  ]);

  // Board rows open the standard work-item dialog (same surface as the Work
  // Queue) — that is where a generated draft, stored on the work item's
  // description by the execution engine, can actually be read. Before this,
  // board rows were inert: the draft existed but no click led to it.
  const workDialogProps = {
    companies: companies.map((c) => ({ id: c.id, name: c.name })),
    departments: departments.map((d) => ({ id: d.id, name: d.name, company_id: d.company_id })),
    agents: agents.map((a) => ({ id: a.id, name: a.name, department_id: a.department_id })),
    projects: projects.map((p) => ({ id: p.id, name: p.name, company_id: p.company_id })),
  };

  const contentDepts = departments.filter((d) => d.key === "content");
  const contentDeptIds = new Set(contentDepts.map((d) => d.id));
  const companyName = new Map(companies.map((c) => [c.id, c.name]));
  const work = allWork.filter(
    (w) => w.department_id && contentDeptIds.has(w.department_id),
  );
  const helpers = agents.filter((a) => contentDeptIds.has(a.department_id));
  const companiesWithContent = companies
    .filter((c) => contentDepts.some((d) => d.company_id === c.id))
    .map((c) => ({ id: c.id, name: c.name }));
  const companiesWithout = companies.filter(
    (c) => !contentDepts.some((d) => d.company_id === c.id),
  );

  // No companies at all → point to the company setup.
  if (companies.length === 0) {
    return (
      <>
        <PageHeader title={t("title")} description={t("subtitle")} />
        <EmptyState
          icon={Clapperboard}
          title={t("empty.title")}
          description={t("empty.description")}
        >
          <Button asChild variant="outline">
            <Link href="/harmony/companies">{t("empty.cta")}</Link>
          </Button>
        </EmptyState>
      </>
    );
  }

  const count = (s: string) => work.filter((w) => w.status === s).length;
  const stats: { key: string; value: number }[] = [
    { key: "pending", value: count("pending") },
    { key: "in_progress", value: count("in_progress") },
    { key: "awaiting_approval", value: count("awaiting_approval") },
    { key: "completed", value: count("completed") },
  ];

  return (
    <>
      <PageHeader title={t("title")} description={t("subtitle")}>
        {companiesWithContent.length > 0 && (
          <GenerateContentDialog companies={companiesWithContent}>
            <Button>
              <Sparkles className="size-4" aria-hidden="true" />
              {t("generateButton")}
            </Button>
          </GenerateContentDialog>
        )}
      </PageHeader>

      <ContentSubnav active="hub" />

      <CatalystWorkspace />

      <DiscoveredConnectors kind="publishers" />

      {/* Companies still missing a Content department → one-click enable. */}
      {companiesWithout.length > 0 && (
        <Card className="mb-6 border-primary/30 bg-primary/5">
          <CardHeader>
            <CardTitle className="text-base">{t("enable.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="mb-3 text-sm text-muted-foreground">
              {t("enable.description")}
            </p>
            <ul className="flex flex-wrap gap-2">
              {companiesWithout.map((c) => (
                <li key={c.id}>
                  <ActionButton
                    action={enableContentDepartment}
                    fields={{ company_id: c.id }}
                    variant="outline"
                    size="sm"
                    successMessage={t("enable.added")}
                  >
                    <Plus className="size-4" aria-hidden="true" />
                    {t("enable.button", { company: c.name })}
                  </ActionButton>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {companiesWithContent.length > 0 && (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricTile
            label={tw(stats[0].key)}
            value={stats[0].value}
            icon={Clock3}
            detail={t("board")}
          />
          <MetricTile
            label={tw(stats[1].key)}
            value={stats[1].value}
            icon={Timer}
            tone="info"
            detail={t("helpers")}
          />
          <MetricTile
            label={tw(stats[2].key)}
            value={stats[2].value}
            icon={ListChecks}
            tone={stats[2].value > 0 ? "warning" : "neutral"}
            detail={t("publishingNote")}
          />
          <MetricTile
            label={tw(stats[3].key)}
            value={stats[3].value}
            icon={CheckCircle2}
            tone="success"
            detail={t("capabilities")}
          />
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* Generation capabilities. */}
          <ExecutiveSection icon={Wand2} title={t("capabilities")}>
            <Card>
              <CardContent className="p-5">
              {companiesWithContent.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("enable.description")}
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {CONTENT_TASK_TYPES.map((task) => (
                    <GenerateContentDialog
                      key={task.key}
                      companies={companiesWithContent}
                      defaultTaskKey={task.key}
                    >
                      <button
                        type="button"
                        className="group min-h-28 rounded-xl border bg-background p-4 text-left shadow-soft transition hover:border-primary/40 hover:bg-accent"
                      >
                        <span className="mb-3 flex size-9 items-center justify-center rounded-lg border bg-card text-primary transition group-hover:border-primary/30">
                          <Wand2 className="size-4" aria-hidden="true" />
                        </span>
                        <span className="block text-sm font-semibold">
                          {tt(`${task.key}.label`)}
                        </span>
                        <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                          {tt(`${task.key}.desc`)}
                        </span>
                      </button>
                    </GenerateContentDialog>
                  ))}
                </div>
              )}
              </CardContent>
            </Card>
          </ExecutiveSection>

          {/* Content work board. */}
          <ExecutiveSection icon={Clapperboard} title={t("board")}>
            <Card>
              <CardContent className="p-5">
              {work.length === 0 ? (
                <InlineEmpty icon={Clapperboard} message={t("noWork")} />
              ) : (
                <div className="space-y-5">
                  {WORK_STATUSES.filter((s) => work.some((w) => w.status === s)).map(
                    (s) => (
                      <section key={s} aria-label={tw(s)}>
                        <div className="mb-2 flex items-center justify-between gap-3">
                          <SignalPill tone={s === "completed" ? "success" : "neutral"}>
                            {tw(s)}
                          </SignalPill>
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {work.filter((w) => w.status === s).length}
                          </span>
                        </div>
                        <ExecutiveList>
                          {work
                            .filter((w) => w.status === s)
                            .map((w) => (
                              <li
                                key={w.id}
                                id={`item-${w.id}`}
                                className={cn(
                                  "flex scroll-mt-20 flex-col gap-3 p-4 transition-colors sm:flex-row sm:items-center sm:justify-between",
                                  w.id === highlightId &&
                                    "bg-primary/5 ring-2 ring-primary/30",
                                )}
                              >
                                <WorkDialog {...workDialogProps} workItem={w}>
                                  <button
                                    type="button"
                                    className="min-w-0 flex-1 rounded-md text-left outline-none transition hover:opacity-80 focus-visible:ring-2 focus-visible:ring-primary/40"
                                    aria-label={w.title}
                                  >
                                    <span className="flex flex-wrap items-center gap-2">
                                      <span className="truncate text-sm font-semibold">{w.title}</span>
                                      <Badge variant={priorityVariant[w.priority]} className="shrink-0">
                                        {tp(w.priority)}
                                      </Badge>
                                    </span>
                                    <span className="mt-1 block truncate text-xs text-muted-foreground">
                                      {companyName.get(w.company_id) ?? ""}
                                      {w.due_date ? ` · ${formatDate(w.due_date, locale)}` : ""}
                                    </span>
                                  </button>
                                </WorkDialog>
                                <WorkStatusSelect id={w.id} status={w.status} />
                              </li>
                            ))}
                        </ExecutiveList>
                      </section>
                    ),
                  )}
                </div>
              )}
              </CardContent>
            </Card>
          </ExecutiveSection>
        </div>

        <div className="space-y-6">
          {/* Helpers. */}
          <ExecutiveSection icon={Users} title={t("helpers")}>
            <Card>
              <CardContent className="p-5">
              {helpers.length === 0 ? (
                <InlineEmpty icon={Users} message={t("noHelpers")} />
              ) : (
                <ul className="space-y-2">
                  {contentDepts.map((d) => (
                    <li key={d.id}>
                      <Link
                        href={`/harmony/departments/${d.id}`}
                        className="flex items-center justify-between gap-3 rounded-xl border bg-background p-3 text-sm shadow-soft transition hover:border-primary/40 hover:bg-accent"
                      >
                        <span className="truncate">
                          {companyName.get(d.company_id) ?? d.name}
                        </span>
                        <Badge variant="outline" className="shrink-0">
                          {helpers.filter((h) => h.department_id === d.id).length}
                        </Badge>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-xs text-muted-foreground">{th("hint")}</p>
              </CardContent>
            </Card>
          </ExecutiveSection>

          {/* Future engines / integrations. */}
          <ExecutiveSection icon={Plug} title={t("engines")}>
            <Card>
              <CardContent className="space-y-4 p-5">
              {CONTENT_ENGINE_CATEGORIES.map((cat) => (
                <div key={cat}>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {te(cat)}
                  </h3>
                  <ul className="flex flex-wrap gap-2">
                    {contentEnginesByCategory(cat).map((e) => (
                      <li key={e.key}>
                        <Badge variant="outline" className="gap-1.5">
                          <ContentEngineIcon engineKey={e.key} className="size-3.5" />
                          {e.name}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              <p className="text-xs text-muted-foreground">{t("enginesHint")}</p>
              </CardContent>
            </Card>
          </ExecutiveSection>
        </div>
      </div>
    </>
  );
}
