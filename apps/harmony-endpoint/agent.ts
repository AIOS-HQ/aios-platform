/**
 * Harmony Endpoint — agent prototype (TypeScript / tsx).
 *
 * Runs on an enrolled computer. Polls the platform's device API, executes
 * ALLOWLISTED catalog operations locally, and posts structured results.
 *
 * Security invariants (design doc §1/§4):
 *  - The agent NEVER executes a command string received from the server.
 *    A job carries only an operation id + validated params; the agent maps
 *    the id to its own built-in implementation below.
 *  - Implementations use Node/OS APIs and fixed-argument execFile calls
 *    with hardcoded arguments only.
 *  - The only credential the agent holds is its per-device token, stored
 *    in a local file with 0600 permissions.
 *
 * Production packaging decision (Go binary) is documented in the design
 * doc §9.1 — this prototype reuses the shared catalog types instead.
 *
 * Config (env):
 *  AIOS_ENDPOINT_URL             platform base URL (required)
 *  AIOS_ENROLLMENT_CODE          one-time code (first run only)
 *  AIOS_ENDPOINT_CREDENTIAL_FILE credential file path
 *                                (default ~/.harmony-endpoint/credential.json)
 *  AIOS_ENDPOINT_POLL_MS         poll interval for the loop (default 30000)
 *
 * Run (repo convention for tsx entry points, cf. worker:event-mesh):
 *  NODE_OPTIONS=--conditions=react-server npx tsx apps/harmony-endpoint/agent.ts
 */
import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { chmod, mkdir, readFile, statfs, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  NETWORK_HEALTH_TARGET,
  validateOperationParams,
  type EndpointOperationId,
  type EndpointPlatform,
  type NetworkHealthResult,
  type SoftwareHealthResult,
  type StorageHealthResult,
  type SystemHealthResult,
} from "@/lib/endpoint/catalog";

const execFileAsync = promisify(execFile);

export const AGENT_VERSION = "0.1.0-prototype";

/* ------------------------------------------------------------------ */
/* Diagnostics — the agent-side allowlist.                             */
/* Each implementation is fixed code keyed by operation id. Nothing    */
/* in a job payload can alter what these functions do.                 */
/* ------------------------------------------------------------------ */

async function systemHealth(): Promise<SystemHealthResult> {
  return {
    osName: os.type(),
    osRelease: os.release(),
    arch: os.arch(),
    uptimeSeconds: Math.floor(os.uptime()),
    cpuCount: os.cpus().length,
    loadAverage1m: os.loadavg()[0],
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
  };
}

async function storageHealth(): Promise<StorageHealthResult> {
  const roots = os.platform() === "win32" ? ["C:\\"] : ["/"];
  const volumes = [];
  for (const mount of roots) {
    const s = await statfs(mount);
    const totalBytes = s.blocks * s.bsize;
    const freeBytes = s.bfree * s.bsize;
    volumes.push({
      mount,
      totalBytes,
      freeBytes,
      usedPercent:
        totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10 : 0,
    });
  }
  return { volumes };
}

async function networkHealth(): Promise<NetworkHealthResult> {
  const target = NETWORK_HEALTH_TARGET;
  const interfacesUp = Object.entries(os.networkInterfaces())
    .filter(([, addrs]) => (addrs ?? []).some((a) => !a.internal))
    .map(([name]) => name)
    .sort();

  let dnsOk = false;
  let dnsLatencyMs: number | null = null;
  const dnsStart = performance.now();
  try {
    await lookup(new URL(target).hostname);
    dnsOk = true;
    dnsLatencyMs = Math.round(performance.now() - dnsStart);
  } catch {
    dnsOk = false;
  }

  let httpsOk = false;
  let httpsStatus: number | null = null;
  let httpsLatencyMs: number | null = null;
  const httpsStart = performance.now();
  try {
    const res = await fetch(target, {
      method: "GET",
      signal: AbortSignal.timeout(10_000),
    });
    httpsStatus = res.status;
    httpsOk = true;
    httpsLatencyMs = Math.round(performance.now() - httpsStart);
    await res.arrayBuffer().catch(() => undefined);
  } catch {
    httpsOk = false;
  }

  return { interfacesUp, dnsOk, dnsLatencyMs, httpsOk, httpsStatus, httpsLatencyMs, target };
}

