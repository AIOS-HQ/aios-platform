import "server-only";

import { createClient } from "@/lib/supabase/server";
import { createWorkforceClient } from "@/lib/event-mesh/workforce-client";

/**
 * Bounded Autonomy engine (server-only). Pure decision logic + state loaders +
 * audit writer. This module NEVER performs external/risky actions itself — it
 * only DECIDES (and records) what may happen. The six restricted categories and
 * HIGH/CRITICAL risk always require founder approval, enforced here in code on
 * top of the DB policy rows. Defaults are behaviour-neutral (mode 'off').
 */

export const ACTION_CATEGORIES = [
  "financial",
  "code",
  "security",
  "architecture",
  "publishing",
  "destructive",
  "operational",
  "communications",
  "research",
] as const;
export type ActionCategory = (typeof ACTION_CATEGORIES)[number];

/** Categories that ALWAYS require founder approval — never auto-executed. */
export const RESTRICTED_CATEGORIES: readonly ActionCategory[] = [
  "financial",
  "code",
  "security",
  "architecture",
  "publishing",
  "destructive",
];

export function isRestrictedCategory(c: string): boolean {
  return (RESTRICTED_CATEGORIES as readonly string[]).includes(c);
}

export const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];
export type AutonomyMode = "off" | "advisory" | "bounded";
export type Threshold = "none" | "low" | "medium";
export type AutonomyDecision =
  | "auto_executed"
  | "notified"
  | "pending_approval"
  | "denied"
  | "kill_switch"
  | "lockdown";

const RISK_RANK: Record<RiskLevel, number> = { low: 1, medium: 2, high: 3, critical: 4 };
const THRESHOLD_RANK: Record<Threshold, number> = { none: 0, low: 1, medium: 2 };
const MODE_RANK: Record<AutonomyMode, number> = { off: 0, advisory: 1, bounded: 2 };

export interface AutonomyGlobal {
  mode: AutonomyMode;
  kill_switch: boolean;
  lockdown: boolean;
  auto_execute_threshold: Threshold;
  max_actions_per_hour: number;
  max_delegation_depth: number;
  require_audit: boolean;
  notify_on_medium: boolean;
  /**
   * Round 19 (§3.3): Mason's proactive daily cap. Optional because the
   * column arrives by migration (20261230000000) — until it exists the
   * field is absent from the row and the proactive reader applies the
   * design default (5). Read it through `getMasonProactiveDailyCap`,
   * never from this cast.
   */
  proactive_daily_cap?: number | null;
}

export interface AutonomyAgentSetting {
  agent: string;
  mode: AutonomyMode;
  auto_execute_threshold: Threshold | null;
  max_delegation_depth: number | null;
  daily_action_limit: number;
  monthly_action_limit: number;
}

export interface CategoryPolicy {
  category: ActionCategory;
  auto_allowed: boolean;
  requires_approval: boolean;
  max_risk: Threshold;
}

export const DEFAULT_GLOBAL: AutonomyGlobal = {
  mode: "off",
  kill_switch: false,
  lockdown: false,
  auto_execute_threshold: "none",
  max_actions_per_hour: 0,
  max_delegation_depth: 1,
  require_audit: true,
  notify_on_medium: true,
};

/** Resolve a risk level: explicit column wins, else derive from legacy `risk`. */
export function deriveRiskLevel(risk: string, riskLevel?: string | null): RiskLevel {
  if (riskLevel && (RISK_LEVELS as readonly string[]).includes(riskLevel)) return riskLevel as RiskLevel;
  if (risk === "destructive") return "critical";
  if (risk === "approval") return "high";
  return "low";
}

export interface AutonomyState {
  global: AutonomyGlobal;
  agents: Record<string, AutonomyAgentSetting>;
  categories: Record<string, CategoryPolicy>;
}

export async function getAutonomyState(userId: string): Promise<AutonomyState> {
  if (!userId) return { global: DEFAULT_GLOBAL, agents: {}, categories: {} };
  const supabase = await createWorkforceClient();
  const [g, s, c] = await Promise.all([
    supabase.from("agent_autonomy_global").select("*").eq("user_id", userId).maybeSingle(),
    supabase.from("agent_autonomy_settings").select("*").eq("user_id", userId),
    supabase.from("agent_autonomy_categories").select("*").eq("user_id", userId),
  ]);
  const global = (g.data as AutonomyGlobal | null) ?? DEFAULT_GLOBAL;
  const agents: Record<string, AutonomyAgentSetting> = {};
  for (const row of (s.data as AutonomyAgentSetting[] | null) ?? []) agents[row.agent] = row;
  const categories: Record<string, CategoryPolicy> = {};
  for (const row of (c.data as CategoryPolicy[] | null) ?? []) categories[row.category] = row;
  return { global, agents, categories };
}

