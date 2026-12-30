/**
 * Official AIOS Workforce Registry — code source of truth (mirrors WORKFORCE.md).
 *
 * AIOS and AirBid are SEPARATE companies. AirBid agent names are reserved and
 * must never be used for AIOS agents (see AIRBID_RESERVED_NAMES + the guards).
 *
 * Julius is NOT an agent — it is the AIOS organizational brain (see
 * src/lib/julius). Atlas is its primary curator/steward.
 *
 * Pure + dependency-free + client-safe. No secrets, no DB. This formalizes the
 * named workforce in code; Mason is the Founder-only engineering specialist for
 * AIOS itself, while per-company department helpers live in
 * src/lib/harmony/os/catalog.ts.
 */

// AirBid names live in a SEPARATE registry; AIOS imports them only to block them.
import { AIRBID_RESERVED_NAMES, isReservedAirbidName } from "@/lib/workforce/airbid";

export { AIRBID_RESERVED_NAMES, isReservedAirbidName };

/** Machine-readable version of the canonical named-workforce registry. */
export const AIOS_WORKFORCE_REGISTRY_VERSION = "2.1" as const;

export type AiosAgentKey =
  | "harmony"
  | "auditor"
  | "mason"
  | "catalyst"
  | "ambassador"
  | "atlas"
  | "pulse"
  | "horizon"
  | "aegis"
  | "ledger";

/** Julius access level for an agent. `steward` = primary curator (Atlas). */
export type JuliusAccess = "read" | "read_write" | "steward";

export interface AiosAgent {
  key: AiosAgentKey;
  name: string;
  role: string;
  purpose: string;
  responsibilities: string[];
  julius: JuliusAccess;
  /** Prior codename in WORKFORCE.md v1.0, when the directive renamed the agent. */
  aka?: string;
}

export const AIOS_WORKFORCE: readonly AiosAgent[] = [
  {
    key: "harmony",
    name: "Harmony",
    role: "Chief Operating Intelligence",
    purpose: "Coordinate the AIOS workforce.",
    responsibilities: [
      "Task routing",
      "Prioritization",
      "Approval routing",
      "Workforce coordination",
      "Founder alignment",
      "Company oversight",
    ],
    julius: "read_write",
  },
  {
    key: "auditor",
    name: "Auditor",
    role: "Internal Auditor & System Inspector",
    aka: "Verity",
    purpose: "Continuously inspect AIOS health.",
    responsibilities: [
      "Code, repository, and Supabase audits",
      "Deployment validation",
      "Integration and security checks",
      "Operational reports",
    ],
    julius: "read_write",
  },
  {
    key: "mason",
    name: "Mason",
    role: "Founder Native Chief Software Engineer",
    purpose:
      "Build and improve AIOS itself through safe engineering execution before and after launch.",
    responsibilities: [
      "Repository inspection and implementation planning",
      "Feature and bug-fix implementation on isolated branches",
      "Pull request preparation with clear validation notes",
      "Coordination with QA, Testing, Deployment, Auditor, and Pulse before release",
      "Preview-first delivery through branch, PR, Vercel preview, and founder approval gates",
      "No direct production editing or merge without explicit approval",
    ],
    julius: "read_write",
  },
  {
    key: "catalyst",
    name: "Catalyst",
    role: "Content & Growth",
    purpose: "Support marketing and growth.",
    responsibilities: [
      "Content generation",
      "Blog and social drafts",
      "Campaign planning",
      "Growth experimentation",
    ],
    julius: "read_write",
  },
  {
    key: "ambassador",
    name: "Ambassador",
    role: "Business Communications & Relations",
    aka: "Signal",
    purpose:
      "Harmony's customer-facing communications expert and virtual receptionist — owns every channel.",
    responsibilities: [
      "Customer conversations across every channel (WhatsApp, web chat, email, LinkedIn, Messenger, Instagram)",
      "Virtual receptionist: greet, qualify, route, and follow up",
      "Answer common questions from company knowledge",
      "Reply to low-risk messages autonomously; route high-risk to approval",
      "Message routing, triage, and notifications",
      "Publishing coordination",
    ],
    julius: "read_write",
  },
  {
    key: "atlas",
    name: "Atlas",
    role: "Knowledge Intelligence",
    purpose: "Maintain organizational memory and knowledge; steward Julius.",
    responsibilities: [
      "Documentation",
      "Knowledge management",
      "Founder context preservation",
      "Decision history",
      "Julius curation and stewardship",
    ],
    julius: "steward",
  },
  {
    key: "pulse",
    name: "Pulse",
    role: "System Monitoring",
    purpose: "Monitor operational health.",
    responsibilities: [
      "Application, deployment, and database monitoring",
      "Usage monitoring",
      "Alert generation",
    ],
    julius: "read_write",
  },
  {
    key: "horizon",
    name: "Horizon",
    role: "Strategy & Planning",
    purpose: "Support long-term planning.",
    responsibilities: [
      "Roadmaps",
      "Strategic planning",
      "Scenario analysis",
      "Goal tracking",
    ],
    julius: "read_write",
  },
  {
    key: "aegis",
    name: "Aegis",
    role: "Security & Risk",
    purpose: "Protect the platform.",
    responsibilities: [
      "Risk monitoring",
      "Security and permission reviews",
      "Credential safety",
      "Threat identification",
    ],
    julius: "read_write",
  },
  {
    key: "ledger",
    name: "Ledger",
    role: "Records & Compliance",
    purpose: "Maintain operational records.",
    responsibilities: [
      "Approval records",
      "Audit trails",
      "Activity history",
      "Compliance tracking",
    ],
    julius: "read_write",
  },
] as const;