async function softwareHealth(): Promise<SoftwareHealthResult> {
  let osPatchLevel: string | null = null;
  let pendingUpdates: number | null = null;
  const platform = os.platform();
  try {
    if (platform === "linux") {
      const osRelease = await readFile("/etc/os-release", "utf8").catch(() => "");
      const pretty = osRelease.match(/^PRETTY_NAME="?([^"\n]+)"?/m);
      osPatchLevel = pretty ? pretty[1] : os.release();
      try {
        // Fixed binary, fixed arguments — an allowlisted read-only probe.
        const { stdout } = await execFileAsync("apt", ["list", "--upgradable"], {
          timeout: 20_000,
        });
        const lines = stdout.split("\n").filter((l) => l.includes("/"));
        pendingUpdates = lines.length;
      } catch {
        pendingUpdates = null; // apt not present / not permitted: unknown, not zero.
      }
    } else if (platform === "darwin") {
      const { stdout } = await execFileAsync("sw_vers", ["-productVersion"], {
        timeout: 5_000,
      });
      osPatchLevel = stdout.trim() || null;
    } else {
      osPatchLevel = os.release();
    }
  } catch {
    osPatchLevel = null;
  }
  return {
    agentRuntime: `node ${process.versions.node}`,
    agentVersion: AGENT_VERSION,
    osPatchLevel,
    pendingUpdates,
  };
}

// This TypeScript prototype implements the four read-only diagnostics
// only. The remediation operations (repair plan §3) are implemented by
// the production agent; a remediation job reaching this prototype is
// refused agent-side below (unknown_operation_on_agent) — the same
// defense-in-depth refusal any unimplemented operation gets.
const IMPLEMENTATIONS: Partial<Record<EndpointOperationId, () => Promise<unknown>>> = {
  "system.health": systemHealth,
  "storage.health": storageHealth,
  "network.health": networkHealth,
  "software.health": softwareHealth,
};

/* ------------------------------------------------------------------ */
/* Platform client                                                     */
/* ------------------------------------------------------------------ */

export interface AgentConfig {
  baseUrl: string;
  enrollmentCode?: string;
  credentialFile: string;
}

export interface DeviceCredential {
  deviceId: string;
  token: string;
}

export interface PolledJob {
  id: string;
  operation: string;
  params: Record<string, unknown>;
}

function platformOf(): EndpointPlatform {
  const p = os.platform();
  if (p === "win32") return "windows";
  if (p === "darwin") return "macos";
  return "linux";
}

export function configFromEnv(): AgentConfig {
  const baseUrl = process.env.AIOS_ENDPOINT_URL;
  if (!baseUrl) throw new Error("AIOS_ENDPOINT_URL is required");
  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    enrollmentCode: process.env.AIOS_ENROLLMENT_CODE,
    credentialFile:
      process.env.AIOS_ENDPOINT_CREDENTIAL_FILE ??
      path.join(os.homedir(), ".harmony-endpoint", "credential.json"),
  };
}

async function loadCredential(file: string): Promise<DeviceCredential | null> {
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as Partial<DeviceCredential>;
    if (typeof parsed.deviceId === "string" && typeof parsed.token === "string") {
      return { deviceId: parsed.deviceId, token: parsed.token };
    }
    return null;
  } catch {
    return null;
  }
}

async function saveCredential(file: string, cred: DeviceCredential): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(cred, null, 2), { mode: 0o600 });
  await chmod(file, 0o600).catch(() => undefined);
}

