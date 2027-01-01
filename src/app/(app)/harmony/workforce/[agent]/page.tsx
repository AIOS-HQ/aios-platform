import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import {
  ArrowLeft,
  CheckCircle2,
  Lightbulb,
  MessageSquare,
  Target,
} from "lucide-react";
import { requireUser } from "@/lib/auth/user";
import { getAiosAgent } from "@/lib/workforce/registry";
import { certifyWorkforceAgent, type WorkforceCertificationStatus } from "@/lib/workforce/certification";
import { getAgentPersona } from "@/lib/workforce/agent-personas";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import { listAgentMessages } from "@/lib/harmony/agents/a2a";
import { isRetiredRuntimeStatusMessage, listChatMessages } from "@/lib/workforce/chat";
import { masonRuntimeHealth } from "@/lib/harmony/code/mason-production-runtime";
import { listObjectives } from "@/lib/workforce/objectives";
import { listWorkItems } from "@/lib/workforce/work-queue";
import { listRecommendations } from "@/lib/workforce/recommendations";
import { getWorkforceSummary, emptyAgentSummary } from "@/lib/workforce/summary";
import { formatDate } from "@/lib/format";
import { PageHeader } from "@/components/shared/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AgentChat } from "@/components/harmony/workforce/agent-chat";
import { AgentObjectives } from "@/components/harmony/workforce/agent-objectives";
import { AgentRecommendations } from "@/components/harmony/workforce/agent-recommendations";
import { AmbassadorCommsCard } from "@/components/harmony/workforce/ambassador-comms-card";
import { AgentGlyph } from "@/components/harmony/workforce/agent-glyph";
import { ExecutiveSection, MetricTile } from "@/components/shared/executive";

const ACTIVE = ["open", "delegated", "in_progress", "awaiting_approval"];

const CERT_VARIANT: Record<WorkforceCertificationStatus, "default" | "secondary" | "outline" | "destructive"> = {
  production_ready: "default",
  operational_with_approval: "secondary",
  partial: "secondary",
  advisory_only: "outline",
  configuration_required: "outline",
  blocked: "destructive",
  metadata_only: "outline",
  unsupported: "destructive",
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ agent: string }>;
}): Promise<Metadata> {
  const { agent } = await params;
  const def = getAiosAgent(agent);
  return { title: def ? `${def.name} — AIOS` : "AIOS" };
}

