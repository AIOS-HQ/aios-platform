/**
 * Harmony Endpoint — operation catalog (single source of truth).
 *
 * Modeled on the connector capability registry (src/lib/integrations):
 * every operation is a declared capability with a mode and a risk class in
 * the platform's existing policy vocabulary (src/lib/agent/policy.ts).
 *
 * Two lanes share this catalog:
 *  - Diagnostics (Phase A): mode "read" / risk "routine" — materialize
 *    immediately through the governed dispatch path.
 *  - Remediations (Phase B, repair plan §3): mode "write" / risk
 *    "approval" — they NEVER materialize from a dispatch alone. They park
 *    in the approval_payloads spine and reach a device only after a human
 *    approval record, or under an exact standing pre-approval policy
 *    match (repair plan §4.4 + Founder Decision #2). Remediation is never
 *    autonomy-approved; that invariant is enforced in jobs.ts (a write
 *    operation cannot be created without an approval/policy release
 *    marker) and in dispatch.ts (the remediation branch).
 *
 * The catalog is CLOSED. A job carries only an operation id from this file
 * plus schema-validated params — there is no command, script, path, host or
 * process-name field anywhere in the protocol. Adding an operation is a
 * code change on both sides (this catalog + the agent's implementations).
 *
 * This module is shared by the platform (server) and the endpoint agent,
 * so it must stay free of server-only imports.
 */
import type { RiskClass } from "@/lib/integrations/connectors";

export type EndpointPlatform = "windows" | "macos" | "linux";

/** All v1 operations take no parameters. The type is deliberately empty. */
export type NoParams = Record<string, never>;

export type SystemHealthParams = NoParams;
export type StorageHealthParams = NoParams;
export type NetworkHealthParams = NoParams;
export type SoftwareHealthParams = NoParams;

/* Remediation params (repair plan §3). Cleanup, DNS repair and updates
 * take no parameters — their targets are catalog-fixed, exactly like the
 * diagnostics. The service restart takes ONLY an allowlist index: the
 * parameter names a position in SERVICE_RESTART_ALLOWLIST below, never a
 * service name, so a caller can never widen the operation to an arbitrary
 * service. */
export type DiskCleanupSafeParams = NoParams;
export type NetworkDnsRepairParams = NoParams;
export interface ServiceRestartAllowlistedParams {
  serviceIndex: number;
}
export type UpdatesApplyPendingParams = NoParams;

export interface EndpointOperationParamsMap {
  "system.health": SystemHealthParams;
  "storage.health": StorageHealthParams;
  "network.health": NetworkHealthParams;
  "software.health": SoftwareHealthParams;
  "disk.cleanup.safe": DiskCleanupSafeParams;
  "network.dns.repair": NetworkDnsRepairParams;
  "service.restart.allowlisted": ServiceRestartAllowlistedParams;
  "updates.apply.pending": UpdatesApplyPendingParams;
}

export type EndpointOperationId = keyof EndpointOperationParamsMap;

/* ------------------------------------------------------------------ */
/* Structured results                                                  */
/* ------------------------------------------------------------------ */

export interface SystemHealthResult {
  osName: string;
  osRelease: string;
  arch: string;
  uptimeSeconds: number;
  cpuCount: number;
  loadAverage1m: number;
  totalMemoryBytes: number;
  freeMemoryBytes: number;
}

export interface StorageVolumeResult {
  mount: string;
  totalBytes: number;
  freeBytes: number;
  usedPercent: number;
}

export interface StorageHealthResult {
  volumes: StorageVolumeResult[];
}

export interface NetworkHealthResult {
  interfacesUp: string[];
  dnsOk: boolean;
  dnsLatencyMs: number | null;
  httpsOk: boolean;
  httpsStatus: number | null;
  httpsLatencyMs: number | null;
  /** The catalog-fixed target that was checked. Never caller-supplied. */
  target: string;
}

export interface SoftwareHealthResult {
  agentRuntime: string;
  agentVersion: string;
  osPatchLevel: string | null;
  pendingUpdates: number | null;
}

export interface EndpointOperationResultMap {
  "system.health": SystemHealthResult;
  "storage.health": StorageHealthResult;
  "network.health": NetworkHealthResult;
  "software.health": SoftwareHealthResult;
  "disk.cleanup.safe": DiskCleanupSafeResult;
  "network.dns.repair": NetworkDnsRepairResult;
  "service.restart.allowlisted": ServiceRestartAllowlistedResult;
  "updates.apply.pending": UpdatesApplyPendingResult;
}