export interface EvalInput {
  category: ActionCategory;
  riskLevel: RiskLevel;
  global: AutonomyGlobal;
  agent?: AutonomyAgentSetting | null;
  categoryPolicy?: CategoryPolicy | null;
}
export interface EvalResult {
  decision: AutonomyDecision;
  reason: string;
}

/**
 * The core decision function. Evaluates BOTH risk level and category against the
 * global + per-agent + category policy. Never returns auto_executed for a
 * restricted category or HIGH/CRITICAL risk.
 */
export function evaluate(input: EvalInput): EvalResult {
  const { category, riskLevel, global, agent, categoryPolicy } = input;

  if (global.kill_switch) return { decision: "kill_switch", reason: "Global kill switch is engaged." };
  if (global.lockdown) return { decision: "lockdown", reason: "Founder lockdown is active." };

  // Effective mode = the MORE RESTRICTIVE of global and per-agent.
  const mode: AutonomyMode = agent
    ? MODE_RANK[agent.mode] <= MODE_RANK[global.mode]
      ? agent.mode
      : global.mode
    : global.mode;

  if (mode === "off") return { decision: "denied", reason: "Autonomy is off." };
  if (mode === "advisory") return { decision: "pending_approval", reason: "Advisory mode — founder approval required." };
  if (global.max_actions_per_hour <= 0)
    return { decision: "pending_approval", reason: "No hourly autonomy budget configured." };

  // bounded mode — hard invariants first
  if (isRestrictedCategory(category))
    return { decision: "pending_approval", reason: `Restricted category '${category}' always requires approval.` };
  if (riskLevel === "high" || riskLevel === "critical")
    return { decision: "pending_approval", reason: `${riskLevel.toUpperCase()} risk always requires approval.` };
  if (!categoryPolicy || !categoryPolicy.auto_allowed || categoryPolicy.requires_approval)
    return { decision: "pending_approval", reason: `Category '${category}' is not opened for autonomy.` };

  // Effective threshold = the lowest of global / agent / category.max_risk.
  const agentThreshold = agent?.auto_execute_threshold ?? global.auto_execute_threshold;
  const effThresholdRank = Math.min(
    THRESHOLD_RANK[global.auto_execute_threshold],
    THRESHOLD_RANK[agentThreshold],
    THRESHOLD_RANK[categoryPolicy.max_risk],
  );
  if (effThresholdRank === 0) return { decision: "pending_approval", reason: "Auto-execute threshold is none." };
  if (RISK_RANK[riskLevel] > effThresholdRank)
    return { decision: "pending_approval", reason: `Risk '${riskLevel}' exceeds the auto-execute threshold.` };

  // Budgets: 0 = blocked. (Actual burn vs limit is enforced at apply time.)
  if (!agent || agent.daily_action_limit <= 0 || agent.monthly_action_limit <= 0)
    return { decision: "pending_approval", reason: "No autonomy budget configured for this agent." };

  if (riskLevel === "medium" && global.notify_on_medium)
    return { decision: "notified", reason: "Auto-executed with notification (medium risk)." };
  return { decision: "auto_executed", reason: "Within autonomy policy." };
}

export async function recordAutonomyDecision(params: {
  userId: string;
  companyId: string | null;
  agent: string;
  action: string;
  category: ActionCategory | null;
  riskLevel: RiskLevel | null;
  decision: AutonomyDecision;
  detail?: string;
  refType?: string;
  refId?: string;
}): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.from("agent_autonomy_audit").insert({
    user_id: params.userId,
    company_id: params.companyId,
    agent: params.agent,
    action: params.action.slice(0, 300),
    category: params.category,
    risk_level: params.riskLevel,
    decision: params.decision,
    detail: params.detail?.slice(0, 2000) ?? null,
    ref_type: params.refType ?? null,
    ref_id: params.refId ?? null,
  });
  if (error) console.error("[workforce/autonomy] audit", error.message);
}

/**
 * Mason kill-switch gate (Round 16, 2026-12-29). The workforce kill switch
 * and lockdown live in `agent_autonomy_global`, but until this round nothing
 * on Mason's execution path consulted them. `assertMasonExecutionAllowed`
 * is the ONE shared check every Mason checkpoint calls (handler entry,
 * worker dispatch, approval resumption, closed-loop attempts, production
 * runtime readiness) so the brake cannot be present in one route and
 * missing in another.
 *
 * Fail-closed: the gate refuses whenever the switch state cannot be
 * determined — the client cannot be built, the query errors, a present
 * row's switch fields are not booleans (malformed), OR the row is missing
 * entirely. The missing-row case was the one exception until the
 * Divergence Round (2026-12-31, audit D-2): an absent row resolved as
 * allowed via DEFAULT_GLOBAL, which contradicted design §1.4 ("if the
 * state cannot be loaded, mutation is treated as halted"). A missing row
 * means the state cannot be loaded, so it now fails closed like every
 * other undeterminable state. (`getAutonomyState` still maps an absent
 * row to DEFAULT_GLOBAL for display/settings purposes — only this
 * execution gate treats absence as unavailable.)
 */
