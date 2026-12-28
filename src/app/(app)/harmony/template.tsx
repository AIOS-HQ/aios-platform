import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CreditCard } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/user";
import { currentUserIsAdmin } from "@/lib/auth/roles";
import {
  isCompanyGatedHarmonyPath,
  isCompanyWorkspacePath,
  isFounderHarmonyPath,
  isOperatorOnlyHarmonyPath,
} from "@/components/app/nav-config";
import { NoCompanyGate } from "@/components/harmony/no-company-gate";
import { OperatorOnlyGate } from "@/components/harmony/operator-only-gate";
import { resolvePrimaryCompanyId } from "@/lib/julius/wiring";
import {
  enforceHubAccess,
  getBillingNotice,
  hubForPath,
  isBillingActive,
  isEnforcementEnabled,
} from "@/lib/billing/enforce";

/**
 * Per-navigation Harmony hub template. Two responsibilities:
 *
 * 1. Founder OS gate — customers experience Harmony (the AI Chief of Staff) and
 *    never the Command Center / governance surfaces. Non-founders hitting a
 *    Founder OS route are routed to their Harmony home — except company-gated
 *    sections, where a user with no company instead gets an explicit
 *    "create a company first" panel (see NoCompanyGate). Always runs.
 * 2. Plan gating (PR #6) — applies billing hub access + a past-due notice. Inert
 *    while billing is dormant (Stripe not configured and enforcement off).
 */
export default async function HarmonyTemplate({
  children,
}: {
  children: React.ReactNode;
}) {
  const headerStore = await headers();
  const pathname = headerStore.get("x-pathname") ?? "";

  // (1) Founder OS gate — runs regardless of billing state.
  if (isFounderHarmonyPath(pathname) && !(await currentUserIsAdmin())) {
    // Company-gated sections (workforce, content, comms, …) are the customer's
    // company workspace. An account with NO company gets an explicit panel
    // naming the missing prerequisite (never a silent bounce); an account
    // WITH a company is let through to the workspace sections — owning a
    // deployed company is the only prerequisite, there is no hidden second
    // gate. Founder routes that are not company workspace (including the
    // platform-operator Developer Platform) keep the plain redirect, as do
    // routes with a genuine no-company equivalent (approvals/activity live
    // under /settings).
    if (isCompanyGatedHarmonyPath(pathname)) {
      // Operator-only sections (Developer Platform) stay admin-only even
      // for company owners — but say so explicitly instead of the silent
      // bounce to the personal dashboard this branch used to perform.
      if (isOperatorOnlyHarmonyPath(pathname)) {
        return <OperatorOnlyGate />;
      }
      const companyId = await resolvePrimaryCompanyId();
      if (companyId === null) {
        return <NoCompanyGate />;
      }
      if (!isCompanyWorkspacePath(pathname)) {
        redirect("/harmony/personal");
      }
      // Company owner on a workspace path: fall through to the billing gate
      // and render the section.
    } else {
      redirect("/harmony/personal");
    }
  }

  // (2) Fast path: do nothing further until billing is configured or enforced.
  if (!isEnforcementEnabled() && !isBillingActive()) {
    return <>{children}</>;
  }

  const user = await getCurrentUser();

  // May redirect to /pricing when enforcement is on and the plan is insufficient.
  await enforceHubAccess(hubForPath(pathname), user);

  const notice = await getBillingNotice(user);

  return (
    <>
      {notice === "past_due" ? <PastDueBanner /> : null}
      {children}
    </>
  );
}

async function PastDueBanner() {
  const t = await getTranslations("billing");
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
      <span className="flex items-center gap-2 text-foreground">
        <CreditCard className="size-4 text-warning" aria-hidden="true" />
        {t("pastDueNotice")}
      </span>
      <Link
        href="/settings"
        className="font-medium text-primary underline-offset-4 hover:underline"
      >
        {t("pastDueAction")}
      </Link>
    </div>
  );
}