/** Fixed HTTPS target for network.health. Part of the catalog, not a param. */
export const NETWORK_HEALTH_TARGET = "https://aios-platform-omega.vercel.app";

/* ------------------------------------------------------------------ */
/* Remediation results (repair plan §2.2 step 6)                       */
/*                                                                     */
/* A remediation result always carries the post-fix verification       */
/* verdict and the before/after measurements: a fix whose verification */
/* fails is a FAILED job, never a completed one.                       */
/* ------------------------------------------------------------------ */

export interface RemediationVerification {
  /** The diagnostic re-run as the post-fix verification. */
  diagnosticOperation: string;
  passed: boolean;
  detail: string;
}

export interface DiskCleanupSafeResult {
  bytesFreed: number;
  freePercentBefore: number;
  freePercentAfter: number;
  verification: RemediationVerification;
}

export interface NetworkDnsRepairResult {
  /** DNS servers recorded before the repair (the rollback source). */
  previousDnsServers: string[];
  /** True when a failed verification triggered the automatic rollback. */
  rolledBack: boolean;
  verification: RemediationVerification;
}

export interface ServiceRestartAllowlistedResult {
  /** The allowlist entry id that was restarted (never a raw OS name). */
  serviceId: string;
  priorState: string;
  currentState: string;
  /** True when a failed verification returned the service to its prior state. */
  restoredToPriorState: boolean;
  verification: RemediationVerification;
}

export interface UpdatesApplyPendingResult {
  appliedCount: number;
  pendingBefore: number;
  pendingAfter: number;
  /** A reboot is never part of the job; it is reported, never performed. */
  rebootPending: boolean;
  osBuildBefore: string | null;
  osBuildAfter: string | null;
  verification: RemediationVerification;
}

/* ------------------------------------------------------------------ */
/* Service-restart allowlist (repair plan §3)                          */
/*                                                                     */
/* The restart parameter is an INDEX into this list. The list names    */
/* logical services; each platform maps the logical id to its own      */
/* facility inside the agent. macOS facilities were added 2026-12-30   */
/* on the Founder's order (§3.2 amendment): the agent's launchd         */
/* allowlist — org.cups.cupsd, com.apple.mDNSResponder,                */
/* com.apple.softwareupdated — restarted via launchctl kickstart in    */
/* the system domain (the agent refuses at pre-check when it is not    */
/* running as root).                                                   */
/* ------------------------------------------------------------------ */

export interface ServiceRestartAllowlistEntry {
  index: number;
  /** Logical service id the agent maps to the OS facility. */
  id: string;
  summary: string;
  /** Catalog-fixed OS facility per platform; null = not offered there. */
  facilities: Record<EndpointPlatform, string | null>;
}

export const SERVICE_RESTART_ALLOWLIST: ServiceRestartAllowlistEntry[] = [
  {
    index: 0,
    id: "print_spooler",
    summary: "Print spooler",
    facilities: { windows: "Spooler", macos: "org.cups.cupsd", linux: "cups.service" },
  },
  {
    index: 1,
    id: "os_update_service",
    summary: "OS update service",
    facilities: { windows: "wuauserv", macos: "com.apple.softwareupdated", linux: "packagekit.service" },
  },
  {
    index: 2,
    id: "dns_resolver",
    summary: "DNS resolver",
    facilities: { windows: "Dnscache", macos: "com.apple.mDNSResponder", linux: "systemd-resolved.service" },
  },
];

export function serviceRestartEntry(
  serviceIndex: number,
): ServiceRestartAllowlistEntry | undefined {
  return SERVICE_RESTART_ALLOWLIST.find((e) => e.index === serviceIndex);
}

/* ------------------------------------------------------------------ */
/* Catalog definitions                                                 */
/* ------------------------------------------------------------------ */

