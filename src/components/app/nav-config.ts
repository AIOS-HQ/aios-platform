import {
  Activity,
  AlertTriangle,
  Boxes,
  BrainCircuit,
  Building2,
  Clapperboard,
  Code2,
  CreditCard,
  Eye,
  Gauge,
  LayoutDashboard,
  Lightbulb,
  ListChecks,
  ListTodo,
  MessageSquare,
  MonitorCheck,
  Share2,
  Plug,
  Settings,
  ShieldCheck,
  Sparkles,
  StickyNote,
  Target,
  Users,
  type LucideIcon,
} from "lucide-react";

/**
 * Icon registry. Nav items reference an icon by STRING KEY (not the component)
 * so the config can be passed from a Server Component (Sidebar) to a Client
 * Component (NavLink) without sending a function across the boundary. The key
 * is resolved back to its component inside the client NavLink.
 */
export const NAV_ICONS = {
  Activity,
  AlertTriangle,
  Boxes,
  BrainCircuit,
  Building2,
  Clapperboard,
  Code2,
  CreditCard,
  Eye,
  Gauge,
  LayoutDashboard,
  Lightbulb,
  ListChecks,
  ListTodo,
  MessageSquare,
  MonitorCheck,
  Share2,
  Plug,
  Settings,
  ShieldCheck,
  Sparkles,
  StickyNote,
  Target,
  Users,
} satisfies Record<string, LucideIcon>;

export type NavIconKey = keyof typeof NAV_ICONS;

export type NavItem = {
  href: string;
  /** Key under the `nav` translation namespace. */
  labelKey: string;
  /** Icon key resolved via NAV_ICONS inside the client NavLink. */
  icon: NavIconKey;
  /** Match the active state exactly (no prefix match). */
  exact?: boolean;
};

/**
 * Who a nav section is for.
 * - "founder": the Founder OS / Command Center — workforce, autonomy, review,
 *   approvals, comms, content, integrations, code, outcomes, etc. Visible only
 *   to founders/admins.
 * - "customer": the customer's own surfaces (guided setup, tasks, goals, notes).
 *   Visible only to non-founder customers. Founders reach the same capabilities
 *   by asking Harmony (the single operational interface), so these are
 *   intentionally absent from the founder sidebar.
 * - "all": Harmony herself, the Dashboard (the executive/home surface), and
 *   settings — shown to every authenticated user, founders included.
 *
 * Founder-only operational routes that used to live in the founder sidebar
 * (Briefing, Objectives, Operations, Work Management) are no longer listed in
 * any section: they remain founder-gated, reachable routes (so nothing is
 * removed) and are surfaced inside the Harmony workspace, which is now the
 * founder's single operational interface. "One Harmony. One conversation. One
 * operating system."
 */
export type NavAudience = "all" | "founder" | "customer";

export type NavSection = {
  /** Optional key under `nav.sections`; omit for an unlabeled group. */
  titleKey?: string;
  /** Audience gate (default "all"). */
  audience?: NavAudience;
  items: NavItem[];
};

/**
 * Application navigation. The founder navigation philosophy: Harmony is the
 * first operational entry, the Dashboard is the executive home, and the Command
 * Center is the operational workspace — in that order. Harmony (operator) and
 * the Dashboard are audience "all" and sit at the top for everyone. The
 * "command" group is the Founder OS (audience "founder"). The "personal" group
 * is the customer's own surfaces (audience "customer"); founders don't see
 * those in the sidebar because they ask Harmony for today's briefing,
 * objectives, operational status, work management, tasks, goals, and notes
 * instead — the Harmony workspace surfaces all of it. Briefing / Objectives /
 * Operations / Work Management are deliberately not listed (founder-reachable
 * routes consolidated into Harmony).
 *
 * The Marketplace is a shared destination: founders reach it from the Command
 * Center group, and customers from the "aios" platform group — both link to the
 * SAME /harmony/marketplace page (its presence in a non-founder section also
 * makes the route reachable for customers via CUSTOMER_HARMONY_PREFIXES).
 */