export type MasonExecutionGate =
  | { allowed: true }
  | {
      allowed: false;
      /** The autonomy-audit decision recorded for this halt. */
      decision: "kill_switch" | "lockdown";
      /** Stable machine reason naming why execution is halted. */
      reason:
        | "workforce_kill_switch_engaged"
        | "workforce_lockdown_active"
        | "workforce_kill_switch_state_unavailable";
      /** "engaged" = the switch/lockdown is on; "state_unavailable" = the
       * state could not be determined and the gate failed closed. */
      cause: "engaged" | "state_unavailable";
    };

export async function assertMasonExecutionAllowed(userId: string): Promise<MasonExecutionGate> {
  const unavailable: MasonExecutionGate = {
    allowed: false,
    decision: "kill_switch",
    reason: "workforce_kill_switch_state_unavailable",
    cause: "state_unavailable",
  };
  if (!userId) return unavailable;

  let row: { kill_switch: unknown; lockdown: unknown } | null;
  try {
    const supabase = await createWorkforceClient();
    const { data, error } = await supabase
      .from("agent_autonomy_global")
      .select("kill_switch, lockdown")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      console.error("[workforce/autonomy] mason gate read", error.message);
      return unavailable;
    }
    row = (data as { kill_switch: unknown; lockdown: unknown } | null) ?? null;
  } catch (err) {
    console.error(
      "[workforce/autonomy] mason gate read failed",
      err instanceof Error ? err.message : String(err),
    );
    return unavailable;
  }

  // No row: the switch state cannot be loaded, so the gate fails closed
  // (Divergence Round, audit D-2 — design §1.4 governs over the old
  // DEFAULT_GLOBAL default this check used to inherit).
  if (!row) {
    console.error("[workforce/autonomy] mason gate missing autonomy row for user", userId);
    return unavailable;
  }
  if (typeof row.kill_switch !== "boolean" || typeof row.lockdown !== "boolean") {
    console.error("[workforce/autonomy] mason gate malformed row for user", userId);
    return unavailable;
  }
  if (row.kill_switch) {
    return {
      allowed: false,
      decision: "kill_switch",
      reason: "workforce_kill_switch_engaged",
      cause: "engaged",
    };
  }
  if (row.lockdown) {
    return {
      allowed: false,
      decision: "lockdown",
      reason: "workforce_lockdown_active",
      cause: "engaged",
    };
  }
  return { allowed: true };
}

/**
 * Record a kill-switch halt in the autonomy audit (decision kill_switch /
 * lockdown, per the gate). Best-effort by design — like the Mason ledger,
 * a failed audit write must never mask or replace the halt itself — so
 * this never throws; the caller's own blocked record (execution_result /
 * ledger event / dispatch outcome) is the record of record.
 */
export async function recordMasonExecutionHalt(params: {
  userId: string;
  companyId: string | null;
  action: string;
  gate: Extract<MasonExecutionGate, { allowed: false }>;
}): Promise<void> {
  try {
    await recordAutonomyDecision({
      userId: params.userId,
      companyId: params.companyId,
      agent: "mason",
      action: params.action,
      category: "code",
      riskLevel: null,
      decision: params.gate.decision,
      detail: `${params.gate.reason} (${params.gate.cause})`,
      refType: "mason_execution_gate",
    });
  } catch (err) {
    console.error(
      "[workforce/autonomy] mason halt audit failed",
      err instanceof Error ? err.message : String(err),
    );
  }
}

export interface AutonomyAuditRow {
  id: string;
  agent: string;
  action: string;
  category: string | null;
  risk_level: string | null;
  decision: AutonomyDecision;
  detail: string | null;
  created_at: string;
}

export async function listAutonomyAudit(userId: string, limit = 100): Promise<AutonomyAuditRow[]> {
  if (!userId) return [];
  const supabase = await createWorkforceClient();
  const { data, error } = await supabase
    .from("agent_autonomy_audit")
    .select("id, agent, action, category, risk_level, decision, detail, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("[workforce/autonomy] listAudit", error.message);
    return [];
  }
  return (data as AutonomyAuditRow[] | null) ?? [];
}
