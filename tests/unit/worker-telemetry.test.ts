import { beforeEach, describe, expect, it, vi } from "vitest";

const setupMock = vi.fn();
const setAutoCollectConsoleMock = vi.fn();
const setAutoCollectExceptionsMock = vi.fn();
const startMock = vi.fn();

vi.mock("applicationinsights", () => ({
  setup: setupMock,
}));

describe("initWorkerTelemetry", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const config = {
      setAutoCollectConsole: setAutoCollectConsoleMock,
      setAutoCollectExceptions: setAutoCollectExceptionsMock,
      start: startMock,
    };
    setAutoCollectConsoleMock.mockReturnValue(config);
    setAutoCollectExceptionsMock.mockReturnValue(config);
    setupMock.mockReturnValue(config);
    const { resetWorkerTelemetryForTests } = await import("@/lib/telemetry/application-insights");
    resetWorkerTelemetryForTests();
  });

  it("is a no-op when APPLICATIONINSIGHTS_CONNECTION_STRING is unset", async () => {
    const { initWorkerTelemetry, isApplicationInsightsConfigured } = await import("@/lib/telemetry/application-insights");

    expect(isApplicationInsightsConfigured({})).toBe(false);
    const result = await initWorkerTelemetry({});

    expect(result).toEqual({ enabled: false, reason: "not_configured" });
    expect(setupMock).not.toHaveBeenCalled();
  });

  it("starts the SDK with console auto-collection when configured", async () => {
    const { initWorkerTelemetry } = await import("@/lib/telemetry/application-insights");
    const conn = "InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://eastus.in.applicationinsights.azure.com/";

    const result = await initWorkerTelemetry({ APPLICATIONINSIGHTS_CONNECTION_STRING: conn });

    expect(result).toEqual({ enabled: true });
    expect(setupMock).toHaveBeenCalledTimes(1);
    expect(setupMock).toHaveBeenCalledWith(conn);
    // (true, true): collect console.* calls, not just third-party loggers —
    // the worker's structured logs are console calls.
    expect(setAutoCollectConsoleMock).toHaveBeenCalledWith(true, true);
    expect(setAutoCollectExceptionsMock).toHaveBeenCalledWith(true);
    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it("starts only once across repeated calls", async () => {
    const { initWorkerTelemetry } = await import("@/lib/telemetry/application-insights");
    const env = { APPLICATIONINSIGHTS_CONNECTION_STRING: "InstrumentationKey=x" };

    await initWorkerTelemetry(env);
    const second = await initWorkerTelemetry(env);

    expect(second).toEqual({ enabled: true });
    expect(setupMock).toHaveBeenCalledTimes(1);
  });

  it("never throws when the SDK fails to start", async () => {
    const { initWorkerTelemetry } = await import("@/lib/telemetry/application-insights");
    setupMock.mockImplementationOnce(() => {
      throw new Error("sdk_boom");
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const result = await initWorkerTelemetry({ APPLICATIONINSIGHTS_CONNECTION_STRING: "InstrumentationKey=x" });
      expect(result).toEqual({ enabled: false, reason: "sdk_start_failed" });
    } finally {
      errorSpy.mockRestore();
    }
  });
});
