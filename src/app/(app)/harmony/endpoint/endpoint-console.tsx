"use client";

/**
 * Harmony Endpoint — owner console (Phase A dashboard client).
 *
 * Renders the server-fetched device list and results history, and owns
 * the two owner actions that need interaction state:
 *  - generate an enrollment code (the raw code is shown ONCE, here —
 *    it is never stored or retrievable again);
 *  - revoke a device (two-step inline confirm; takes effect on the
 *    device's next request).
 * Both actions call the session-authenticated owner API routes and
 * then refresh the server-rendered lists.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { OwnerDeviceView, OwnerJobView } from "@/lib/endpoint/owner";

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function StatusBadge({ device }: { device: OwnerDeviceView }) {
  if (device.status === "revoked") return <Badge variant="destructive">Revoked</Badge>;
  if (device.stale) return <Badge variant="secondary">Stale</Badge>;
  return <Badge>Active</Badge>;
}

function JobStatusBadge({ status }: { status: OwnerJobView["status"] }) {
  if (status === "completed") return <Badge>Completed</Badge>;
  if (status === "failed") return <Badge variant="destructive">Failed</Badge>;
  if (status === "claimed") return <Badge variant="secondary">Claimed</Badge>;
  return <Badge variant="outline">Queued</Badge>;
}

export function EndpointConsole({
  hasCompany,
  devices,
  jobs,
}: {
  hasCompany: boolean;
  devices: OwnerDeviceView[];
  jobs: OwnerJobView[];
}) {
  const router = useRouter();
  const [issuedCode, setIssuedCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  async function generateCode() {
    setGenerating(true);
    setActionError(null);
    try {
      const res = await fetch("/api/endpoint/owner/codes", { method: "POST" });
      const data = (await res.json()) as { code?: string; expiresAt?: string; error?: string };
      if (!res.ok || !data.code || !data.expiresAt) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setIssuedCode({ code: data.code, expiresAt: data.expiresAt });
    } catch (e) {
      setActionError(`Could not generate a code: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setGenerating(false);
    }
  }

  async function revoke(deviceId: string) {
    setRevokingId(deviceId);
    setActionError(null);
    try {
      const res = await fetch("/api/endpoint/owner/devices/revoke", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceId }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setConfirmRevokeId(null);
      router.refresh();
    } catch (e) {
      setActionError(`Could not revoke the device: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <div className="space-y-6">
      {!hasCompany && (
        <Card>
          <CardContent className="pt-6 text-sm text-muted-foreground">
            No company is available for your account yet, so there is no tenant to
            enroll devices under. Create or select a company first.
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Enroll a computer</CardTitle>
          <CardDescription>
            Generate a one-time enrollment code, then run the Harmony Endpoint agent
            on the computer and give it the code (AIOS_ENROLLMENT_CODE). The agent
            exchanges it for its own per-device credential — the code works once and
            expires in 15 minutes.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button onClick={generateCode} disabled={generating || !hasCompany}>
            {generating ? "Generating…" : "Generate enrollment code"}
          </Button>
          {issuedCode && (
            <div className="space-y-2 rounded-lg border bg-muted/40 p-4">
              <p className="text-sm font-medium">
                Your enrollment code — shown once, copy it now:
              </p>
              <code className="block break-all rounded bg-background px-3 py-2 font-mono text-sm">
                {issuedCode.code}
              </code>
              <p className="text-xs text-muted-foreground">
                Expires {formatTime(issuedCode.expiresAt)}. Only its hash was stored;
                if you lose it, generate a new one.
              </p>
            </div>
          )}
          {actionError && <p className="text-sm text-destructive">{actionError}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Your devices</CardTitle>
          <CardDescription>
            Every enrolled computer, its last check-in, and its status. Revoking takes
            effect on the device&apos;s very next request — it can claim no jobs and
            submit no results from that moment.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {devices.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No devices enrolled yet. Generate a code above and run the agent on a
              computer to see it here.
            </p>
          ) : (
            <ul className="divide-y">
              {devices.map((device) => (
                <li key={device.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{device.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {device.platform} · enrolled {formatTime(device.enrolledAt)} · last
                      seen {formatTime(device.lastSeenAt)}
                    </p>
                  </div>
                  <StatusBadge device={device} />
                  {device.status === "active" &&
                    (confirmRevokeId === device.id ? (
                      <span className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => revoke(device.id)}
                          disabled={revokingId === device.id}
                        >
                          {revokingId === device.id ? "Revoking…" : "Confirm revoke"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmRevokeId(null)}
                        >
                          Cancel
                        </Button>
                      </span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setConfirmRevokeId(device.id)}
                      >
                        Revoke
                      </Button>
                    ))}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Results history</CardTitle>
          <CardDescription>
            The diagnostics your devices have run, newest first — what was checked,
            when, and the structured result the machine reported.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {jobs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No diagnostics have run yet. Once a device is enrolled, checks Harmony
              dispatches will appear here with their results.
            </p>
          ) : (
            <ul className="divide-y">
              {jobs.map((job) => (
                <li key={job.id} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="font-medium">{job.operation}</p>
                    <JobStatusBadge status={job.status} />
                    <p className="text-xs text-muted-foreground">
                      {job.deviceName} · requested {formatTime(job.createdAt)}
                      {job.completedAt ? ` · finished ${formatTime(job.completedAt)}` : ""}
                    </p>
                  </div>
                  {job.result != null && (
                    <pre className="max-h-48 overflow-auto rounded bg-muted/40 p-3 font-mono text-xs">
                      {JSON.stringify(job.result, null, 2)}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
