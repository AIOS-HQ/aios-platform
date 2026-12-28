import { Sidebar } from "./sidebar";
import { MobileNav } from "./mobile-nav";
import { UserMenu } from "./user-menu";
import { CompanySwitcher } from "@/components/harmony/os/company-switcher";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";

/** Authenticated application chrome: sidebar + top bar + content region. */
export function AppShell({
  name,
  email,
  initials,
  profilePhotoUrl,
  companies,
  activeCompanyId = null,
  isFounder = false,
  pendingApprovals = 0,
  unreadLifeOperatorMessages = 0,
  riskCount = 0,
  stalledWork = 0,
  opsCount = 0,
  children,
}: {
  name: string;
  email: string;
  initials: string;
  profilePhotoUrl?: string | null;
  companies: { id: string; name: string; slug: string }[];
  /** Durable switcher selection (aios_active_company cookie), if any. */
  activeCompanyId?: string | null;
  /** Founder/admin: unlocks the Founder OS nav. */
  isFounder?: boolean;
  /** Pending approvals count → rendered as a nav badge on Approvals. */
  pendingApprovals?: number;
  unreadLifeOperatorMessages?: number;
  /** High-risk actions awaiting approval → risk badge on the Auditor nav item. */
  riskCount?: number;
  /** Blocked/stalled work items → bottleneck badge on the Work nav item. */
  stalledWork?: number;
  /** Unresolved operational errors → badge on the Operations nav item. */
  opsCount?: number;
  children: React.ReactNode;
}) {
  const navBadges: Record<string, number> = {};

  if (pendingApprovals > 0) {
    navBadges["/harmony/approvals"] = pendingApprovals;
  }

  if (unreadLifeOperatorMessages > 0) {
    navBadges["/harmony/operator"] = unreadLifeOperatorMessages;
  }

  if (riskCount > 0) {
    navBadges["/settings/auditor"] = riskCount;
  }

  if (stalledWork > 0) {
    navBadges["/harmony/work"] = stalledWork;
  }

  if (opsCount > 0) {
    navBadges["/harmony/operations"] = opsCount;
  }

  return (
    <div
      className="app-executive relative flex min-h-dvh overflow-x-clip bg-background text-foreground"
      data-audience={isFounder ? "founder" : "customer"}
    >
      <div className="app-executive__grid" aria-hidden="true" />
      <div className="app-executive__glow app-executive__glow--top" aria-hidden="true" />
      <div className="app-executive__glow app-executive__glow--floor" aria-hidden="true" />
      <Sidebar badges={navBadges} isFounder={isFounder} hasCompany={companies.length > 0} />
      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <header className="app-topbar sticky top-0 z-30 flex h-16 items-center gap-2 border-b px-4 sm:px-6">
          <MobileNav badges={navBadges} isFounder={isFounder} hasCompany={companies.length > 0} />
          {/* The company switcher is every user's path to their companies and
              to creating a new one — not founder-only chrome. Its data
              (the user's own companies) is loaded for all users in the layout. */}
          <CompanySwitcher companies={companies} selectedCompanyId={activeCompanyId} />
          <div className="flex-1" />
          <div className="hidden sm:block">
            <LocaleSwitcher />
          </div>
          <ThemeToggle />
          <UserMenu
            name={name}
            email={email}
            initials={initials}
            imageUrl={profilePhotoUrl}
          />
        </header>
        <main id="main-content" className="app-main flex-1 px-3 py-4 sm:px-5 sm:py-6 lg:px-7">
          <div className="app-content-surface mx-auto min-h-[calc(100dvh-7rem)] w-full max-w-[92rem] rounded-[1.25rem] border p-4 sm:p-6 lg:p-7">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