export interface EndpointOperationDef<P> {
  /** Stable id, e.g. "system.health". */
  id: EndpointOperationId;
  /** "read" = diagnostic; "write" = remediation (approval-gated, §3). */
  mode: "read" | "write";
  /**
   * Risk in the platform policy vocabulary. Diagnostics are "routine"
   * (read-only, autonomous-safe). Per the design invariant, every
   * remediation entry is "approval" (never "routine", never autonomy-
   * approved): it reaches a device only behind a human approval record
   * or an exact standing pre-approval policy match.
   */
  risk: RiskClass;
  summary: string;
  /** Expected wall-clock budget for the agent, in milliseconds. */
  expectedDurationMs: number;
  /** Runtime validator: narrows unknown input to the params type. */
  validateParams: (params: unknown) => params is P;
  /**
   * Remediation only (repair plan §3/§4.4): the operation MAY be named
   * by an enterprise pre-approval policy. This flag alone releases
   * nothing — a release additionally requires a stored, signed policy
   * record naming the operation (and, for the Founder's standing policy,
   * the hard code ceiling in remediation.ts).
   */
  preApprovalEligible?: boolean;
  /** Remediation only: the declared pre-check the agent runs first (§3). */
  preCheck?: string;
  /** Remediation only: the declared post-fix verification (§3). */
  verification?: string;
  /** Remediation only: the declared undo / rollback story (§3). */
  undo?: string;
}

/**
 * v1 params are empty objects. The validator REJECTS any key — unknown
 * keys are never silently ignored, so a param can never smuggle behavior
 * (a path, a host, a command) past the catalog.
 */
function validateNoParams(params: unknown): params is NoParams {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return false;
  }
  return Object.keys(params).length === 0;
}

/**
 * The restart validator accepts EXACTLY { serviceIndex: <allowlist
 * index> }. A free-form service name — or any extra key, a string index,
 * or an out-of-range index — fails validation, so the parameter can
 * never widen the operation beyond the catalog allowlist.
 */
function validateServiceRestartParams(
  params: unknown,
): params is ServiceRestartAllowlistedParams {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return false;
  }
  const keys = Object.keys(params);
  if (keys.length !== 1 || keys[0] !== "serviceIndex") return false;
  const index = (params as { serviceIndex: unknown }).serviceIndex;
  return (
    typeof index === "number" &&
    Number.isInteger(index) &&
    serviceRestartEntry(index) !== undefined
  );
}

function defineOperation<P>(def: EndpointOperationDef<P>): EndpointOperationDef<P> {
  return def;
}