export const navSections: NavSection[] = [
  {
    titleKey: "primary",
    audience: "all",
    items: [
      { href: "/harmony/operator", labelKey: "operator", icon: "Sparkles" },
      { href: "/harmony/personal", labelKey: "dashboard", icon: "LayoutDashboard" },
    ],
  },
  {
    titleKey: "command",
    audience: "founder",
    items: [
      { href: "/harmony", labelKey: "commandCenter", icon: "LayoutDashboard", exact: true },
      { href: "/harmony/oversight", labelKey: "oversight", icon: "Eye" },
      { href: "/harmony/executive", labelKey: "executive", icon: "Gauge" },
      { href: "/harmony/workforce", labelKey: "workforce", icon: "Users" },
      { href: "/harmony/companies", labelKey: "companies", icon: "Building2" },
      { href: "/harmony/marketplace", labelKey: "marketplace", icon: "Boxes" },
      { href: "/harmony/review", labelKey: "review", icon: "ListTodo" },
      { href: "/harmony/autonomy", labelKey: "autonomy", icon: "Sparkles" },
      { href: "/harmony/approvals", labelKey: "approvals", icon: "ShieldCheck" },
      { href: "/settings/auditor", labelKey: "auditor", icon: "Gauge" },
      { href: "/harmony/activity", labelKey: "activity", icon: "Activity" },
      { href: "/harmony/comms", labelKey: "comms", icon: "MessageSquare" },
      { href: "/harmony/content", labelKey: "content", icon: "Clapperboard" },
      { href: "/harmony/social", labelKey: "social", icon: "Share2" },
      { href: "/harmony/endpoint", labelKey: "endpoint", icon: "MonitorCheck" },
      { href: "/harmony/integrations", labelKey: "integrations", icon: "Plug" },
      { href: "/harmony/code", labelKey: "code", icon: "Code2" },
      { href: "/harmony/outcomes", labelKey: "outcomes", icon: "Building2" },
      { href: "/settings/branding", labelKey: "branding", icon: "Building2" },
    ],
  },
  {
    titleKey: "personal",
    audience: "customer",
    items: [
      { href: "/harmony/onboarding", labelKey: "onboarding", icon: "Sparkles" },
      { href: "/harmony/tasks", labelKey: "tasks", icon: "ListTodo" },
      { href: "/harmony/goals", labelKey: "goals", icon: "Target" },
      { href: "/harmony/notes", labelKey: "notes", icon: "StickyNote" },
    ],
  },
  {
    titleKey: "aios",
    audience: "customer",
    items: [
      { href: "/harmony/marketplace", labelKey: "marketplace", icon: "Boxes" },
      { href: "/settings/memory", labelKey: "brain", icon: "BrainCircuit" },
      { href: "/settings/learning", labelKey: "learning", icon: "Lightbulb" },
      { href: "/settings/activity", labelKey: "activity", icon: "Activity" },
      { href: "/settings/approvals", labelKey: "approvalCenter", icon: "ShieldCheck" },
      { href: "/settings/integrations", labelKey: "integrations", icon: "Plug" },
      { href: "/settings/connections", labelKey: "connections", icon: "Plug" },
      { href: "/settings/diagnostics", labelKey: "diagnostics", icon: "AlertTriangle" },
    ],
  },
  {
    titleKey: "account",
    audience: "all",
    items: [
      { href: "/settings/billing", labelKey: "planBilling", icon: "CreditCard" },
      { href: "/settings", labelKey: "settings", icon: "Settings", exact: true },
    ],
  },
];

