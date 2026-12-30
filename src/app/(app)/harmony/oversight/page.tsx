import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  Eye,
  Gauge,
  Hammer,
  ListTodo,
  MessageSquare,
  Newspaper,
  Plane,
  ShieldCheck,
  Users,
} from "lucide-react";
import { requireUser } from "@/lib/auth/user";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import { getOversightSnapshot } from "@/lib/harmony/oversight/snapshot";
import { formatDate } from "@/lib/format";
import { PageHeader } from "@/components/shared/page-header";
import { StatTiles, type Stat } from "@/components/harmony/dashboard/stat-tiles";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("oversight");
  return { title: t("metaTitle") };
}

const toneBadge: Record<string, "warning" | "default" | "secondary"> = {
  attention: "warning",
  steady: "default",
  calm: "secondary",
};

const modeLabelKey: Record<string, string> = {
  off: "automations.modeOff",
  advisory: "automations.modeAdvisory",
  bounded: "automations.modeBounded",
};

/**
 * Harmony Oversight — the founder's live supervision center. Founder/authorized
 * manager only (gated by the /harmony layout: any non-customer /harmony path is
 * founder-only). Reads a grounded operational snapshot and links into the
 * existing surfaces (comms, approvals, autonomy, workforce, activity) — it owns
 * no duplicate state.
 */
