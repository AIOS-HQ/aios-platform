"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

interface BackfillResult {
  enabled: boolean;
  scanned: number;
  encrypted: number;
  skipped: number;
  failed: number;
}

const STEP_KEYS = ["step1", "step2", "step3", "step4", "step5"] as const;

/**
 * Admin-only trigger for the one-time token-encryption backfill
 * (POST /api/admin/encrypt-tokens), with the sequencing trap enforced in
 * the UI: the run button stays disabled until the encryption key is
 * present in this runtime AND the operator confirms the worker already
 * holds the same key. Encrypting first would make every stored token
 * unreadable to the worker (Mason's GitHub access included), because all
 * consumers decrypt through decryptToken, which returns null without
 * the key. The endpoint enforces the same gate server-side.
 */
export function TokenEncryptionBackfill({
  encryptionEnabled,
}: {
  encryptionEnabled: boolean;
}) {
  const t = useTranslations("diagnostics");
  const router = useRouter();
  const [confirmed, setConfirmed] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BackfillResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/encrypt-tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workerKeyConfirmed: true }),
      });
      const data = (await res.json().catch(() => null)) as
        | (BackfillResult & { detail?: string })
        | { error?: string; detail?: string }
        | null;
      if (res.ok && data && "scanned" in data) {
        setResult(data);
        toast.success(t("tokenEncryption.doneToast"));
        router.refresh();
        return;
      }
      setError(
        (data && "detail" in data && data.detail) ||
          t("tokenEncryption.errorGeneric"),
      );
      setRunning(false);
    } catch {
      setError(t("tokenEncryption.errorGeneric"));
      setRunning(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 text-sm">
        {encryptionEnabled ? (
          <>
            <ShieldCheck className="size-4 text-emerald-600" aria-hidden="true" />
            <span className="font-medium">{t("tokenEncryption.keyPresent")}</span>
          </>
        ) : (
          <>
            <ShieldAlert className="size-4 text-warning" aria-hidden="true" />
            <span className="font-medium">{t("tokenEncryption.keyMissing")}</span>
          </>
        )}
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">{t("tokenEncryption.stepsTitle")}</p>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          {STEP_KEYS.map((key) => (
            <li key={key}>{t(`tokenEncryption.${key}`)}</li>
          ))}
        </ol>
      </div>

      <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
        {t("tokenEncryption.warning")}
      </p>

      <div className="flex items-start gap-2">
        <Checkbox
          id="worker-key-confirmed"
          checked={confirmed}
          onCheckedChange={(value) => setConfirmed(value === true)}
          disabled={!encryptionEnabled}
        />
        <Label htmlFor="worker-key-confirmed" className="text-sm leading-snug">
          {t("tokenEncryption.confirmLabel")}
        </Label>
      </div>

      <div>
        <Button
          onClick={run}
          disabled={!encryptionEnabled || !confirmed || running}
        >
          {running ? (
            <>
              <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
              {t("tokenEncryption.running")}
            </>
          ) : (
            t("tokenEncryption.run")
          )}
        </Button>
      </div>

      {result ? (
        <p className="text-sm text-muted-foreground" role="status">
          {t("tokenEncryption.resultSummary", {
            scanned: result.scanned,
            encrypted: result.encrypted,
            skipped: result.skipped,
            failed: result.failed,
          })}
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