/**
 * Sections visible to the given audience. Founders see "all" + "founder" (never
 * the customer-only tool pages); customers see "all" + "customer" (never the
 * Founder OS). Sections with no explicit audience default to "all".
 *
 * A customer who owns a company additionally gets the Business section (their
 * company workspace). It is deliberately NOT part of `navSections`: its hrefs
 * must not flow into CUSTOMER_HARMONY_PREFIXES — those routes stay behind the
 * Harmony template's company gate, which renders them only for company owners.
 */
export function sectionsForAudience(isFounder: boolean, hasCompany = false): NavSection[] {
  const sections = navSections.filter((s) => {
    const audience = s.audience ?? "all";
    if (audience === "all") return true;
    return isFounder ? audience === "founder" : audience === "customer";
  });
  if (!isFounder && hasCompany) {
    const primaryIdx = sections.findIndex((s) => s.titleKey === "primary");
    const insertAt = primaryIdx >= 0 ? primaryIdx + 1 : 0;
    return [
      ...sections.slice(0, insertAt),
      COMPANY_WORKSPACE_SECTION,
      ...sections.slice(insertAt),
    ];
  }
  return sections;
}

/**
 * The company workspace as a customer sees it once they own a company: their
 * companies, the AI workforce, and the company-scoped operating sections.
 * Mirrors the routes the Harmony template opens for company owners
 * (COMPANY_WORKSPACE_PREFIXES) plus the Companies page itself.
 */
export const COMPANY_WORKSPACE_SECTION: NavSection = {
  titleKey: "business",
  audience: "customer",
  items: [
    { href: "/harmony/companies", labelKey: "companies", icon: "Building2" },
    { href: "/harmony/workforce", labelKey: "workforce", icon: "Users" },
    { href: "/harmony/content", labelKey: "content", icon: "Clapperboard" },
    { href: "/harmony/comms", labelKey: "comms", icon: "MessageSquare" },
    { href: "/harmony/social", labelKey: "social", icon: "Share2" },
    { href: "/harmony/endpoint", labelKey: "endpoint", icon: "MonitorCheck" },
    { href: "/harmony/autonomy", labelKey: "autonomy", icon: "Sparkles" },
    { href: "/harmony/code", labelKey: "code", icon: "Code2" },
    { href: "/harmony/oversight", labelKey: "oversight", icon: "Eye" },
    { href: "/harmony/briefing", labelKey: "briefing", icon: "ListChecks" },
    { href: "/harmony/executive", labelKey: "executive", icon: "Gauge" },
  ],
};

export function isNavItemActive(pathname: string, item: NavItem): boolean {
  const current = normalizeNavPathname(pathname);
  const destination = normalizeNavPathname(item.href);
  return item.exact
    ? current === destination
    : current === destination || current.startsWith(`${destination}/`);
}

/**
 * App Router pathnames do not include query/hash values, but direct loads and
 * proxies may preserve a trailing slash. Normalize both inputs so desktop,
 * mobile, back/forward, and rapid navigation resolve one deterministic item.
 */