export async function ensureEnrolled(cfg: AgentConfig): Promise<DeviceCredential> {
  const existing = await loadCredential(cfg.credentialFile);
  if (existing) return existing;
  if (!cfg.enrollmentCode) {
    throw new Error(
      "No credential file and no AIOS_ENROLLMENT_CODE: cannot enroll. " +
        "Generate a one-time enrollment code in AIOS and set AIOS_ENROLLMENT_CODE.",
    );
  }
  const res = await fetch(`${cfg.baseUrl}/api/endpoint/enroll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code: cfg.enrollmentCode,
      name: os.hostname(),
      platform: platformOf(),
    }),
  });
  if (!res.ok) {
    throw new Error(`Enrollment failed: HTTP ${res.status} ${await res.text()}`);
  }
  const cred = (await res.json()) as DeviceCredential;
  await saveCredential(cfg.credentialFile, cred);
  return cred;
}

function authHeaders(cred: DeviceCredential): Record<string, string> {
  return {
    "x-endpoint-device-id": cred.deviceId,
    "x-endpoint-token": cred.token,
  };
}

export type PollOutcome =
  | { ok: true; jobs: PolledJob[] }
  | { ok: false; status: number; error: string };

export async function pollJobs(
  cfg: AgentConfig,
  cred: DeviceCredential,
): Promise<PollOutcome> {
  const res = await fetch(`${cfg.baseUrl}/api/endpoint/poll`, {
    method: "POST",
    headers: authHeaders(cred),
  });
  if (!res.ok) {
    return { ok: false, status: res.status, error: await res.text() };
  }
  const data = (await res.json()) as { jobs: PolledJob[] };
  return { ok: true, jobs: data.jobs };
}

async function submitResult(
  cfg: AgentConfig,
  cred: DeviceCredential,
  jobId: string,
  ok: boolean,
  payload: { result?: unknown; error?: string },
): Promise<void> {
  const res = await fetch(`${cfg.baseUrl}/api/endpoint/result`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders(cred) },
    body: JSON.stringify({ jobId, ok, result: payload.result, error: payload.error }),
  });
  if (!res.ok) {
    throw new Error(`Result submission failed: HTTP ${res.status} ${await res.text()}`);
  }
}

export interface ExecutedJob {
  jobId: string;
  operation: string;
  ok: boolean;
  error?: string;
}

export async function executeJob(
  cfg: AgentConfig,
  cred: DeviceCredential,
  job: PolledJob,
): Promise<ExecutedJob> {
  const impl = IMPLEMENTATIONS[job.operation as EndpointOperationId];
  if (!impl) {
    // Agent-side allowlist: an operation this agent does not implement is
    // refused even if the platform sent it. Defense in depth.
    const error = `unknown_operation_on_agent:${job.operation}`;
    await submitResult(cfg, cred, job.id, false, { error });
    return { jobId: job.id, operation: job.operation, ok: false, error };
  }
  const validation = validateOperationParams(job.operation, job.params);
  if (!validation.ok) {
    await submitResult(cfg, cred, job.id, false, { error: validation.error });
    return { jobId: job.id, operation: job.operation, ok: false, error: validation.error };
  }
  try {
    const result = await impl();
    await submitResult(cfg, cred, job.id, true, { result });
    return { jobId: job.id, operation: job.operation, ok: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await submitResult(cfg, cred, job.id, false, { error });
    return { jobId: job.id, operation: job.operation, ok: false, error };
  }
}

export interface AgentRunSummary {
  deviceId: string;
  poll: PollOutcome;
  executed: ExecutedJob[];
}

/** One full cycle: enroll (if needed) → poll → execute everything claimed. */
export async function runAgentOnce(cfg: AgentConfig): Promise<AgentRunSummary> {
  const cred = await ensureEnrolled(cfg);
  const poll = await pollJobs(cfg, cred);
  const executed: ExecutedJob[] = [];
  if (poll.ok) {
    for (const job of poll.jobs) {
      executed.push(await executeJob(cfg, cred, job));
    }
  }
  return { deviceId: cred.deviceId, poll, executed };
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  const cfg = configFromEnv();
  const intervalMs = Number(process.env.AIOS_ENDPOINT_POLL_MS ?? 30_000);
  console.log(`[harmony-endpoint] agent ${AGENT_VERSION} → ${cfg.baseUrl}`);
  for (;;) {
    try {
      const summary = await runAgentOnce(cfg);
      if (!summary.poll.ok) {
        console.error(
          `[harmony-endpoint] poll refused: HTTP ${summary.poll.status} ${summary.poll.error}`,
        );
        if (summary.poll.status === 401) {
          // A refused credential is terminal in v1: the device was
          // revoked (or the credential is invalid), and revocation is
          // one-way — returning means re-enrolling with a fresh
          // enrollment code and a fresh credential file. Polling a dead
          // credential forever would only spam the platform, so stop.
          // (The production agent must mirror this behavior.)
          console.error(
            "[harmony-endpoint] credential refused — stopping. Re-enroll with a fresh enrollment code to return.",
          );
          return;
        }
      } else if (summary.executed.length > 0) {
        for (const run of summary.executed) {
          console.log(
            `[harmony-endpoint] ${run.operation}: ${run.ok ? "completed" : `failed (${run.error})`}`,
          );
        }
      }
    } catch (e) {
      console.error("[harmony-endpoint] cycle error", e);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  void main();
}
