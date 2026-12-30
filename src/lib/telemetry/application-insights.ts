import "server-only";

/**
 * Application Insights bootstrap for the standalone event-mesh worker.
 *
 * The worker's operational output is its structured console logs
 * (console.info / console.warn / console.error across the mesh, the
 * dispatcher, and the handlers). When APPLICATIONINSIGHTS_CONNECTION_STRING
 * is set, this bootstrap starts the Application Insights SDK (the Azure
 * Monitor OpenTelemetry distro under the classic shim API) with console
 * auto-collection INCLUDING console.log/info calls, so the worker's real log
 * stream is ingested by Application Insights → the workspace-based Log
 * Analytics backend. That ingestion is the genuine telemetry workload.
 *
 * Env-gated and fail-open:
 * - Unset → returns { enabled: false } and loads nothing; the worker behaves
 *   exactly as before this module existed.
 * - SDK start failure → logged once, worker continues without telemetry.
 *   Telemetry must never take down the workforce.
 *
 * This is a single bootstrap at the worker entry — no telemetry calls are
 * scattered through business logic. The web app is intentionally NOT wired
 * here: it runs on Vercel, and its telemetry is a separate decision.
 */

let started = false;

export function isApplicationInsightsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.APPLICATIONINSIGHTS_CONNECTION_STRING?.trim());
}

export async function initWorkerTelemetry(
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ enabled: boolean; reason?: string }> {
  const connectionString = env.APPLICATIONINSIGHTS_CONNECTION_STRING?.trim();
  if (!connectionString) return { enabled: false, reason: "not_configured" };
  if (started) return { enabled: true };
  try {
    const appInsights = await import("applicationinsights");
    appInsights
      .setup(connectionString)
      // (value=true, collectConsoleLog=true): capture third-party loggers
      // AND raw console.* calls — the worker logs through console.*.
      .setAutoCollectConsole(true, true)
      .setAutoCollectExceptions(true)
      .start();
    started = true;
    console.info("[telemetry] Application Insights started for the event-mesh worker");
    return { enabled: true };
  } catch (error) {
    console.error("[telemetry] Application Insights failed to start; continuing without telemetry", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { enabled: false, reason: "sdk_start_failed" };
  }
}

export function resetWorkerTelemetryForTests(): void {
  started = false;
}