export function normalizeNavPathname(pathname: string): string {
  const path = pathname.split(/[?#]/, 1)[0] || "/";
  if (path === "/") return path;
  return path.replace(/\/+$/, "");
}

/**
 * Legacy customer routes that no longer appear in the nav but must remain
 * reachable by customers so their server-side redirects to the unified Harmony
 * experience run (instead of being bounced by the Founder OS gate).
 */
const LEGACY_CUSTOMER_REDIRECTS = ["/harmony/advisor", "/harmony/brain"];

/**
 * Company creation + management routes. These are not sidebar items, but they
 * are the ONLY path by which a customer creates their first company (the
 * Company Builder and the Companies page with its create dialog) and manages
 * the companies they own. They must stay customer-reachable: gating them
 * behind the Founder OS made company creation impossible for new accounts —
 * every other company-scoped surface (workforce, marketplace installs, …)
 * depends on a company existing.
 */
const COMPANY_CREATION_PREFIXES = ["/harmony/build", "/harmony/companies"];

/**
 * Customer-experience path prefixes under /harmony — derived from the
 * non-founder nav sections ("all" + "customer", the single source of truth)
 * plus legacy redirect routes and the company creation/management routes.
 * Used to gate founder routes: any /harmony path NOT listed here is treated
 * as founder-only.
 */
export const CUSTOMER_HARMONY_PREFIXES: string[] = [
  ...navSections
    .filter((s) => (s.audience ?? "all") !== "founder")
    .flatMap((s) => s.items.map((i) => i.href))
    .filter((href) => href.startsWith("/harmony/")),
  ...LEGACY_CUSTOMER_REDIRECTS,
  ...COMPANY_CREATION_PREFIXES,
];

/**
 * True when `pathname` is a Founder OS route under /harmony (i.e. NOT part of the
 * customer experience). The /harmony index itself is founder (the Command
 * Center); customers are routed to their Harmony home instead. Unknown /harmony
 * subpaths default to founder (default-deny) so new founder routes stay private.
 * Founder-only operational routes that were removed from the sidebar (briefing,
 * objectives, operations, work, work-items) are not customer prefixes, so they
 * stay founder-reachable here while no longer cluttering the sidebar.
 */
export function isFounderHarmonyPath(pathname: string): boolean {
  if (!pathname.startsWith("/harmony")) return false;
  const isCustomer = CUSTOMER_HARMONY_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
  return !isCustomer;
}

/**
 * Founder OS sections whose content is entirely company-scoped: the AI
 * workforce, content, comms, social, autonomy, Mason's code room, developer,
 * executive, oversight, and the briefing. For an account with NO company these
 * have nothing to show, so instead of silently bouncing the user to the
 * personal dashboard (which reads as "the product is empty"), the Harmony
 * template renders an explicit "create a company first" panel pointing at the
 * Company Builder. Sections with a genuine no-company equivalent (e.g.
 * approvals → /settings/approvals, activity → /settings/activity) are NOT
 * listed here and keep the plain redirect.
 */
export const COMPANY_GATED_HARMONY_PREFIXES: readonly string[] = [
  "/harmony/workforce",
  "/harmony/content",
  "/harmony/comms",
  "/harmony/social",
  "/harmony/autonomy",
  "/harmony/code",
  "/harmony/developer",
  "/harmony/executive",
  "/harmony/oversight",
  "/harmony/briefing",
];

export function isCompanyGatedHarmonyPath(pathname: string): boolean {
  return COMPANY_GATED_HARMONY_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

/**
 * The subset of company-gated sections that ARE the customer's company
 * workspace: once the account owns a company, the Harmony template lets the
 * owner through to these (the pages are company-scoped and resolve the
 * owner's primary company). `/harmony/developer` is excluded — it is the
 * platform operator's connector-configuration surface and stays admin-only
 * by its own design.
 */
export const COMPANY_WORKSPACE_PREFIXES: readonly string[] = [
  "/harmony/workforce",
  "/harmony/content",
  "/harmony/comms",
  "/harmony/social",
  "/harmony/autonomy",
  "/harmony/code",
  "/harmony/executive",
  "/harmony/oversight",
  "/harmony/briefing",
];

export function isCompanyWorkspacePath(pathname: string): boolean {
  return COMPANY_WORKSPACE_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

/**
 * Sections that stay platform-operator-only even for company owners (the
 * Developer Platform: connector credentials + integration plumbing for the
 * whole deployment). They are company-GATED (a no-company account gets the
 * gate treatment, not the product surface) but never company-WORKSPACE. The
 * Harmony template renders an explicit operator-only panel for them instead
 * of silently redirecting — access itself does not change.
 */
export const OPERATOR_ONLY_HARMONY_PREFIXES: readonly string[] = [
  "/harmony/developer",
];

export function isOperatorOnlyHarmonyPath(pathname: string): boolean {
  return OPERATOR_ONLY_HARMONY_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}
