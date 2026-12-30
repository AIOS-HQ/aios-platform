import { NextResponse } from "next/server";
import { resolveAccessIdentity } from "@/lib/harmony/access/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { listApprovals } from "@/lib/data/os/approvals";
import {
  approveApproval,
  rejectApproval,
  getApprovalPayload,
} from "@/lib/harmony/autonomy/data-access";
import {
  resumeApprovedExecution,
  recordRejectedExecution,
} from "@/lib/harmony/autonomy/execution-resumption";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Portable Harmony — approvals.
 *
 * GET: list the caller's pending approvals. Works in every auth mode:
 * session callers read through the RLS-scoped data layer; bearer/bridge
 * callers read approval_payloads with the service-role client, explicitly
 * user-scoped.
 *
 * POST { approval_id, decision: "approve" | "reject", reason? }: decide a
 * pending approval and drive the execution spine (approve → resume the
 * exact saved execution; reject → record the rejection). Decisions
 * require a SESSION identity in v1: the approval data-access and
 * resumption layers are RLS/cookie-scoped throughout the codebase, and
 * consequential approvals should not ride on a bearer token until that
 * layer is user-explicit. Bearer/bridge callers receive
 * 403 session_required_for_approval_decisions.
 */
export async function GET(request: Request) {
  const identity = await resolveAccessIdentity(request, "api");
  if (!identity) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  if (identity.mode === "session") {
    if (!identity.companyId) {
      return NextResponse.json({ ok: true, approvals: [] });
    }
    const approvals = await listApprovals({ companyId: identity.companyId });
    return NextResponse.json({
      ok: true,
      approvals: approvals.filter((a) => a.status === "pending"),
    });
  }

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { data, error } = await admin
    .from("approval_payloads")
    .select("id, approval_id, original_agent, original_action, status, created_at, expires_at")
    .eq("user_id", identity.userId)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    console.error("[harmony/access] approvals list failed", error);
    return NextResponse.json({ error: "query_failed" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, approvals: data ?? [] });
}

export async function POST(request: Request) {
  const identity = await resolveAccessIdentity(request, "api");
  if (!identity) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (identity.mode !== "session") {
    return NextResponse.json(
      { error: "session_required_for_approval_decisions" },
      { status: 403 },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    approval_id?: string;
    decision?: string;
    reason?: string;
  } | null;
  const approvalId = String(body?.approval_id ?? "").trim();
  const decision = String(body?.decision ?? "").trim();
  if (!approvalId || (decision !== "approve" && decision !== "reject")) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const payload = await getApprovalPayload(identity.userId, approvalId);
  if (!payload) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  if (decision === "reject") {
    const reason = String(body?.reason ?? "Rejected via Harmony access API");
    const rejected = await rejectApproval(identity.userId, approvalId, reason);
    if (!rejected) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    await recordRejectedExecution(identity.userId, payload, reason, identity.companyId);
    return NextResponse.json({ ok: true, status: "rejected", approval_id: approvalId });
  }

  // Resume while still pending; mark approved once the approved work
  // actually ran (resume.ok || resume.dispatched — the same rule as the
  // autonomy approve route), so a resume that never dispatched leaves
  // the payload pending and retryable, while a dispatched run's blocked
  // headline no longer strands the payload in pending.
  const resume = await resumeApprovedExecution(identity.userId, approvalId, identity.companyId);
  if (!resume.ok && !resume.dispatched) {
    return NextResponse.json({
      ok: false,
      status: "approved_resume_blocked",
      approval_id: approvalId,
      execution_status: resume.execution_result?.status ?? null,
      error: resume.error ?? null,
      execution_result: resume.execution_result ?? null,
    });
  }
  const approved = await approveApproval(identity.userId, approvalId);
  if (!approved) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  return NextResponse.json({
    ok: true,
    status: "approved_resumed",
    approval_id: approvalId,
    execution_status: resume.execution_result?.status ?? null,
  });
}