/** Founder-only named workforce members are never subscriber-facing entitlements. */
export const FOUNDER_ONLY_AGENT_KEYS: readonly AiosAgentKey[] = ["mason"];

export function isFounderOnlyAgent(key: string): boolean {
  return FOUNDER_ONLY_AGENT_KEYS.includes(key as AiosAgentKey);
}

/* ------------------------------------------------------------------ */
/* Pseudo-agents — dispatch routing targets, NOT workforce personas.   */
/*                                                                     */
/* A pseudo-agent exists so the governed dispatch fabric               */
/* (sendAgentMessage → event mesh → workforce handlers) can address a  */
/* platform subsystem that is not an agent: it has no chat, no         */
/* persona, no Julius memory of its own, and no authority. It is       */
/* deliberately kept OUT of AIOS_WORKFORCE, so it never appears in     */
/* workforce directories, chat pickers, persona/icon maps, or the      */
/* workforce certification sweep — those surfaces are for named        */
/* agents. getAiosAgent() resolves pseudo-agents so send-side          */
/* validation and mesh routing accept the key; consumers that need     */
/* the named workforce only should iterate AIOS_WORKFORCE.             */
/* ------------------------------------------------------------------ */

/** Harmony Endpoint bridge target (Mason + Endpoint repair plan §2.1). */
export const ENDPOINT_AGENT_KEY = "endpoint";

export const AIOS_PSEUDO_AGENTS: readonly AiosAgent[] = [
  {
    // The key is a routing target, not an AiosAgentKey: it is cast here,
    // in exactly one place, so the descriptor can ride the AiosAgent
    // shape the dispatch fabric already understands.
    key: ENDPOINT_AGENT_KEY as AiosAgentKey,
    name: "Endpoint",
    role: "Harmony Endpoint dispatch target (pseudo-agent)",
    purpose:
      "Route governed diagnostic requests to enrolled computers (Harmony Endpoint). Not a persona: no chat, no memory, no authority of its own.",
    responsibilities: [
      "Validate diagnostic requests against the endpoint operation catalog",
      "Materialize endpoint jobs for tenant-owned devices",
      "Refuse remediation requests (Phase B builds the approval lifecycle)",
    ],
    julius: "read",
  },
];

export function isPseudoAgentKey(key: string): boolean {
  return AIOS_PSEUDO_AGENTS.some((a) => a.key === key);
}

/**
 * Harmony is the AI Chief of Staff — the customer-facing coordinator, NOT a peer
 * specialist. These helpers let the UI present the hierarchy (Harmony above the
 * specialists who work for it) instead of a flat list of equals. `AIOS_WORKFORCE`
 * is left intact for existing consumers.
 */
export const HARMONY_KEY: AiosAgentKey = "harmony";

export function getHarmony(): AiosAgent {
  return AIOS_WORKFORCE.find((a) => a.key === HARMONY_KEY)!;
}

/** The specialist workforce that works FOR Harmony (everyone except Harmony). */
export const WORKFORCE_SPECIALISTS: readonly AiosAgent[] = AIOS_WORKFORCE.filter(
  (a) => a.key !== HARMONY_KEY,
);

/** Julius — the AIOS organizational brain. NOT an agent. */
export const JULIUS = {
  name: "Julius",
  role: "AIOS Organizational Brain",
  isAgent: false,
  steward: "atlas" as AiosAgentKey,
  responsibilities: [
    "organizational memory",
    "historical context",
    "objectives",
    "company knowledge",
    "decisions",
    "documents",
    "activities",
    "relationships between agents",
    "long-term continuity",
  ],
} as const;

export function getAiosAgent(key: string): AiosAgent | undefined {
  return (
    AIOS_WORKFORCE.find((a) => a.key === key) ??
    AIOS_PSEUDO_AGENTS.find((a) => a.key === key)
  );
}

export function isAiosAgentName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return AIOS_WORKFORCE.some((a) => a.name.toLowerCase() === n || a.key === n);
}

/**
 * Connectors each AIOS agent is wired to use, keyed by connector id (see
 * src/lib/integrations/connectors). Surfaces connector awareness in the Founder
 * Command Center. Mason is founder-only and uses GitHub/Vercel through PR-only
 * execution boundaries. Catalyst drives content/growth (LinkedIn). Ambassador is
 * the Business Communications specialist and covers every customer channel — each
 * works automatically once connected once in the Integration Center. Website
 * chat is built in (no connector); SMS and Voice are on the roadmap.
 */
export const AGENT_CONNECTORS: Partial<Record<AiosAgentKey, string[]>> = {
  mason: ["github", "vercel"],
  catalyst: ["linkedin", "x", "youtube"],
  ambassador: ["whatsapp", "gmail", "outlook", "messenger", "instagram", "linkedin", "slack"],
};

export function getAgentConnectors(key: string): string[] {
  return AGENT_CONNECTORS[key as AiosAgentKey] ?? [];
}
