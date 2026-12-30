/**
 * Harmony Endpoint — local end-to-end demo (Phase 2 prototype proof).
 *
 * Runs the REAL service layer (src/lib/endpoint: catalog, device-registry,
 * jobs, policy) against the in-memory store, behind a tiny local HTTP
 * server that exposes the same three operations — with the same status
 * codes — as the production API routes (src/app/api/endpoint/*). The
 * agent (./agent.ts) then talks to it over real HTTP, exactly as it
 * would talk to the deployed platform.
 *
 * Script:
 *  1. Owner issues a one-time enrollment code.
 *  2. Agent enrolls (code → per-device credential, stored hashed).
 *  3. Owner queues one job per catalog diagnostic (4 jobs).
 *  4. Agent polls, executes all 4 on THIS machine, posts results.
 *  5. A 5th job is queued, the device is REVOKED, and the agent's next
 *     poll is refused — the fail-closed proof. The job stays queued.
 *  6. The full audit trail is printed.
 *
 * Run:  NODE_OPTIONS=--conditions=react-server npx tsx apps/harmony-endpoint/demo-local.ts
 * (the react-server condition is the repo's standard for tsx entry points —
 * see the worker:event-mesh script — so `server-only` modules resolve).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ENDPOINT_OPERATION_IDS } from "@/lib/endpoint/catalog";
import {
  exchangeEnrollmentCode,
  issueEnrollmentCode,
  revokeDevice,
} from "@/lib/endpoint/device-registry";
import { claimJobsForDevice, createJob, submitJobResult } from "@/lib/endpoint/jobs";
import { MemoryEndpointStore } from "@/lib/endpoint/store-memory";
import { runAgentOnce, type AgentConfig } from "./agent";

export const OWNER = { userId: "founder-demo", companyId: "demo-company" };

let failures = 0;
function check(label: string, condition: boolean, detail = ""): void {
  console.log(`  ${condition ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!condition) failures += 1;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  return typeof value === "string" ? value : null;
}

/**
 * The demo transport: same operations + status codes as
 * src/app/api/endpoint/*. Exported so verify-phase-a.ts can run the
 * Phase A checks over the same real HTTP surface.
 */