export const ENDPOINT_OPERATIONS: {
  [K in EndpointOperationId]: EndpointOperationDef<EndpointOperationParamsMap[K]>;
} = {
  "system.health": defineOperation({
    id: "system.health",
    mode: "read",
    risk: "routine",
    summary: "OS, uptime, CPU load and memory pressure.",
    expectedDurationMs: 5_000,
    validateParams: validateNoParams,
  }),
  "storage.health": defineOperation({
    id: "storage.health",
    mode: "read",
    risk: "routine",
    summary: "Volume capacity and free space for the machine's fixed roots.",
    expectedDurationMs: 5_000,
    validateParams: validateNoParams,
  }),
  "network.health": defineOperation({
    id: "network.health",
    mode: "read",
    risk: "routine",
    summary:
      "Interface state, DNS resolution and HTTPS reachability against the catalog-fixed target.",
    expectedDurationMs: 15_000,
    validateParams: validateNoParams,
  }),
  "software.health": defineOperation({
    id: "software.health",
    mode: "read",
    risk: "routine",
    summary: "Agent/runtime versions and OS patch level where exposed without privilege.",
    expectedDurationMs: 10_000,
    validateParams: validateNoParams,
  }),

  /* ---------------------------------------------------------------- */
  /* Remediation catalog v1 (repair plan §3). Every entry is mode      */
  /* "write" / risk "approval" and declares its pre-check, post-fix    */
  /* verification and undo story, per the §3 rules. The never-in-v1    */
  /* list (§3.4) is excluded by construction: it is simply not here.   */
  /* ---------------------------------------------------------------- */

  "disk.cleanup.safe": defineOperation({
    id: "disk.cleanup.safe",
    mode: "write",
    risk: "approval",
    summary:
      "Delete only defined-disposable content (temp folders, update download caches, thumbnail/icon caches, package caches, bounded journal vacuum). Never Documents, Downloads, Desktop, or any application data.",
    expectedDurationMs: 120_000,
    validateParams: validateNoParams,
    // §3.1 table entry carries no pre-approval-eligible annotation, and
    // §4.4 names cleanup as not policy-eligible in v1. The Founder's
    // standing policy (Decision #2) is a separate governing record that
    // covers this operation for his own devices — see remediation.ts.
    preApprovalEligible: false,
    preCheck:
      "storage.health shows low free space AND the defined-disposable locations measure above the catalog floor.",
    verification:
      "Re-run storage.health; report bytes freed and the new free-space percentage.",
    undo:
      "Not byte-reversible — and does not need to be: the content is disposable by definition (the OS and apps regenerate it). Nothing of value is in scope.",
  }),
  "network.dns.repair": defineOperation({
    id: "network.dns.repair",
    mode: "write",
    risk: "approval",
    summary:
      "Record the machine's current DNS configuration, reset DNS to automatic (DHCP-provided / distribution default), and flush the resolver cache.",
    expectedDurationMs: 60_000,
    validateParams: validateNoParams,
    preApprovalEligible: true,
    preCheck:
      "network.health shows DNS resolution failing or materially degraded, AND the current DNS settings are captured successfully (no capture → no run). On an MDM-managed configuration the pre-check refuses instead of fighting the MDM.",
    verification:
      "Re-run network.health: DNS resolves, the HTTPS check passes, latency recorded.",
    undo:
      "Full: restore the recorded DNS servers exactly. A failed verification triggers the rollback automatically.",
  }),
  "service.restart.allowlisted": defineOperation({
    id: "service.restart.allowlisted",
    mode: "write",
    risk: "approval",
    summary:
      "Restart one service from the catalog allowlist (SERVICE_RESTART_ALLOWLIST), selected by allowlist index only — never a free-form service name.",
    expectedDurationMs: 60_000,
    validateParams: validateServiceRestartParams,
    preApprovalEligible: true,
    preCheck:
      "The allowlisted service is in a failed/stopped state OR the related diagnostic shows its symptom (e.g. update service stopped while updates are pending).",
    verification:
      "The service reports running; the related diagnostic is re-run (e.g. software.health sees the update service responsive).",
    undo:
      "State-based: if verification fails, the agent attempts to return the service to its recorded prior state and reports the outcome either way.",
  }),
  "updates.apply.pending": defineOperation({
    id: "updates.apply.pending",
    mode: "write",
    risk: "approval",
    summary:
      "Apply pending security and critical OS updates only — no feature upgrades, no driver updates, no major OS upgrades. A reboot is never part of this job: if one is needed the job completes as 'applied, reboot pending'.",
    expectedDurationMs: 900_000,
    validateParams: validateNoParams,
    // §3: higher scrutiny; NOT pre-approval eligible in v1, regardless
    // of any policy.
    preApprovalEligible: false,
    preCheck:
      "software.health shows pending security/critical updates; the machine is on AC power or battery above the catalog threshold; no update is already in progress.",
    verification:
      "Re-run software.health: pending security count reduced as expected; OS build recorded before/after.",
    undo:
      "Partial, stated honestly: some updates can be uninstalled through the OS mechanism, some cannot. Where uninstall is unsupported the fix is one-way, and the approver sees that before signing.",
  }),
};

export const ENDPOINT_OPERATION_IDS = Object.keys(
  ENDPOINT_OPERATIONS,
) as EndpointOperationId[];

/** Structural view used for untyped lookups (avoids variance casts). */
export interface EndpointOperationLookup {
  id: EndpointOperationId;
  mode: "read" | "write";
  risk: RiskClass;
  summary: string;
  preApprovalEligible?: boolean;
  preCheck?: string;
  verification?: string;
  undo?: string;
  validateParams: (params: unknown) => boolean;
}

export function getOperation(id: string): EndpointOperationLookup | undefined {
  if (!isCatalogOperation(id)) return undefined;
  return ENDPOINT_OPERATIONS[id];
}

export function isCatalogOperation(id: string): id is EndpointOperationId {
  return Object.prototype.hasOwnProperty.call(ENDPOINT_OPERATIONS, id);
}

export type ParamsValidation =
  | { ok: true }
  | { ok: false; error: string };

/** Validate params for an operation id. Unknown operation → not ok. */
export function validateOperationParams(
  operation: string,
  params: unknown,
): ParamsValidation {
  const def = getOperation(operation);
  if (!def) return { ok: false, error: `unknown_operation:${operation}` };
  if (!def.validateParams(params)) {
    return { ok: false, error: `invalid_params:${operation}` };
  }
  return { ok: true };
}