export default async function OversightPage() {
  const t = await getTranslations("oversight");
  const locale = await getLocale();
  const user = await requireUser();
  const companyId = await resolvePrimaryCompanyId();
  const s = await getOversightSnapshot(user.id, companyId);

  const reasons: string[] = [];
  if (s.approvals.highRisk > 0)
    reasons.push(t("health.reasons.highRisk", { count: s.approvals.highRisk }));
  if (s.work.blocked > 0)
    reasons.push(t("health.reasons.blocked", { count: s.work.blocked }));
  if (s.approvals.pending > 0)
    reasons.push(t("health.reasons.pendingApprovals", { count: s.approvals.pending }));
  if (s.pendingHarmonyResponses > 0)
    reasons.push(t("health.reasons.heldResponses", { count: s.pendingHarmonyResponses }));

  const stats: Stat[] = [
    { key: "conversations", label: t("stat.conversations"), value: s.conversations.active, icon: MessageSquare, href: "/harmony/oversight/conversations" },
    { key: "approvals", label: t("stat.approvals"), value: s.approvals.pending, icon: ShieldCheck, href: "/harmony/approvals", emphasis: true },
    { key: "escalations", label: t("stat.escalations"), value: s.escalations.length, icon: AlertTriangle, emphasis: true },
    { key: "work", label: t("stat.work"), value: s.work.inProgress, icon: ListTodo, href: "/harmony/work-items" },
    { key: "specialists", label: t("stat.specialists"), value: s.workforce.active, icon: Users, href: "/harmony/workforce" },
  ];

  return (
    <>
      <PageHeader title={t("title")} description={t("subtitle")}>
        <Button asChild variant="outline">
          <Link href="/harmony/oversight/vacation">
            <Plane className="size-4" aria-hidden="true" />
            {t("vacation.title")}
          </Link>
        </Button>
      </PageHeader>

      {/* Harmony health / confidence summary — qualitative, grounded in the
          numbers shown below it (never a fabricated score). */}
      <Card className="mb-6">
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Eye className="size-4 text-primary" aria-hidden="true" />
              {t(`health.${s.health.tone}`)}
            </CardTitle>
            <Badge variant={toneBadge[s.health.tone]} className="shrink-0">
              {formatDate(s.generatedAt, locale)}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {s.health.tone === "attention" && reasons.length > 0 ? (
            <ul className="space-y-1 text-sm">
              {reasons.map((r, i) => (
                <li key={i} className="flex items-center gap-2 text-muted-foreground">
                  <AlertTriangle className="size-3.5 shrink-0 text-amber-500" aria-hidden="true" />
                  {r}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t(`health.${s.health.tone}Hint`)}</p>
          )}

          {s.health.hasData && s.health.stats && (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t("health.statsTitle")}
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {([
                  ["done", s.health.stats.done],
                  ["blocked", s.health.stats.blocked],
                  ["delegations", s.health.stats.delegations],
                  ["pendingApprovals", s.health.stats.pendingApprovals],
                  ["lessons", s.health.stats.lessons],
                ] as const).map(([key, value]) => (
                  <div key={key} className="rounded-lg border bg-card p-3">
                    <p className="text-lg font-semibold tabular-nums">{value}</p>
                    <p className="text-xs text-muted-foreground">{t(`health.stats.${key}`)}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <StatTiles stats={stats} />

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Live conversations */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <MessageSquare className="size-4 text-primary" aria-hidden="true" />
              {t("conversations.title")}
            </CardTitle>
            <CardDescription>{t("conversations.body")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline">{t("conversations.active", { count: s.conversations.active })}</Badge>
              <Badge variant="outline">{t("conversations.pending", { count: s.conversations.pending })}</Badge>
              {s.pendingHarmonyResponses > 0 && (
                <Badge variant="warning">{t("conversations.held", { count: s.pendingHarmonyResponses })}</Badge>
              )}
            </div>
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t("conversations.channels")}
              </p>
              {s.channels.kinds.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("conversations.noChannels")}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {s.channels.kinds.map((k) => (
                    <Badge key={k} variant="secondary">{k}</Badge>
                  ))}
                </div>
              )}
            </div>
            <Button asChild variant="outline" size="sm">
              <Link href="/harmony/oversight/conversations">
                {t("conversations.open")}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </Button>
          </CardContent>
        </Card>

        {/* Escalations */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="size-4 text-primary" aria-hidden="true" />
              {t("escalations.title")}
            </CardTitle>
            <CardDescription>{t("escalations.subtitle")}</CardDescription>
          </CardHeader>
          <CardContent>
            {s.escalations.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("escalations.none")}</p>
            ) : (
              <ul className="space-y-2">
                {s.escalations.slice(0, 6).map((e) => (
                  <li key={`${e.source}-${e.id}`} className="rounded-lg border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{e.title}</span>
                      <Badge variant={e.source === "approval" ? "warning" : "outline"} className="shrink-0">
                        {e.source === "approval" ? t("escalations.sourceApproval") : t("escalations.sourceWork")}
                      </Badge>
                    </div>
                    {e.detail && (
                      <p className="mt-1 truncate text-xs text-muted-foreground">{e.detail}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Current AI actions */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Activity className="size-4 text-primary" aria-hidden="true" />
              {t("actions.title")}
            </CardTitle>
            <CardDescription>{t("actions.subtitle")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {s.recentActions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("actions.none")}</p>
            ) : (
              <ul className="divide-y">
                {s.recentActions.slice(0, 6).map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-sm">{a.summary}</span>
                      <span className="text-xs text-muted-foreground">
                        {t(`actor.${a.actor}`)} · {formatDate(a.at, locale)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <Button asChild variant="outline" size="sm">
              <Link href="/harmony/activity">
                {t("actions.view")}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </Button>
          </CardContent>
        </Card>

        {/* Automations */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Gauge className="size-4 text-primary" aria-hidden="true" />
              {t("automations.title")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge variant={s.automations.active ? "success" : "secondary"}>
                {s.automations.active ? t("automations.active") : t("automations.paused")}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              {t("automations.mode")}: {t(modeLabelKey[s.automations.mode])}
            </p>
            {(s.automations.killSwitch || s.automations.lockdown) && (
              <div className="flex flex-wrap gap-2">
                {s.automations.killSwitch && (
                  <Badge variant="destructive">{t("automations.killSwitch")}</Badge>
                )}
                {s.automations.lockdown && (
                  <Badge variant="destructive">{t("automations.lockdown")}</Badge>
                )}
              </div>
            )}
            <Button asChild variant="outline" size="sm">
              <Link href="/harmony/autonomy">
                {t("automations.manage")}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </Button>
          </CardContent>
        </Card>

        {/* AI Workforce */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Bot className="size-4 text-primary" aria-hidden="true" />
              {t("workforce.title")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Badge variant="success">{t("workforce.active", { count: s.workforce.active })}</Badge>
              <Badge variant="outline">{t("workforce.paused", { count: s.workforce.paused })}</Badge>
              <Badge variant="secondary">{t("workforce.total", { count: s.workforce.total })}</Badge>
            </div>
            <Button asChild variant="outline" size="sm">
              <Link href="/harmony/workforce">
                {t("workforce.manage")}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </Button>
          </CardContent>
        </Card>

        {/* Mason autonomous runs (Round 18): derived from the execution
            ledger — running now, waiting on the Founder (approval pause
            or the merge gate), finished, and evidence-incomplete runs
            flagged rather than passed silently. */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Hammer className="size-4 text-primary" aria-hidden="true" />
              {t("mason.title")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline">{t("mason.running", { count: s.mason.running })}</Badge>
              {s.mason.waitingOnFounder > 0 && (
                <Badge variant="warning">{t("mason.waiting", { count: s.mason.waitingOnFounder })}</Badge>
              )}
              <Badge variant="secondary">{t("mason.finished", { count: s.mason.finished })}</Badge>
              {s.mason.evidenceIncomplete > 0 && (
                <Badge variant="destructive">
                  {t("mason.evidenceIncomplete", { count: s.mason.evidenceIncomplete })}
                </Badge>
              )}
            </div>
            {s.mason.runs.length > 0 && (
              <ul className="space-y-1 text-sm text-muted-foreground">
                {s.mason.runs.map((run) => (
                  <li key={run.executionId} className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs">{run.executionId}</span>
                    <span>
                      {run.waitingOnFounder
                        ? t("mason.runWaiting")
                        : run.finished
                          ? run.evidenceComplete === false
                            ? t("mason.runEvidenceIncomplete")
                            : t("mason.runFinished")
                          : t("mason.runRunning")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Mason daily digest (Round 20): the last 24 h plus the current
            open state, computed from the ledger and approval records —
            completed fixes with evidence links, in-flight runs, the
            Founder's waiting list, and escalations with the exact error
            text. The proactive section stays empty until Round 19. */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Newspaper className="size-4 text-primary" aria-hidden="true" />
              {t("masonDigest.title")}
            </CardTitle>
            <CardDescription>
              {t("masonDigest.window", { hours: s.masonDigest.window.hours })}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {(s.masonDigest.autonomy.killSwitch || s.masonDigest.autonomy.lockdown) && (
              <div className="flex flex-wrap gap-2">
                {s.masonDigest.autonomy.killSwitch && (
                  <Badge variant="destructive">{t("masonDigest.killSwitch")}</Badge>
                )}
                {s.masonDigest.autonomy.lockdown && (
                  <Badge variant="destructive">{t("masonDigest.lockdown")}</Badge>
                )}
              </div>
            )}

            <div className="space-y-1">
              <p className="text-sm font-medium">
                {t("masonDigest.completed")} · {s.masonDigest.counts.completed}
              </p>
              {s.masonDigest.completed.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("masonDigest.empty")}</p>
              ) : (
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {s.masonDigest.completed.map((fix) => (
                    <li key={fix.executionId} className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-xs">{fix.executionId}</span>
                      <span className="flex items-center gap-2">
                        {fix.evidence.pullRequestUrl && fix.evidence.pullRequestNumber !== null && (
                          <a
                            href={fix.evidence.pullRequestUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-primary underline-offset-2 hover:underline"
                          >
                            {t("masonDigest.viewPullRequest", { number: fix.evidence.pullRequestNumber })}
                          </a>
                        )}
                        {!fix.evidenceComplete && (
                          <Badge variant="destructive">{t("masonDigest.evidenceIncomplete")}</Badge>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-1">
              <p className="text-sm font-medium">
                {t("masonDigest.inFlight")} · {s.masonDigest.counts.inFlight}
              </p>
              {s.masonDigest.inFlight.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("masonDigest.empty")}</p>
              ) : (
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {s.masonDigest.inFlight.map((run) => (
                    <li key={run.executionId} className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs">{run.executionId}</span>
                        <span>{run.currentState}</span>
                      </div>
                      <div className="flex flex-wrap gap-x-3 text-xs">
                        <span>
                          {t("masonDigest.validationAttempts", {
                            used: run.validationAttemptsUsed,
                            total: run.validationAttemptsUsed + run.validationAttemptsRemaining,
                          })}
                        </span>
                        <span>
                          {t("masonDigest.ciAttempts", {
                            used: run.ciAttemptsUsed,
                            total: run.ciAttemptsUsed + run.ciAttemptsRemaining,
                          })}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-1">
              <p className="text-sm font-medium">
                {t("masonDigest.waiting")} · {s.masonDigest.counts.waitingOnFounder}
              </p>
              {s.masonDigest.waitingOnFounder.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("masonDigest.empty")}</p>
              ) : (
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {s.masonDigest.waitingOnFounder.map((item, index) =>
                    item.kind === "merge_gate" ? (
                      <li key={`merge-${item.executionId}`} className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs">{item.executionId}</span>
                        <span className="flex items-center gap-2">
                          {item.evidence.pullRequestUrl && item.evidence.pullRequestNumber !== null && (
                            <a
                              href={item.evidence.pullRequestUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-primary underline-offset-2 hover:underline"
                            >
                              {t("masonDigest.viewPullRequest", { number: item.evidence.pullRequestNumber })}
                            </a>
                          )}
                          <Badge variant="warning">{t("masonDigest.mergeGate")}</Badge>
                        </span>
                      </li>
                    ) : (
                      <li key={`approval-${item.approvalId ?? index}`} className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs">
                          {item.executionId ?? item.approvalId ?? ""}
                        </span>
                        <Badge variant="warning">
                          {t("masonDigest.approvalPending")}
                          {item.action ? `: ${item.action}` : ""}
                        </Badge>
                      </li>
                    ),
                  )}
                </ul>
              )}
            </div>

            <div className="space-y-1">
              <p className="text-sm font-medium">
                {t("masonDigest.escalations")} · {s.masonDigest.counts.escalations}
              </p>
              {s.masonDigest.escalations.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("masonDigest.empty")}</p>
              ) : (
                <ul className="space-y-2 text-sm text-muted-foreground">
                  {s.masonDigest.escalations.map((escalation) => (
                    <li key={escalation.executionId} className="space-y-0.5">
                      <span className="block truncate font-mono text-xs">{escalation.executionId}</span>
                      <span className="block break-words">{escalation.errorText}</span>
                      {escalation.fingerprint && (
                        <span className="block font-mono text-xs">{escalation.fingerprint}</span>
                      )}
                      {escalation.notAttempted && (
                        <span className="block text-xs">{escalation.notAttempted}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-1">
              <p className="text-sm font-medium">{t("masonDigest.proactive")}</p>
              <div className="flex flex-wrap gap-2">
                <Badge variant="outline">
                  {t("masonDigest.queuedIssues", { count: s.masonDigest.counts.queuedIssues })}
                </Badge>
                <Badge variant="outline">
                  {t("masonDigest.parkedFingerprints", { count: s.masonDigest.counts.parkedFingerprints })}
                </Badge>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Work & delegations */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ListTodo className="size-4 text-primary" aria-hidden="true" />
              {t("work.title")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline">{t("work.inProgress", { count: s.work.inProgress })}</Badge>
              <Badge variant="secondary">{t("work.delegations", { count: s.work.delegations })}</Badge>
              <Badge variant="outline">{t("work.pending", { count: s.work.pending })}</Badge>
              {s.work.blocked > 0 && (
                <Badge variant="warning">{t("work.blocked", { count: s.work.blocked })}</Badge>
              )}
            </div>
            <Button asChild variant="outline" size="sm">
              <Link href="/harmony/work-items">
                {t("work.manage")}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
