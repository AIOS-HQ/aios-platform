/**
 * Harmony Endpoint — Phase A verification (local, in-memory store).
 *
 * Exercises everything Phase A added, end to end, over the same real
 * HTTP transport the demo uses (demo-local.ts) and the real service
 * layer:
 *
 *  [registry] the `endpoint` pseudo-agent resolves through
 *             getAiosAgent, is NOT founder-only, and is NOT in the
 *             named workforce (no persona surfaces);
 *  [enroll]   owner issues a code → the agent enrolls over HTTP;
 *  [dispatch] a Harmony-originated dispatch (structured context
 *             payload, the §2.1 bridge) materializes a diagnostic job;
 *             the agent polls, executes it on this machine, posts the
 *             result; the job completes and the audit trail shows
 *             job_created → job_claimed → job_completed in order;
 *  [guards]   unknown operation → invalid_payload (audited);
 *             remediation kind → blocked (audited, no job created);
 *             kill-switch halt → blocked (no job created);
 *             cross-tenant dispatch → blocked (no job created);
 *             malformed payload → invalid_payload;
 *             JSON-body payload (the Catalyst fallback) → accepted;
 *  [owner]    the dashboard service lists the device without exposing
 *             credential material, refuses a foreign tenant's revoke,
 *             and revokes for the owner;
 *  [revoke]   after revocation the agent's next poll is refused (401).
 *
 * Run:  NODE_OPTIONS=--conditions=react-server npx tsx apps/harmony-endpoint/verify-phase-a.ts
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AIOS_WORKFORCE,
  ENDPOINT_AGENT_KEY,
  getAiosAgent,
  isFounderOnlyAgent,
  isPseudoAgentKey,
} from "@/lib/workforce/registry";
import { issueEnrollmentCode } from "@/lib/endpoint/device-registry";
import {
  handleEndpointDispatch,
  type EndpointDispatchMessage,
} from "@/lib/endpoint/dispatch";
import {
  getOwnerDashboard,
  revokeOwnerDevice,
} from "@/lib/endpoint/owner";
import { MemoryEndpointStore } from "@/lib/endpoint/store-memory";
import { runAgentOnce, type AgentConfig } from "./agent";
import { OWNER, startDemoServer } from "./demo-local";

let failures = 0;
function check(label: string, condition: boolean, detail = ""): void {
  console.log(`  ${condition ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!condition) failures += 1;
}

const NOT_HALTED = async () => ({ halted: false, reason: null });
const KILL_SWITCH = async () => ({ halted: true, reason: "kill_switch" as const });

function dispatchMessage(
  context: Record<string, unknown>,
  overrides?: Partial<EndpointDispatchMessage>,
): EndpointDispatchMessage {
  return {
    user_id: OWNER.userId,
    company_id: OWNER.companyId,
    subject: "Endpoint diagnostic",
    body: "",
    context,
    ...overrides,
  };
}

async function main(): Promise<void> {
  console.log("=== Harmony Endpoint — Phase A verification ===\n");
  const store = new MemoryEndpointStore();
  const { baseUrl, close } = await startDemoServer(store);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "harmony-endpoint-phasea-"));
  const credentialFile = path.join(tmpDir, "credential.json");

  try {
    console.log("[registry] the endpoint pseudo-agent");
    const target = getAiosAgent(ENDPOINT_AGENT_KEY);
    check("getAiosAgent('endpoint') resolves", target !== undefined, target?.name);
    check("registered as a pseudo-agent", isPseudoAgentKey(ENDPOINT_AGENT_KEY));
    check("not founder-only", !isFounderOnlyAgent(ENDPOINT_AGENT_KEY));
    check(
      "not in the named workforce (no persona surfaces)",
      // The cast is the point: "endpoint" is not an AiosAgentKey at all,
      // so it can never appear in the workforce array.
      !AIOS_WORKFORCE.some((a) => (a.key as string) === ENDPOINT_AGENT_KEY),
    );

    console.log("\n[enroll] owner issues a code, agent enrolls over HTTP");
    const { code } = await issueEnrollmentCode(store, OWNER);
    const cfg: AgentConfig = { baseUrl, enrollmentCode: code, credentialFile };
    const firstRun = await runAgentOnce(cfg);
    const deviceId = firstRun.deviceId;
    const device = await store.getDevice(deviceId);
    check("device enrolled and active", device?.status === "active", deviceId);

    console.log("\n[dispatch] a governed dispatch materializes a diagnostic job");
    const dispatched = await handleEndpointDispatch(
      store,
      dispatchMessage({
        deviceId,
        operation: "storage.health",
        params: {},
        kind: "diagnostic",
      }),
      { isHalted: NOT_HALTED },
    );
    check(
      "dispatch outcome is completed (job queued)",
      dispatched.kind === "completed",
      dispatched.summary,
    );
    const queuedJobs = (await store.listJobs(OWNER.userId, OWNER.companyId, 10)).filter(
      (j) => j.status === "queued",
    );
    check("exactly one job is queued", queuedJobs.length === 1);
    const jobId = queuedJobs[0]?.id;

    console.log("\n[poll → result] the agent executes the dispatch-originated job");
    const secondRun = await runAgentOnce(cfg);
    check("agent executed the job", secondRun.executed.length === 1 && secondRun.executed[0].ok);
    const job = jobId ? await store.getJob(jobId) : null;
    check("job completed with a structured result", job?.status === "completed");
    const result = job?.result as { volumes?: unknown[] } | null;
    check(
      "result is the storage.health shape (volumes)",
      Array.isArray(result?.volumes) && (result?.volumes?.length ?? 0) > 0,
    );

    console.log("\n[audit] the dispatch-originated transitions are recorded in order");
    const audit = await store.listAudit();
    const idxCreated = audit.findIndex((r) => r.event === "job_created" && r.jobId === jobId);
    const idxClaimed = audit.findIndex((r) => r.event === "job_claimed" && r.jobId === jobId);
    const idxCompleted = audit.findIndex((r) => r.event === "job_completed" && r.jobId === jobId);
    check(
      "job_created → job_claimed → job_completed",
      idxCreated >= 0 && idxClaimed > idxCreated && idxCompleted > idxClaimed,
      `indices ${idxCreated}/${idxClaimed}/${idxCompleted}`,
    );

    console.log("\n[guards] the bridge refuses what Phase A must refuse");
    const jobCountBefore = (await store.listJobs(OWNER.userId, OWNER.companyId, 100)).length;

    const unknownOp = await handleEndpointDispatch(
      store,
      dispatchMessage({ deviceId, operation: "shell.exec", params: {}, kind: "diagnostic" }),
      { isHalted: NOT_HALTED },
    );
    check("unknown operation → invalid_payload", unknownOp.kind === "invalid_payload", unknownOp.summary);

    const remediation = await handleEndpointDispatch(
      store,
      dispatchMessage({ deviceId, operation: "storage.health", params: {}, kind: "remediation" }),
      { isHalted: NOT_HALTED },
    );
    check("remediation kind with a read op → blocked (not a remediation operation)", remediation.kind === "blocked", remediation.summary);

    const halted = await handleEndpointDispatch(
      store,
      dispatchMessage({ deviceId, operation: "system.health", params: {}, kind: "diagnostic" }),
      { isHalted: KILL_SWITCH },
    );
    check("kill-switch halt → blocked", halted.kind === "blocked" && halted.summary.includes("kill_switch"), halted.summary);

    const crossTenant = await handleEndpointDispatch(
      store,
      dispatchMessage(
        { deviceId, operation: "system.health", params: {}, kind: "diagnostic" },
        { company_id: "another-company" },
      ),
      { isHalted: NOT_HALTED },
    );
    check("cross-tenant dispatch → blocked", crossTenant.kind === "blocked", crossTenant.summary);

    const malformed = await handleEndpointDispatch(store, dispatchMessage({}), {
      isHalted: NOT_HALTED,
    });
    check("malformed payload → invalid_payload", malformed.kind === "invalid_payload");

    const jobCountAfter = (await store.listJobs(OWNER.userId, OWNER.companyId, 100)).length;
    check(
      "no refusal created a job",
      jobCountAfter === jobCountBefore,
      `${jobCountBefore} → ${jobCountAfter}`,
    );
    const rejections = (await store.listAudit()).filter(
      (r) => r.event === "job_rejected" || r.event === "remediation_refused",
    );
    check(
      "refusals are audited (unknown op + remediation)",
      rejections.length >= 2,
      `${rejections.length} refusal records`,
    );

    console.log("\n[guards] JSON-body payload (the Catalyst fallback) is accepted");
    const bodyDispatch = await handleEndpointDispatch(
      store,
      dispatchMessage(
        {},
        {
          body: JSON.stringify({
            deviceId,
            operation: "system.health",
            params: {},
            kind: "diagnostic",
          }),
        },
      ),
      { isHalted: NOT_HALTED },
    );
    check("body payload → completed", bodyDispatch.kind === "completed", bodyDispatch.summary);
    const thirdRun = await runAgentOnce(cfg);
    check("agent executed the body-dispatched job", thirdRun.executed.length === 1 && thirdRun.executed[0].ok);

    console.log("\n[owner] the dashboard service layer");
    const dashboard = await getOwnerDashboard(store, OWNER);
    check("dashboard lists the device", dashboard.devices.some((d) => d.id === deviceId));
    check(
      "device view exposes no credential material",
      dashboard.devices.every((d) => !("credentialHash" in d) && !("credential_hash" in d)),
    );
    check("dashboard shows the completed jobs", dashboard.jobs.filter((j) => j.status === "completed").length >= 2);

    const foreignRevoke = await revokeOwnerDevice(
      store,
      { userId: OWNER.userId, companyId: "another-company" },
      deviceId,
    );
    check("a foreign tenant cannot revoke the device", !foreignRevoke.ok && foreignRevoke.reason === "unknown_device");
    const stillActive = await store.getDevice(deviceId);
    check("device still active after the foreign attempt", stillActive?.status === "active");

    const ownRevoke = await revokeOwnerDevice(store, OWNER, deviceId);
    check("the owner revokes the device", ownRevoke.ok);

    console.log("\n[revoke] the revoked device is refused on its next poll");
    const fourthRun = await runAgentOnce(cfg);
    check(
      "poll refused (401) after revocation",
      !fourthRun.poll.ok && fourthRun.poll.status === 401,
      fourthRun.poll.ok ? "" : fourthRun.poll.error,
    );
    check("revoked device executed nothing", fourthRun.executed.length === 0);

    console.log(
      failures === 0
        ? "\n=== PHASE A VERIFIED — dispatch → job → poll → result → audit, guards holding ==="
        : `\n=== PHASE A VERIFICATION FAILED — ${failures} check(s) failed ===`,
    );
    if (failures > 0) process.exitCode = 1;
  } finally {
    await close();
    await rm(tmpDir, { recursive: true, force: true });
  }
}

void main();