export function startDemoServer(store: MemoryEndpointStore) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "POST" && url.pathname === "/api/endpoint/enroll") {
        const body = await readJson(req);
        const result = await exchangeEnrollmentCode(store, {
          code: String(body.code ?? ""),
          name: String(body.name ?? "device"),
          platform: (body.platform as "linux" | "macos" | "windows") ?? "linux",
        });
        if (!result.ok) return sendJson(res, 401, { error: result.reason });
        return sendJson(res, 201, { deviceId: result.device.id, token: result.token });
      }
      if (req.method === "POST" && url.pathname === "/api/endpoint/poll") {
        const result = await claimJobsForDevice(
          store,
          header(req, "x-endpoint-device-id"),
          header(req, "x-endpoint-token"),
        );
        if (!result.ok) return sendJson(res, 401, { error: result.reason });
        return sendJson(res, 200, {
          jobs: result.jobs.map((j) => ({ id: j.id, operation: j.operation, params: j.params })),
        });
      }
      if (req.method === "POST" && url.pathname === "/api/endpoint/result") {
        const body = await readJson(req);
        const outcome = await submitJobResult(store, {
          deviceId: header(req, "x-endpoint-device-id"),
          token: header(req, "x-endpoint-token"),
          jobId: String(body.jobId ?? ""),
          ok: body.ok === true,
          result: body.result,
          error: typeof body.error === "string" ? body.error : undefined,
        });
        if (!outcome.ok) {
          const authFail =
            outcome.reason === "unknown_device" ||
            outcome.reason === "bad_token" ||
            outcome.reason === "device_revoked";
          return sendJson(res, authFail ? 401 : 409, { error: outcome.reason });
        }
        return sendJson(res, 200, { accepted: true, status: outcome.job.status });
      }
      return sendJson(res, 404, { error: "not_found" });
    } catch (e) {
      return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function main(): Promise<void> {
  console.log("=== Harmony Endpoint — local demo (Phase 2 prototype) ===\n");
  const store = new MemoryEndpointStore();
  const { baseUrl, close } = await startDemoServer(store);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "harmony-endpoint-demo-"));
  const credentialFile = path.join(tmpDir, "credential.json");

  try {
    console.log(`[platform] demo API at ${baseUrl} (in-memory store, real service layer)`);

    console.log("\n[1] Owner issues a one-time enrollment code");
    const { code, expiresAt } = await issueEnrollmentCode(store, OWNER);
    console.log(`  code: ${code.slice(0, 8)}… (only its SHA-256 hash is stored; expires ${expiresAt})`);

    console.log("\n[2] Agent enrolls over HTTP (code → per-device credential)");
    const cfg: AgentConfig = { baseUrl, enrollmentCode: code, credentialFile };
    const firstRun = await runAgentOnce(cfg);
    const device = await store.getDevice(firstRun.deviceId);
    check("device enrolled and active", device?.status === "active", `device ${firstRun.deviceId}`);
    check(
      "stored credential is a hash, not the token",
      typeof device?.credentialHash === "string" && device.credentialHash.length === 64,
    );
    const credRaw = JSON.parse(await readFile(credentialFile, "utf8")) as { token: string };
    check(
      "agent holds the raw token locally; platform never stored it",
      credRaw.token.length > 0 && credRaw.token !== device?.credentialHash,
    );

    console.log("\n[3] Owner queues one job per catalog diagnostic");
    const jobIds: Record<string, string> = {};
    for (const operation of ENDPOINT_OPERATION_IDS) {
      const created = await createJob(store, {
        userId: OWNER.userId,
        companyId: OWNER.companyId,
        deviceId: firstRun.deviceId,
        operation,
        params: {},
      });
      if (!created.ok) throw new Error(`createJob failed for ${operation}: ${created.error}`);
      jobIds[operation] = created.job.id;
      console.log(`  queued ${operation} → job ${created.job.id}`);
    }
    const rejected = await createJob(store, {
      userId: OWNER.userId,
      companyId: OWNER.companyId,
      deviceId: firstRun.deviceId,
      operation: "shell.exec",
      params: {},
    });
    check(
      "non-catalog operation refused at job creation",
      !rejected.ok && rejected.reason === "unknown_operation",
      rejected.ok ? "" : rejected.error,
    );

    console.log("\n[4] Agent polls, executes all 4 diagnostics on this machine, posts results");
    const secondRun = await runAgentOnce(cfg);
    check("poll accepted", secondRun.poll.ok);
    check("4 jobs executed", secondRun.executed.length === 4, `executed ${secondRun.executed.length}`);
    for (const operation of ENDPOINT_OPERATION_IDS) {
      const job = await store.getJob(jobIds[operation]);
      check(`${operation} completed`, job?.status === "completed");
      console.log(`  result[${operation}] = ${JSON.stringify(job?.result)}`);
    }

    console.log("\n[5] Fail-closed proof: queue a 5th job, REVOKE the device, poll again");
    const fifth = await createJob(store, {
      userId: OWNER.userId,
      companyId: OWNER.companyId,
      deviceId: firstRun.deviceId,
      operation: "system.health",
      params: {},
    });
    if (!fifth.ok) throw new Error(`createJob #5 failed: ${fifth.error}`);
    const deviceRow = await store.getDevice(firstRun.deviceId);
    if (!deviceRow) throw new Error("device row missing");
    await revokeDevice(store, deviceRow);
    console.log(`  device revoked; 5th job ${fifth.job.id} is queued`);
    const thirdRun = await runAgentOnce(cfg);
    check(
      "revoked device poll refused (401)",
      !thirdRun.poll.ok && thirdRun.poll.status === 401,
      thirdRun.poll.ok ? "" : thirdRun.poll.error,
    );
    check("revoked device executed nothing", thirdRun.executed.length === 0);
    const fifthAfter = await store.getJob(fifth.job.id);
    check("5th job never claimed — still queued", fifthAfter?.status === "queued");

    console.log("\n[6] Audit trail (every transition, in order)");
    for (const record of await store.listAudit()) {
      console.log(
        `  ${record.at}  ${record.event.padEnd(24)} ${record.summary}`,
      );
    }

    console.log(
      failures === 0
        ? "\n=== DEMO PASSED — enroll → 4 diagnostics → results → revoked device refused ==="
        : `\n=== DEMO FAILED — ${failures} check(s) failed ===`,
    );
    if (failures > 0) process.exitCode = 1;
  } finally {
    await close();
    await rm(tmpDir, { recursive: true, force: true });
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  void main();
}
