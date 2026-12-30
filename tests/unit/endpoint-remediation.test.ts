import { describe, it, expect, vi } from "vitest";
import { MemoryEndpointStore } from "@/lib/endpoint/store-memory";
import {
  exchangeEnrollmentCode,
  issueEnrollmentCode,
  revokeDevice,
} from "@/lib/endpoint/device-registry";
import {
  handleEndpointDispatch,
  type EndpointDispatchMessage,
} from "@/lib/endpoint/dispatch";
import { claimJobsForDevice, createJob } from "@/lib/endpoint/jobs";
import {
  ENDPOINT_OPERATION_IDS,
  getOperation,
  validateOperationParams,
} from "@/lib/endpoint/catalog";
import {
  buildEndpointRemediationApprovalPayload,
  endpointRemediationMarker,
  grantStandingPreApprovalPolicy,
  materializeApprovedRemediation,
  recordEndpointFixRejection,
  resolveStandingPolicyRelease,
  STANDING_POLICY_RELEASE_CEILING,
} from "@/lib/endpoint/remediation";
import {
  recordRejectedExecution,
  resumeApprovedExecution,
  type ResumeDeps,
} from "@/lib/harmony/autonomy/execution-resumption";
import type { ApprovalPayload } from "@/lib/harmony/autonomy/types";
import type { EndpointDeviceRow } from "@/lib/endpoint/store";

/**
 * The remediation lane (repair plan §2/§4): no write operation reaches
 * a device without a human approval record or an exact standing-policy
 * match. These tests exercise the real dispatch bridge, the real job
 * service, and the real resumption endpoint branch over the in-memory
 * store — only the approval-payload persistence and the halt check are
 * injected, through the seams dispatch.ts itself defines.
 */

const FOUNDER = { userId: "founder-user", companyId: "founder-company" };
const CUSTOMER = { userId: "customer-user", companyId: "customer-company" };
const NOT_HALTED = async () => ({ halted: false, reason: null });

async function enroll(
  store: MemoryEndpointStore,
  tenant: { userId: string; companyId: string },
  name: string,
): Promise<{ device: EndpointDeviceRow; token: string }> {
  const { code } = await issueEnrollmentCode(store, tenant);
  const result = await exchangeEnrollmentCode(store, {
    code,
    name,
    platform: "windows",
  });
  if (!result.ok) throw new Error(`enroll failed: ${result.reason}`);
  return { device: result.device, token: result.token };
}

function dispatchMessage(
  tenant: { userId: string; companyId: string },
  context: Record<string, unknown>,
): EndpointDispatchMessage {
  return {
    user_id: tenant.userId,
    company_id: tenant.companyId,
    subject: "Endpoint task",
    body: "",
    context,
  };
}

/** Dispatch deps: real standing-policy + rejection seams, captured payloads. */
function dispatchDeps(captured: ApprovalPayload[]) {
  return {
    isHalted: NOT_HALTED,
    createApprovalPayload: async (
      _userId: string,
      _companyId: string | null,
      payload: ApprovalPayload,
    ) => {
      captured.push(payload);
      return payload;
    },
  };
}