export default async function AgentProfilePage({
  params,
}: {
  params: Promise<{ agent: string }>;
}) {
  const { agent } = await params;
  const def = getAiosAgent(agent);
  const persona = getAgentPersona(agent);
  if (!def || !persona) notFound();

  const t = await getTranslations("workforce");
  const locale = await getLocale();
  const user = await requireUser();
  const companyId = await resolvePrimaryCompanyId();

  const [messages, chat, objectives, recommendations, work] = await Promise.all([
    companyId ? listAgentMessages(user.id, companyId, { agent, limit: 100 }) : Promise.resolve([]),
    listChatMessages(user.id, agent, 100),
    listObjectives(user.id, { companyId, agent }),
    listRecommendations(user.id, { companyId, agent, status: "open" }),
    listWorkItems(user.id, { companyId, agent }),
  ]);
  const certification = await certifyWorkforceAgent(def, { userId: user.id });
  // Live runtime status for Mason, from the same probe the Executive
  // runtime probes use — rendered next to the live certification so this
  // page never again presents frozen chat-era verdicts as current
  // status (audit remediation item 4).
  const masonHealth = agent === "mason" ? await masonRuntimeHealth(user.id) : null;
  const masonHealthCheckedAt = masonHealth
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date())
    : null;
  // Hide any surviving retired-format status rows at render time; the
  // purge migration removes them from storage.
  const visibleChat = chat.filter((m) => !isRetiredRuntimeStatusMessage(m.content));
  const summary = (await getWorkforceSummary(user.id, companyId))[agent] ?? emptyAgentSummary();

  const queuedWork = work.filter((w) => w.status === "proposed" || w.status === "approved").length;
  const openRecs = recommendations.length;
  const pendingApprovals = messages.filter(
    (m) => m.to_agent === agent && m.status === "awaiting_approval",
  ).length;

  const sent = messages.filter((m) => m.from_agent === agent).length;
  const received = messages.filter((m) => m.to_agent === agent).length;
  const tasksCompleted = messages.filter(
    (m) => (m.from_agent === agent || m.to_agent === agent) && m.status === "completed",
  ).length;
  const connected = new Set<string>();
  for (const m of messages) {
    if (m.from_agent === agent && m.to_agent !== agent) connected.add(m.to_agent);
    if (m.to_agent === agent && m.from_agent !== agent) connected.add(m.from_agent);
  }
  const inflight = messages.find((m) => m.to_agent === agent && ACTIVE.includes(m.status));
  const lastDone = messages.find(
    (m) => (m.from_agent === agent || m.to_agent === agent) && (m.status === "completed" || m.kind === "response"),
  );
  const lastActiveTs =
    [messages[0]?.created_at, chat[chat.length - 1]?.created_at].filter(Boolean).sort().reverse()[0] ?? null;
  const status = inflight
    ? inflight.status === "awaiting_approval"
      ? "awaiting"
      : "working"
    : summary.activeObjectives > 0 || summary.queuedWork > 0 || summary.openRecommendations > 0 || pendingApprovals > 0
      ? "ready"
    : messages.length > 0 || chat.length > 0
      ? "online"
      : "idle";
  const juliusReferenced = chat.reduce((n, m) => {
    const j = (m.refs as { julius?: unknown[] } | null)?.julius;
    return n + (Array.isArray(j) ? j.length : 0);
  }, 0);

  const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
    working: "default",
    awaiting: "destructive",
    ready: "secondary",
    online: "secondary",
    idle: "outline",
  };

  const stats: { label: string; value: number | string }[] = [
    { label: t("tasksCompleted"), value: tasksCompleted },
    { label: t("messagesSent"), value: sent },
    { label: t("messagesReceived"), value: received },
    { label: t("connectedAgents"), value: connected.size },
    { label: t("chatMessages"), value: chat.length },
    { label: t("juliusReferenced"), value: juliusReferenced },
  ];

  return (
    <>
      <PageHeader title={def.name} description={def.role}>
        <Button asChild variant="outline" size="sm">
          <Link href="/harmony/workforce">
            <ArrowLeft className="size-4" aria-hidden="true" />
            {t("backToWorkforce")}
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href={`/harmony/work?agent=${agent}`}>{t("workLink")}</Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href="/harmony/review">{t("reviewQueue")}</Link>
        </Button>
      </PageHeader>

      <div className="flex flex-col gap-6">
        {/* Identity + live status */}
        <Card className="overflow-hidden border-primary/20 glow-primary">
          <CardContent className="flex flex-col gap-4 bg-primary/5 p-5 sm:flex-row sm:items-center">
            <AgentGlyph agent={agent} size="xl" title={def.name} />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-lg font-semibold">{def.name}</span>
                <Badge variant={STATUS_VARIANT[status]}>{t(`status.${status}`)}</Badge>
                <Badge variant={CERT_VARIANT[certification.status]}>{certification.label}</Badge>
              </div>
              <p className="text-sm text-muted-foreground">{def.purpose}</p>
              <div className="flex flex-wrap gap-1 pt-1">
                {persona.focus.map((f) => (
                  <Badge key={f} variant="outline" className="text-[10px]">{f}</Badge>
                ))}
              </div>
              <div className="flex flex-wrap gap-1 pt-1">
                <Badge variant="outline" className="text-[10px]">{t("queuedWork", { n: queuedWork })}</Badge>
                <Badge variant="outline" className="text-[10px]">{t("openRecs", { n: openRecs })}</Badge>
                <Badge variant={pendingApprovals > 0 ? "default" : "outline"} className="text-[10px]">
                  {t("pendingApprovals", { n: pendingApprovals })}
                </Badge>
              </div>
              <div className="grid gap-1 pt-2 text-xs text-muted-foreground sm:grid-cols-2">
                <p>Julius access: {certification.juliusAccess.replace("_", " ")}</p>
                <p>Execution: {certification.contract.executionCapability.replace("_", " ")}</p>
                <p>Delegation: {certification.contract.delegationCapability.replace("_", " ")}</p>
                <p>Autonomy: {certification.contract.autonomyPolicy}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <ExecutiveSection title="Production certification">
          <Card>
            <CardContent className="grid gap-4 p-5 lg:grid-cols-3">
              <div>
                <p className="text-sm font-semibold">Runtime handlers</p>
                <ul className="mt-2 grid gap-1 text-xs text-muted-foreground">
                  {certification.contract.runtimeHandlers.map((handler) => (
                    <li key={handler}>- {handler}</li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="text-sm font-semibold">Connector readiness</p>
                <ul className="mt-2 grid gap-1 text-xs text-muted-foreground">
                  {certification.dependencyReadiness.length === 0 ? (
                    <li>- No external connector dependency.</li>
                  ) : certification.dependencyReadiness.map((dep) => (
                    <li key={dep.provider}>
                      - {dep.provider}: {dep.status.replace(/_/g, " ")}
                      {dep.missingCapabilities.length > 0 ? `; missing ${dep.missingCapabilities.join(", ")}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="text-sm font-semibold">Boundaries</p>
                <ul className="mt-2 grid gap-1 text-xs text-muted-foreground">
                  <li>- {certification.contract.approvalPolicy}</li>
                  {certification.contract.unsupportedCapabilities.slice(0, 4).map((capability) => (
                    <li key={capability}>- Unsupported: {capability}</li>
                  ))}
                </ul>
              </div>
              {certification.blockers.length > 0 ? (
                <div className="rounded-md border border-amber-300/40 bg-amber-100/40 p-3 text-xs text-amber-900 dark:bg-amber-950/20 dark:text-amber-200 lg:col-span-3">
                  {certification.blockers[0]}
                </div>
              ) : null}
              {masonHealth ? (
                <div className="rounded-md border bg-background/70 p-3 text-xs lg:col-span-3">
                  <p className="text-sm font-semibold">Live runtime status</p>
                  <ul className="mt-2 grid gap-1 text-muted-foreground">
                    <li>- Overall: {masonHealth.healthStatus.replace(/_/g, " ")}</li>
                    <li>- GitHub: {masonHealth.github ? "ready" : "not ready"}</li>
                    <li>
                      - Vercel: {masonHealth.vercel ? "ready" : "not ready"} — deployment{" "}
                      {masonHealth.vercelStatus} ({masonHealth.vercelEvidenceTier.replace(/_/g, " ")})
                    </li>
                    <li>- Checked: {masonHealthCheckedAt} (live at page load, from masonRuntimeHealth — the same probe the Executive probes use)</li>
                  </ul>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </ExecutiveSection>

        {/* Ambassador's Business Communications profile (renders for Ambassador only). */}
        <AmbassadorCommsCard agentKey={agent} userId={user.id} />

        <div className="grid gap-3 sm:grid-cols-3">
          <MetricTile
            label={t("currentTask")}
            value={inflight?.subject ?? t("none")}
            icon={Target}
            tone={inflight ? "info" : "neutral"}
            valueClassName="text-sm leading-6"
          />
          <MetricTile
            label={t("lastAction")}
            value={lastDone?.subject ?? t("none")}
            icon={CheckCircle2}
            tone={lastDone ? "success" : "neutral"}
            valueClassName="text-sm leading-6"
          />
          <MetricTile
            label={t("lastActive")}
            value={lastActiveTs ? formatDate(lastActiveTs, locale) : t("none")}
            icon={MessageSquare}
            valueClassName="text-sm leading-6"
          />
        </div>

        {/* Metrics */}
        <ExecutiveSection title={t("metrics")}>
          <Card>
            <CardContent className="grid gap-3 p-5 sm:grid-cols-3">
            {stats.map((s) => (
              <div key={s.label} className="rounded-xl border bg-background p-4 shadow-[var(--shadow-soft)]">
                <p className="text-2xl font-semibold tabular-nums">{s.value}</p>
                <p className="text-xs text-muted-foreground">{s.label}</p>
              </div>
            ))}
            </CardContent>
          </Card>
        </ExecutiveSection>

        {/* Objectives */}
        <ExecutiveSection
          icon={Target}
          title={t("objectives")}
          description={t("objectivesHint")}
        >
          <Card>
            <CardContent className="p-5">
            <AgentObjectives
              agent={agent}
              objectives={objectives.map((o) => ({
                id: o.id,
                title: o.title,
                status: o.status,
                priority: o.priority,
                origin: o.origin,
                progress: o.progress,
              }))}
            />
            </CardContent>
          </Card>
        </ExecutiveSection>

        {/* Recommendations */}
        <ExecutiveSection
          icon={Lightbulb}
          title={t("recommendations")}
          description={t("recommendationsHint")}
        >
          <Card>
            <CardContent className="p-5">
            <AgentRecommendations
              recommendations={recommendations.map((r) => ({
                id: r.id,
                agent: r.agent,
                agentName: def.name,
                title: r.title,
                detail: r.detail,
                rationale: r.rationale,
                status: r.status,
              }))}
            />
            </CardContent>
          </Card>
        </ExecutiveSection>

        {/* Chat */}
        <ExecutiveSection
          icon={MessageSquare}
          title={t("chatWith", { name: def.name })}
          description={t("chatHint")}
        >
          <Card>
            <CardContent className="p-5">
            <AgentChat
              agent={agent}
              agentName={def.name}
              messages={visibleChat.map((m) => ({ id: m.id, role: m.role, content: m.content }))}
            />
            </CardContent>
          </Card>
        </ExecutiveSection>
      </div>
    </>
  );
}