/** Resume deps wired to the real remediation functions over the test store. */
function resumeDeps(
  store: MemoryEndpointStore,
  payloads: Map<string, ApprovalPayload>,
  overrides: Partial<ResumeDeps> = {},
): ResumeDeps {
  return {
    getApprovalPayload: async (_u, id) => payloads.get(id) ?? null,
    getApprovedApprovalPayload: async () => null,
    recordExecutionResult: async (_u, _c, result) => result,
    findExecutionResultByExecutionId: async () => null,
    findExecutionResultByRequestId: async () => null,
    findExecutionResultByCorrelationId: async () => null,
    runConnector: async () => {
      throw new Error("connector runtime must not run for endpoint payloads");
    },
    runMason: async () => {
      throw new Error("mason runtime must not run for endpoint payloads");
    },
    runWorkItem: async () => {
      throw new Error("work-item runtime must not run for endpoint payloads");
    },
    runEndpointRemediation: async (userId, companyId, approval) => {
      const marker = endpointRemediationMarker(
        (approval.original_params ?? {}) as Record<string, unknown>,
      );
      if (!marker) {
        return { ok: false, status: "blocked", message: "missing marker" };
      }
      const device = await store.getDevice(marker.deviceId);
      const result = await materializeApprovedRemediation(store, {
        userId,
        companyId: companyId ?? device?.companyId ?? "",
        approvalId: approval.approval_id,
        marker,
      });
      if (!result.ok) {
        return { ok: false, status: result.status, message: result.message };
      }
      return {
        ok: true,
        status: "completed",
        message: `materialized as job ${result.job.id}`,
        data: { endpointJobId: result.job.id },
      };
    },
    recordEndpointRejection: async (userId, approval, reason, companyId) => {
      const marker = endpointRemediationMarker(
        (approval.original_params ?? {}) as Record<string, unknown>,
      );
      if (!marker) return;
      const device = await store.getDevice(marker.deviceId);
      await recordEndpointFixRejection(store, {
        userId,
        companyId: companyId ?? device?.companyId ?? "",
        approvalId: approval.approval_id,
        reason,
        marker,
      });
    },
    now: () => new Date(),
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* Catalog                                                             */
/* ------------------------------------------------------------------ */

describe("remediation catalog entries", () => {
  it("declares the four write operations at risk class approval", () => {
    for (const id of [
      "disk.cleanup.safe",
      "network.dns.repair",
      "service.restart.allowlisted",
      "updates.apply.pending",
    ]) {
      const def = getOperation(id);
      expect(def, id).toBeDefined();
      expect(def?.mode).toBe("write");
      expect(def?.risk).toBe("approval");
      // §3: every fix declares pre-check, verification, and undo up front.
      expect(def?.preCheck).toBeTruthy();
      expect(def?.verification).toBeTruthy();
      expect(def?.undo).toBeTruthy();
    }
  });

  it("carries the §3 pre-approval eligibility flags", () => {
    // §3 tables: dns.repair and service.restart are marked
    // "(pre-approval eligible)"; cleanup carries no such marker;
    // updates is explicitly "not pre-approval eligible in v1".
    expect(getOperation("disk.cleanup.safe")?.preApprovalEligible).toBe(false);
    expect(getOperation("network.dns.repair")?.preApprovalEligible).toBe(true);
    expect(getOperation("service.restart.allowlisted")?.preApprovalEligible).toBe(true);
    expect(getOperation("updates.apply.pending")?.preApprovalEligible).toBe(false);
  });

  it("keeps the four diagnostics read-only and routine", () => {
    const reads = ENDPOINT_OPERATION_IDS.map((id) => getOperation(id)).filter(
      (d) => d?.mode === "read",
    );
    expect(reads.map((d) => d?.id).sort()).toEqual([
      "network.health",
      "software.health",
      "storage.health",
      "system.health",
    ]);
    for (const def of reads) expect(def?.risk).toBe("routine");
  });

  it("restart takes an allowlist index only — a free-form service name fails", () => {
    expect(
      validateOperationParams("service.restart.allowlisted", { serviceIndex: 0 }).ok,
    ).toBe(true);
    expect(
      validateOperationParams("service.restart.allowlisted", { service: "Spooler" }).ok,
    ).toBe(false);
    expect(
      validateOperationParams("service.restart.allowlisted", {
        serviceIndex: 0,
        service: "Spooler",
      }).ok,
    ).toBe(false);
    expect(
      validateOperationParams("service.restart.allowlisted", { serviceIndex: "0" }).ok,
    ).toBe(false);
    expect(
      validateOperationParams("service.restart.allowlisted", { serviceIndex: 99 }).ok,
    ).toBe(false);
    expect(validateOperationParams("service.restart.allowlisted", {}).ok).toBe(false);
  });

  it("cleanup, DNS, and updates refuse parameter smuggling", () => {
    expect(validateOperationParams("disk.cleanup.safe", {}).ok).toBe(true);
    expect(
      validateOperationParams("disk.cleanup.safe", { paths: ["C:\\Users"] }).ok,
    ).toBe(false);
    expect(validateOperationParams("updates.apply.pending", {}).ok).toBe(true);
    expect(
      validateOperationParams("updates.apply.pending", { reboot: true }).ok,
    ).toBe(false);
    // DNS repair takes no parameters at all: naming target servers or
    // an adapter is refused — the agent resets to automatic, it does
    // not take instructions about what DNS should become.
    expect(validateOperationParams("network.dns.repair", {}).ok).toBe(true);
    expect(
      validateOperationParams("network.dns.repair", { adapter: "Ethernet" }).ok,
    ).toBe(false);
    expect(
      validateOperationParams("network.dns.repair", { servers: ["8.8.8.8"] }).ok,
    ).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Job-service guard — the fail-closed materialization point           */
/* ------------------------------------------------------------------ */

describe("createJob release guard", () => {
  it("refuses a write operation without a human release marker", async () => {
    const store = new MemoryEndpointStore();
    const { device } = await enroll(store, FOUNDER, "Founder Laptop");
    const result = await createJob(store, {
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      deviceId: device.id,
      operation: "disk.cleanup.safe",
      params: {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("approval_required");
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
    const audit = await store.listAudit();
    expect(
      audit.some((r) => r.event === "job_rejected" && r.summary.includes("approval_required")),
    ).toBe(true);
  });

  it("creates a write job with an approval release, and reads need none", async () => {
    const store = new MemoryEndpointStore();
    const { device } = await enroll(store, FOUNDER, "Founder Laptop");
    const write = await createJob(store, {
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      deviceId: device.id,
      operation: "disk.cleanup.safe",
      params: {},
      release: { kind: "approval", approvalId: "approval-x" },
    });
    expect(write.ok).toBe(true);
    const read = await createJob(store, {
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      deviceId: device.id,
      operation: "system.health",
      params: {},
    });
    expect(read.ok).toBe(true);
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ */
/* Dispatch — propose path                                             */
/* ------------------------------------------------------------------ */

describe("remediation dispatch", () => {
  it("no approval → never materialized or claimable; a §4.2 payload is parked", async () => {
    const store = new MemoryEndpointStore();
    const { device, token } = await enroll(store, FOUNDER, "Founder Laptop");
    const captured: ApprovalPayload[] = [];

    const outcome = await handleEndpointDispatch(
      store,
      dispatchMessage(FOUNDER, {
        deviceId: device.id,
        operation: "disk.cleanup.safe",
        params: {},
        kind: "remediation",
        reasoning: "Disk is 96% full and temp locations hold 3.1 GB.",
        evidence: { operation: "storage.health", freePercent: 4 },
      }),
      dispatchDeps(captured),
    );

    expect(outcome.kind).toBe("awaiting_approval");
    expect(outcome.policyOutcome).toBe("approval_required");
    // No job exists, and the device cannot claim one.
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
    const claim = await claimJobsForDevice(store, device.id, token);
    expect(claim.ok).toBe(true);
    if (claim.ok) expect(claim.jobs).toHaveLength(0);

    // The parked payload carries the §4.2 approver contents.
    expect(captured).toHaveLength(1);
    const payload = captured[0];
    expect(payload.original_agent).toBe("harmony");
    const params = payload.original_params as Record<string, unknown>;
    const marker = endpointRemediationMarker(params);
    expect(marker).toEqual({
      deviceId: device.id,
      operation: "disk.cleanup.safe",
      params: {},
    });
    const proposal = params.proposal as Record<string, unknown>;
    const deviceInfo = proposal.device as Record<string, unknown>;
    expect(deviceInfo.id).toBe(device.id);
    expect(deviceInfo.name).toBe("Founder Laptop");
    expect(proposal.reasoning).toContain("96% full");
    expect((proposal.fix as Record<string, unknown>).operation).toBe(
      "disk.cleanup.safe",
    );
    expect(proposal.undo).toBeTruthy();
    expect(proposal.scope).toContain("this one fix on this one device");
    // Founder decision: 24-hour expiry.
    expect(
      Date.parse(payload.expires_at) - Date.parse(payload.created_at),
    ).toBe(24 * 60 * 60 * 1000);

    const audit = await store.listAudit();
    expect(audit.some((r) => r.event === "remediation_proposed")).toBe(true);
  });

  it("a write operation labeled 'diagnostic' is still gated (catalog mode governs)", async () => {
    const store = new MemoryEndpointStore();
    const { device } = await enroll(store, FOUNDER, "Founder Laptop");
    const captured: ApprovalPayload[] = [];
    const outcome = await handleEndpointDispatch(
      store,
      dispatchMessage(FOUNDER, {
        deviceId: device.id,
        operation: "network.dns.repair",
        params: {},
        kind: "diagnostic",
      }),
      dispatchDeps(captured),
    );
    expect(outcome.kind).toBe("awaiting_approval");
    expect(captured).toHaveLength(1);
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
  });

  it("a read operation labeled 'remediation' is refused, not parked", async () => {
    const store = new MemoryEndpointStore();
    const { device } = await enroll(store, FOUNDER, "Founder Laptop");
    const captured: ApprovalPayload[] = [];
    const outcome = await handleEndpointDispatch(
      store,
      dispatchMessage(FOUNDER, {
        deviceId: device.id,
        operation: "storage.health",
        params: {},
        kind: "remediation",
      }),
      dispatchDeps(captured),
    );
    expect(outcome.kind).toBe("blocked");
    expect(captured).toHaveLength(0);
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
  });

  it("unknown remediation operation is an audited refusal", async () => {
    const store = new MemoryEndpointStore();
    const { device } = await enroll(store, FOUNDER, "Founder Laptop");
    const captured: ApprovalPayload[] = [];
    const outcome = await handleEndpointDispatch(
      store,
      dispatchMessage(FOUNDER, {
        deviceId: device.id,
        operation: "registry.edit",
        params: {},
        kind: "remediation",
      }),
      dispatchDeps(captured),
    );
    expect(outcome.kind).toBe("invalid_payload");
    expect(outcome.summary).toContain("unknown_operation:registry.edit");
    expect(captured).toHaveLength(0);
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
    const audit = await store.listAudit();
    expect(
      audit.some(
        (r) => r.event === "job_rejected" && r.summary.includes("unknown_operation"),
      ),
    ).toBe(true);
  });

  it("a free-form service name is refused at dispatch — no payload, no job", async () => {
    const store = new MemoryEndpointStore();
    const { device } = await enroll(store, FOUNDER, "Founder Laptop");
    const captured: ApprovalPayload[] = [];
    const outcome = await handleEndpointDispatch(
      store,
      dispatchMessage(FOUNDER, {
        deviceId: device.id,
        operation: "service.restart.allowlisted",
        params: { service: "Spooler" },
        kind: "remediation",
      }),
      dispatchDeps(captured),
    );
    expect(outcome.kind).toBe("invalid_payload");
    expect(captured).toHaveLength(0);
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
  });

  it("cross-tenant dispatch is refused before any payload exists", async () => {
    const store = new MemoryEndpointStore();
    const { device: customerDevice } = await enroll(store, CUSTOMER, "Customer PC");
    const captured: ApprovalPayload[] = [];
    const outcome = await handleEndpointDispatch(
      store,
      dispatchMessage(FOUNDER, {
        deviceId: customerDevice.id,
        operation: "disk.cleanup.safe",
        params: {},
        kind: "remediation",
      }),
      dispatchDeps(captured),
    );
    expect(outcome.kind).toBe("blocked");
    expect(outcome.summary).toContain("unknown_device");
    expect(captured).toHaveLength(0);
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
    expect(await store.listJobs(CUSTOMER.userId, CUSTOMER.companyId, 100)).toHaveLength(0);
    const audit = await store.listAudit();
    expect(audit.some((r) => r.event === "remediation_refused")).toBe(true);
  });

  it("diagnostics flow is unchanged", async () => {
    const store = new MemoryEndpointStore();
    const { device } = await enroll(store, FOUNDER, "Founder Laptop");
    const captured: ApprovalPayload[] = [];
    const outcome = await handleEndpointDispatch(
      store,
      dispatchMessage(FOUNDER, {
        deviceId: device.id,
        operation: "system.health",
        params: {},
        kind: "diagnostic",
      }),
      dispatchDeps(captured),
    );
    expect(outcome.kind).toBe("completed");
    expect(captured).toHaveLength(0);
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/* Standing pre-approval policy                                        */
/* ------------------------------------------------------------------ */

describe("standing pre-approval policy", () => {
  async function founderSetup() {
    const store = new MemoryEndpointStore();
    const founder = await enroll(store, FOUNDER, "Founder Laptop");
    const granted = await grantStandingPreApprovalPolicy(store, {
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      operations: ["disk.cleanup.safe", "network.dns.repair"],
      grantedBy: FOUNDER.userId,
    });
    if (!granted.ok) throw new Error(`grant failed: ${granted.error}`);
    return { store, founder, policy: granted.policy };
  }

  it("releases cleanup and DNS on a founder device, audit-logged as policy releases", async () => {
    const { store, founder } = await founderSetup();
    const captured: ApprovalPayload[] = [];
    for (const operation of ["disk.cleanup.safe", "network.dns.repair"]) {
      const outcome = await handleEndpointDispatch(
        store,
        dispatchMessage(FOUNDER, {
          deviceId: founder.device.id,
          operation,
          params: {},
          kind: "remediation",
        }),
        dispatchDeps(captured),
      );
      expect(outcome.kind, operation).toBe("completed");
      expect(outcome.summary).toContain("endpoint_remediation_released_preapproval");
    }
    expect(captured).toHaveLength(0);
    const jobs = await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100);
    expect(jobs).toHaveLength(2);
    // Claimable by the target device — and only by it.
    const claim = await claimJobsForDevice(store, founder.device.id, founder.token);
    expect(claim.ok).toBe(true);
    if (claim.ok) expect(claim.jobs).toHaveLength(2);
    const audit = await store.listAudit();
    expect(
      audit.filter((r) => r.event === "remediation_released_preapproval"),
    ).toHaveLength(2);
  });

  it("does NOT release restart or updates — a payload is parked instead", async () => {
    const { store, founder } = await founderSetup();
    const captured: ApprovalPayload[] = [];
    for (const [operation, params] of [
      ["service.restart.allowlisted", { serviceIndex: 0 }],
      ["updates.apply.pending", {}],
    ] as const) {
      const outcome = await handleEndpointDispatch(
        store,
        dispatchMessage(FOUNDER, {
          deviceId: founder.device.id,
          operation,
          params,
          kind: "remediation",
        }),
        dispatchDeps(captured),
      );
      expect(outcome.kind, operation).toBe("awaiting_approval");
    }
    expect(captured).toHaveLength(2);
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
  });

  it("the release ceiling holds even if a policy record names restart", async () => {
    const store = new MemoryEndpointStore();
    const { device } = await enroll(store, FOUNDER, "Founder Laptop");
    // A record may name restart (enterprise policies, §4.4) — the
    // Founder standing-policy ceiling in code still never releases it.
    const granted = await grantStandingPreApprovalPolicy(store, {
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      operations: ["service.restart.allowlisted"],
      grantedBy: FOUNDER.userId,
    });
    expect(granted.ok).toBe(true);
    const release = await resolveStandingPolicyRelease(store, {
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      device,
      operation: "service.restart.allowlisted",
    });
    expect(release).toBeNull();
    expect(STANDING_POLICY_RELEASE_CEILING).toEqual([
      "disk.cleanup.safe",
      "network.dns.repair",
    ]);
  });

  it("releases nothing on a non-founder device", async () => {
    const { store } = await founderSetup();
    const customer = await enroll(store, CUSTOMER, "Customer PC");
    const captured: ApprovalPayload[] = [];
    const outcome = await handleEndpointDispatch(
      store,
      dispatchMessage(CUSTOMER, {
        deviceId: customer.device.id,
        operation: "disk.cleanup.safe",
        params: {},
        kind: "remediation",
      }),
      dispatchDeps(captured),
    );
    // The customer's tenant holds no policy: the fix parks as an
    // approval for the customer, it is never released by the Founder's.
    expect(outcome.kind).toBe("awaiting_approval");
    expect(await store.listJobs(CUSTOMER.userId, CUSTOMER.companyId, 100)).toHaveLength(0);

    // And the release rule itself refuses a foreign-tenant device even
    // when asked under the policy holder's identity.
    const release = await resolveStandingPolicyRelease(store, {
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      device: customer.device,
      operation: "disk.cleanup.safe",
    });
    expect(release).toBeNull();
  });

  it("granting a policy over a diagnostic or unknown operation is refused", async () => {
    const store = new MemoryEndpointStore();
    const read = await grantStandingPreApprovalPolicy(store, {
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      operations: ["system.health"],
      grantedBy: FOUNDER.userId,
    });
    expect(read.ok).toBe(false);
    const unknown = await grantStandingPreApprovalPolicy(store, {
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      operations: ["shell.exec"],
      grantedBy: FOUNDER.userId,
    });
    expect(unknown.ok).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Approval resume / reject through the spine                          */
/* ------------------------------------------------------------------ */

describe("approval resume and rejection", () => {
  async function proposedPayload(store: MemoryEndpointStore) {
    const { device, token } = await enroll(store, FOUNDER, "Founder Laptop");
    const captured: ApprovalPayload[] = [];
    const outcome = await handleEndpointDispatch(
      store,
      dispatchMessage(FOUNDER, {
        deviceId: device.id,
        operation: "network.dns.repair",
        params: {},
        kind: "remediation",
        reasoning: "DNS resolution is failing.",
      }),
      dispatchDeps(captured),
    );
    expect(outcome.kind).toBe("awaiting_approval");
    expect(captured).toHaveLength(1);
    return { device, token, payload: captured[0] };
  }

  it("approval → the job materializes, claimable by the right device only", async () => {
    const store = new MemoryEndpointStore();
    const { device, token, payload } = await proposedPayload(store);
    const other = await enroll(store, FOUNDER, "Second Machine");
    const payloads = new Map([[payload.approval_id, payload]]);

    const outcome = await resumeApprovedExecution(
      FOUNDER.userId,
      payload.approval_id,
      FOUNDER.companyId,
      resumeDeps(store, payloads),
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.dispatched).toBe(true);
    expect(outcome.execution_result?.status).toBe("completed");

    const jobs = await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].operation).toBe("network.dns.repair");
    expect(jobs[0].status).toBe("queued");

    const wrongClaim = await claimJobsForDevice(store, other.device.id, other.token);
    expect(wrongClaim.ok).toBe(true);
    if (wrongClaim.ok) expect(wrongClaim.jobs).toHaveLength(0);

    const rightClaim = await claimJobsForDevice(store, device.id, token);
    expect(rightClaim.ok).toBe(true);
    if (rightClaim.ok) {
      expect(rightClaim.jobs).toHaveLength(1);
      expect(rightClaim.jobs[0].id).toBe(jobs[0].id);
    }

    const audit = await store.listAudit();
    expect(audit.some((r) => r.event === "remediation_materialized")).toBe(true);
  });

  it("expired approval → nothing materializes", async () => {
    const store = new MemoryEndpointStore();
    const { device } = await enroll(store, FOUNDER, "Founder Laptop");
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const payload = buildEndpointRemediationApprovalPayload({
      userId: FOUNDER.userId,
      companyId: FOUNDER.companyId,
      device,
      operation: "disk.cleanup.safe",
      params: {},
      now: twoDaysAgo,
    });
    const payloads = new Map([[payload.approval_id, payload]]);
    const runEndpoint = vi.fn(resumeDeps(store, payloads).runEndpointRemediation);
    const outcome = await resumeApprovedExecution(
      FOUNDER.userId,
      payload.approval_id,
      FOUNDER.companyId,
      resumeDeps(store, payloads, { runEndpointRemediation: runEndpoint }),
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe("expired");
    expect(runEndpoint).not.toHaveBeenCalled();
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
  });

  it("rejection → closed, recorded, and surfaced in the next proposal", async () => {
    const store = new MemoryEndpointStore();
    const { device, payload } = await proposedPayload(store);
    const payloads = new Map([[payload.approval_id, payload]]);

    const result = await recordRejectedExecution(
      FOUNDER.userId,
      payload,
      "Not while I am traveling.",
      FOUNDER.companyId,
      resumeDeps(store, payloads),
    );
    expect(result?.status).toBe("blocked");
    expect(result?.error?.code).toBe("rejected");
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);

    const rejections = await store.listFixRejections(
      FOUNDER.userId,
      FOUNDER.companyId,
      device.id,
      "network.dns.repair",
    );
    expect(rejections).toHaveLength(1);
    expect(rejections[0].reason).toBe("Not while I am traveling.");

    // The same fix is never re-proposed blindly: the next payload
    // carries the prior rejection in its evidence.
    const captured: ApprovalPayload[] = [];
    await handleEndpointDispatch(
      store,
      dispatchMessage(FOUNDER, {
        deviceId: device.id,
        operation: "network.dns.repair",
        params: {},
        kind: "remediation",
      }),
      dispatchDeps(captured),
    );
    expect(captured).toHaveLength(1);
    const proposal = (captured[0].original_params as Record<string, unknown>)
      .proposal as Record<string, unknown>;
    const prior = proposal.priorRejections as Array<Record<string, unknown>>;
    expect(prior).toHaveLength(1);
    expect(prior[0].reason).toBe("Not while I am traveling.");
  });

  it("approval for a device revoked after proposal materializes nothing", async () => {
    const store = new MemoryEndpointStore();
    const { device, payload } = await proposedPayload(store);
    const fresh = await store.getDevice(device.id);
    if (fresh) await revokeDevice(store, fresh);
    const payloads = new Map([[payload.approval_id, payload]]);
    const outcome = await resumeApprovedExecution(
      FOUNDER.userId,
      payload.approval_id,
      FOUNDER.companyId,
      resumeDeps(store, payloads),
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.execution_result?.status).toBe("blocked");
    expect(await store.listJobs(FOUNDER.userId, FOUNDER.companyId, 100)).toHaveLength(0);
  });
});
